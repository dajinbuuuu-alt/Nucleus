import crypto from 'node:crypto'
import path from 'node:path'
import { friendlySpawnError, removeTempFile, writeTempFile } from '../process'
import { agyAllowRules, agyPermissionMessage, agySettingsOverride, readAgyUserSettings } from '../agyPermissions'
import { AgyStream, buildAgyArgs, shortError } from './parsers'
import { runStreamingCli, formatDuration, failureFromText } from './run'
import { AgentRunError, type AgentAdapter, type RunContext } from './types'

function fail(context: RunContext, message: string, detail = ''): never {
  const full = detail ? `${message} ${shortError(detail, 600)}` : message
  context.log.line('error', full)
  throw failureFromText(full)
}

/** Write the narrow per-run permissions file. Returns null for non-edit runs. */
function writeSettings(context: RunContext): { file: string; rules: string[] } | null {
  if (!(context.role === 'work' && context.accessMode === 'edit')) return null
  const rules = agyAllowRules(context.cwd)
  const folder = path.join(context.userDataDir, 'agy-settings')
  const file = writeTempFile(
    folder,
    `agy-${context.agent}-${crypto.randomUUID().slice(0, 8)}.json`,
    `${JSON.stringify(agySettingsOverride(rules, readAgyUserSettings()), null, 2)}\n`
  )
  context.log.line('event', `Antigravity per-run permissions (--settings): ${file}`)
  context.log.line('event', `Antigravity allow rules: ${rules.join(', ')}`)
  return { file, rules }
}

export const antigravityAdapter: AgentAdapter = {
  async run(context) {
    const settings = writeSettings(context)
    try {
      const args = buildAgyArgs({
        role: context.role,
        accessMode: context.accessMode,
        model: context.model,
        effort: context.effort,
        settingsFile: settings?.file
      })
      const stream = new AgyStream()
      let lastText = ''
      // Stream-json input is the stable headless form on current agy versions.
      // It also avoids Windows command-line length limits for long prompts.
      const input = `${JSON.stringify({ event: 'user', message: { content: context.prompt } })}\n`
      const result = await runStreamingCli({
        executable: context.executable,
        args,
        cwd: context.cwd,
        input,
        timeoutMs: context.timeoutMs,
        signal: context.signal,
        log: context.log,
        promptLength: context.prompt.length,
        onStdoutLine: (line) => {
          stream.push(line)
          const text = stream.text()
          if (text !== lastText) {
            lastText = text
            context.onOutput(text)
          }
        }
      })

      if (result.aborted) {
        context.log.line('event', 'Antigravity run was cancelled.')
        throw new AgentRunError('cancelled', 'Stopped by you.')
      }
      if (result.timedOut) {
        throw new AgentRunError('timeout', `Antigravity did not finish within ${formatDuration(context.timeoutMs)}.`)
      }
      if (result.spawnError) throw fail(context, friendlySpawnError('Antigravity', result.spawnError))

      const rules = settings?.rules ?? agyAllowRules()
      const allText = `${stream.error() ?? ''}\n${result.stderr}\n${result.stdout}`
      const permissionMessage = agyPermissionMessage(allText, rules)
      if (permissionMessage) throw new AgentRunError('failed', permissionMessage)

      const streamError = stream.error()
      if (streamError) fail(context, `Antigravity: ${streamError}`, result.stderr)
      if (result.code !== 0) {
        const denied = agyPermissionMessage(`${result.stderr}\n${result.stdout}`, rules)
        if (denied) throw new AgentRunError('failed', denied)
        fail(context, `Antigravity exited with code ${result.code ?? 'unknown'}.`, result.stderr)
      }

      const text = stream.text().trim()
      if (!text) {
        const denied = agyPermissionMessage(`${result.stderr}\n${result.stdout}`, rules)
        if (denied) throw new AgentRunError('failed', denied)
        fail(context, 'Antigravity finished without an answer.', result.stderr || result.stdout)
      }
      if (text !== lastText) context.onOutput(text)
      return { text }
    } finally {
      if (settings) removeTempFile(settings.file)
    }
  }
}
