import os from 'node:os'
import {
  AGENT_IDS,
  AGENT_META,
  type AgentCheck,
  type AgentId,
  type AppSettings,
  type UsageInfo
} from '@shared/types'
import { runCommand, spawnCli, killTree, resolveExecutable, oneLine } from './process'
import {
  countOpenCodeCredentials,
  parseAgyUsage,
  parseCodexRateLimits,
  parseOpenCodeUsage,
  type CodexUsageRead
} from './usage'

const UNKNOWN_VERSION = 'not reported'

function unknownUsage(summary: string, source: string): UsageInfo {
  return { readable: false, summary, windows: [], source }
}

function firstLine(result: { stdout: string; stderr: string }): string {
  return (
    result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ??
    result.stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ??
    ''
  )
}

function baseCheck(agent: AgentId, executable: string, version: string | undefined): AgentCheck {
  return {
    agent,
    installed: true,
    version,
    executable,
    signedIn: null,
    authNote: '',
    usage: unknownUsage('Usage was not checked.', AGENT_META[agent].name),
    available: true
  }
}

function skip(
  check: AgentCheck,
  skipKind: NonNullable<AgentCheck['skipKind']>,
  skipReason: string,
  usage?: UsageInfo
): AgentCheck {
  return { ...check, available: false, skipKind, skipReason, usage: usage ?? check.usage }
}

function readCodexUsage(executable: string): Promise<CodexUsageRead> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnCli>
    try {
      child = spawnCli(executable, ['app-server'], {
        cwd: os.homedir(),
        env: { ...process.env, NO_COLOR: '1' }
      })
    } catch (error) {
      resolve({ usage: null, error: error instanceof Error ? error.message : String(error) })
      return
    }
    let buffer = ''
    let stderr = ''
    let settled = false
    const finish = (value: CodexUsageRead): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killTree(child)
      resolve(value)
    }
    const timer = setTimeout(() => {
      finish({ usage: null, error: 'Codex usage check timed out.' })
    }, 10_000)
    timer.unref?.()

    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) {
          try {
            const message = JSON.parse(line) as {
              id?: number | string
              result?: unknown
              error?: { message?: string }
            }
            if (message.id === 2) {
              if (message.error) {
                finish({ usage: null, error: message.error.message || 'Codex refused the usage read.' })
              } else {
                finish(parseCodexRateLimits(message.result))
              }
            }
          } catch {
            // app-server may log a non-JSON line; keep reading.
          }
        }
        index = buffer.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 24_000) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      finish({ usage: null, error: error.message })
    })
    child.on('close', (code) => {
      finish({
        usage: null,
        error: oneLine(stderr, 300) || `Codex app-server exited before answering (code ${code ?? 'unknown'}).`
      })
    })

    const send = (message: unknown): void => {
      try {
        child.stdin?.write(`${JSON.stringify(message)}\n`)
      } catch {
        // The close/error handler reports the failure.
      }
    }
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'nucleus', version: '1.0.0' } }
    })
    send({ jsonrpc: '2.0', method: 'initialized' })
    send({
      jsonrpc: '2.0',
      id: 2,
      method: 'account/rateLimits/read',
      params: { excludeResetCreditDetails: true }
    })
  })
}

async function checkCodex(check: AgentCheck, executable: string): Promise<AgentCheck> {
  const login = await runCommand(executable, ['login', 'status'], { timeoutMs: 8_000 })
  if (login.code === 0) {
    check.signedIn = true
    check.authNote = oneLine(firstLine(login) || 'Signed in.', 90)
  } else if (login.timedOut || login.spawnError) {
    check.authNote = 'Sign-in could not be checked.'
    check.usage = unknownUsage('Sign-in check did not finish.', 'Codex CLI')
    return skip(check, 'check_failed', 'Codex sign-in check failed. Open Settings and refresh, or run `codex login status`.')
  } else {
    check.signedIn = false
    check.authNote = 'Not signed in.'
    check.usage = unknownUsage('Sign in to read Codex usage.', 'Codex CLI')
    return skip(check, 'not_signed_in', 'Codex is not signed in. Run `codex login` in a terminal, then refresh.')
  }

  const read = await readCodexUsage(executable)
  if (read.usage) {
    check.usage = read.usage
    if (read.usage.limited) {
      return skip(check, 'out_of_usage', 'Codex has reached its usage limit. Try again after the window resets.', read.usage)
    }
    return check
  }

  const reason = read.error ?? 'Codex did not report usage.'
  check.usage = unknownUsage(
    /chatgpt authentication required/i.test(reason)
      ? 'Usage can only be read with ChatGPT sign-in. This account uses an API key.'
      : 'Usage could not be read from Codex. Nucleus will still try this agent.',
    'Codex CLI'
  )
  return check
}

async function checkOpenCode(check: AgentCheck, executable: string): Promise<AgentCheck> {
  let auth = await runCommand(executable, ['auth', 'list', '--format', 'json'], { timeoutMs: 8_000 })
  if (auth.code !== 0 && !auth.timedOut) {
    auth = await runCommand(executable, ['auth', 'list'], { timeoutMs: 8_000 })
  }
  const authText = `${auth.stdout}\n${auth.stderr}`
  if (auth.timedOut || auth.spawnError) {
    check.signedIn = null
    check.authNote = 'Sign-in could not be checked.'
    check.usage = unknownUsage('Usage could not be checked before a run.', 'OpenCode CLI')
    return check
  }
  if (auth.code !== 0 && /unknown (command|option|flag)|unrecognized/i.test(authText)) {
    check.signedIn = null
    check.authNote = 'This OpenCode version does not report sign-in state.'
    check.usage = unknownUsage('Usage could not be checked before a run.', 'OpenCode CLI')
    return check
  }
  if (auth.code !== 0) {
    check.signedIn = null
    check.authNote = oneLine(authText, 120) || 'Sign-in could not be checked.'
    check.usage = unknownUsage('Usage could not be checked before a run.', 'OpenCode CLI')
    return check
  }

  const credentials = countOpenCodeCredentials(auth.stdout)
  if (credentials === 0) {
    check.signedIn = false
    check.authNote = 'No provider signed in.'
    check.usage = unknownUsage('Sign in to read OpenCode usage.', 'OpenCode CLI')
    return skip(check, 'not_signed_in', 'OpenCode has no signed-in provider. Run `opencode auth login`, then refresh.')
  }
  check.signedIn = true
  check.authNote = `${credentials} provider credential${credentials === 1 ? '' : 's'} found.`

  const usage = await runCommand(executable, ['api', 'get', '/api/experimental/usage/limits'], {
    timeoutMs: 10_000
  })
  const info = usage.code === 0 && !usage.timedOut ? parseOpenCodeUsage(usage.stdout) : null
  if (info) {
    check.usage = info
    if (info.limited) {
      return skip(check, 'out_of_usage', 'OpenCode reports a usage limit for this account.', info)
    }
    return check
  }
  check.usage = unknownUsage(
    'This OpenCode account does not expose a readable usage limit. Nucleus will still try this agent.',
    'OpenCode CLI'
  )
  return check
}

async function checkAntigravity(check: AgentCheck, executable: string): Promise<AgentCheck> {
  const login = await runCommand(executable, ['login', '--status'], { timeoutMs: 8_000 })
  const loginText = `${login.stdout}\n${login.stderr}`.toLowerCase()
  if (login.code === 0) {
    check.signedIn = true
    check.authNote = 'Signed in.'
  } else if (
    login.timedOut ||
    login.spawnError ||
    /unknown (command|flag|option)|unrecognized|flag provided but not defined/.test(loginText)
  ) {
    check.signedIn = null
    check.authNote = 'This Antigravity CLI version does not report sign-in state.'
  } else {
    check.signedIn = false
    check.authNote = 'Not signed in.'
    check.usage = unknownUsage('Sign in to read Antigravity usage.', 'Antigravity CLI')
    return skip(check, 'not_signed_in', 'Antigravity is not signed in. Run `agy login` in a terminal, then refresh.')
  }

  let usage = await runCommand(executable, ['usage', '--json'], { timeoutMs: 12_000 })
  let info = usage.code === 0 && !usage.timedOut ? parseAgyUsage(usage.stdout) : null
  if (!info) {
    // Older CLIs (before `agy usage`) still answer the slash command in print mode.
    usage = await runCommand(executable, ['-p', '/usage', '--output-format', 'json'], { timeoutMs: 15_000 })
    info = usage.code === 0 && !usage.timedOut ? parseAgyUsage(usage.stdout) : null
  }
  if (info) {
    check.usage = info
    if (check.signedIn === null) {
      check.signedIn = true
      check.authNote = 'Signed in (confirmed by the usage read).'
    }
    if (info.limited) {
      return skip(check, 'out_of_usage', 'All Antigravity quota pools are used up. Try again after a quota window resets.', info)
    }
    return check
  }
  check.usage = unknownUsage(
    'Antigravity did not return a readable quota. Update `agy` if usage stays unknown; Nucleus will still try this agent.',
    'Antigravity CLI'
  )
  return check
}

function checkFreebuff(check: AgentCheck): AgentCheck {
  check.signedIn = null
  check.authNote = 'Sign-in is checked when a run starts.'
  check.usage = unknownUsage(
    'The Freebuff CLI has no usage read. Nucleus will skip it if its output reports a limit.',
    'Freebuff CLI'
  )
  return check
}

/**
 * Check install, sign-in and usage for one CLI. This never throws: a failed check
 * becomes a clear skip reason so one broken agent cannot stop the other three.
 */
export async function checkAgent(agent: AgentId, settings: AppSettings): Promise<AgentCheck> {
  const meta = AGENT_META[agent]
  const override = settings.agentPaths[agent]
  let executable: string | null = null
  try {
    executable = resolveExecutable(agent, override)
  } catch {
    executable = null
  }
  if (!executable) {
    const usage = unknownUsage('CLI not found.', `${meta.name} CLI`)
    return {
      agent,
      installed: false,
      signedIn: null,
      authNote: 'CLI not found.',
      usage,
      available: false,
      skipKind: 'not_installed',
      skipReason: override?.trim()
        ? `The configured path for ${meta.name} does not exist: ${override.trim()}`
        : agent === 'freebuff'
          ? `Freebuff CLI (freebuff) was not found. The Desktop app and CLI are separate installs.`
          : `${meta.name} CLI (${meta.command}) was not found. Install it or set its path in Settings.`
    }
  }

  const versionResult = await runCommand(executable, ['--version'], { timeoutMs: 8_000 })
  const version = versionResult.code === 0 ? oneLine(firstLine(versionResult), 80) || UNKNOWN_VERSION : undefined
  const base = baseCheck(agent, executable, version)

  try {
    switch (agent) {
      case 'codex':
        return await checkCodex(base, executable)
      case 'opencode':
        return await checkOpenCode(base, executable)
      case 'antigravity':
        return await checkAntigravity(base, executable)
      case 'freebuff':
        return checkFreebuff(base)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return skip(
      { ...base, usage: unknownUsage('The check did not finish.', meta.name), authNote: 'Check did not finish.' },
      'check_failed',
      `Could not check ${meta.name}: ${oneLine(message, 200)}`
    )
  }
}

export async function checkAllAgents(settings: AppSettings): Promise<AgentCheck[]> {
  return Promise.all(AGENT_IDS.map((agent) => checkAgent(agent, settings)))
}
