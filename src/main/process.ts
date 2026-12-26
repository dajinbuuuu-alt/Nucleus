import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import spawn from 'cross-spawn'
import { AGENT_META, type AgentId } from '@shared/types'

function envGet(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) return env[key]
  if (process.platform !== 'win32' && !Object.keys(env).some((k) => k.toLowerCase() === key.toLowerCase())) {
    return undefined
  }
  const found = Object.keys(env).find((k) => k.toLowerCase() === key.toLowerCase())
  return found ? env[found] : undefined
}

function pathApi(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix
}

export function pathExtensions(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform !== 'win32') return ['']
  const raw = envGet(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD'
  const exts = raw
    .split(';')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  for (const ext of ['.exe', '.cmd', '.bat', '.com']) {
    if (!exts.includes(ext)) exts.push(ext)
  }
  return [...new Set(exts)]
}

/** Names to try, in order, for a CLI command on this platform. */
export function candidateNames(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  if (platform !== 'win32') return [command]
  if (path.win32.extname(command)) return [command]
  // npm installs global tools as .cmd shims on Windows, so try those first.
  const exts = pathExtensions(platform, env)
  const ordered = ['.cmd', ...exts.filter((ext) => ext !== '.cmd')]
  return [...new Set(ordered.map((ext) => `${command}${ext}`))]
}

/** Folders searched in addition to PATH. These cover the default install spots for all four CLIs. */
export function searchDirs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const p = pathApi(platform)
  const home = envGet(env, platform === 'win32' ? 'USERPROFILE' : 'HOME') || envGet(env, 'HOME') || os.homedir()
  const dirs: Array<string | undefined> = []
  const pathKey = platform === 'win32' ? 'PATH' : 'PATH'
  const pathValue = envGet(env, pathKey) || ''
  dirs.push(...pathValue.split(platform === 'win32' ? ';' : ':').map((d) => d.replace(/^"|"$/g, '').trim()))

  if (platform === 'win32') {
    const appData = envGet(env, 'APPDATA')
    const localAppData = envGet(env, 'LOCALAPPDATA')
    if (appData) {
      dirs.push(p.join(appData, 'npm'), p.join(appData, 'pnpm'))
    }
    if (localAppData) {
      dirs.push(
        p.join(localAppData, 'pnpm'),
        p.join(localAppData, 'agy', 'bin'),
        p.join(localAppData, 'Programs', 'agy', 'bin'),
        p.join(localAppData, 'Programs', 'Antigravity', 'bin'),
        p.join(localAppData, 'Volta', 'bin')
      )
    }
    if (home) {
      dirs.push(
        p.join(home, '.bun', 'bin'),
        p.join(home, '.local', 'bin'),
        p.join(home, '.opencode', 'bin'),
        p.join(home, '.volta', 'bin'),
        p.join(home, 'scoop', 'shims')
      )
    }
    dirs.push(envGet(env, 'PNPM_HOME'), envGet(env, 'NVM_SYMLINK'))
    const programData = envGet(env, 'PROGRAMDATA')
    if (programData) dirs.push(p.join(programData, 'chocolatey', 'bin'))
  } else {
    if (home) {
      dirs.push(
        p.join(home, '.local', 'bin'),
        p.join(home, '.bun', 'bin'),
        p.join(home, '.opencode', 'bin'),
        p.join(home, '.npm-global', 'bin')
      )
    }
    dirs.push('/usr/local/bin', '/opt/homebrew/bin', '/usr/bin')
  }

  const seen = new Set<string>()
  const result: string[] = []
  for (const dir of dirs) {
    if (!dir) continue
    const key = platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    result.push(dir)
  }
  return result
}

function expandHome(value: string, home: string, p: typeof path.win32 | typeof path.posix): string {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return p.join(home, value.slice(2))
  return value
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/**
 * Find any command on PATH and the usual tool folders, without a shell.
 * Used for git and gh. On Windows this tries PATHEXT names through cross-spawn.
 */
export function resolveTool(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  extraDirs: string[] = []
): string | null {
  const p = pathApi(platform)
  const names = candidateNames(command, platform, env)
  const dirs = [...searchDirs(platform, env), ...extraDirs]
  for (const dir of dirs) {
    const unquoted = dir.replace(/^"|"$/g, '')
    for (const name of names) {
      const full = p.join(unquoted, name)
      if (isFile(full)) return p.resolve(full)
    }
  }
  return null
}

/**
 * Find a CLI without a shell. On Windows this checks .cmd, .exe, .bat and .com names,
 * PATH, and the default install folders for npm, Bun, OpenCode, Antigravity and Volta.
 */
export function resolveExecutable(
  agentId: AgentId,
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string | null {
  const p = pathApi(platform)
  const home = envGet(env, platform === 'win32' ? 'USERPROFILE' : 'HOME') || envGet(env, 'HOME') || os.homedir()
  const baseCommand = AGENT_META[agentId].command
  const clean = override?.trim()
  const hasPathShape = (value: string): boolean =>
    value.includes('/') || value.includes('\\') || /^[a-zA-Z]:/.test(value) || value.startsWith('~')
  const names = clean && !hasPathShape(clean) ? candidateNames(clean, platform, env) : candidateNames(baseCommand, platform, env)

  if (clean) {
    const expanded = expandHome(clean, home, p)
    if (hasPathShape(clean) || p.isAbsolute(expanded)) {
      const target = p.isAbsolute(expanded) ? expanded : p.resolve(expanded)
      if (isFile(target)) return target
      // A configured folder: search inside it for the usual CLI names.
      for (const name of candidateNames(baseCommand, platform, env)) {
        const nested = p.join(target, name)
        if (isFile(nested)) return nested
      }
      return null
    }
  }

  const dirs = searchDirs(platform, env)
  if (clean && !hasPathShape(clean) && clean.includes('.')) {
    // An explicit file name such as codex.cmd: only the given name is valid.
    for (const dir of dirs) {
      const full = p.join(dir, clean)
      if (isFile(full)) return p.resolve(full)
    }
    return null
  }

  for (const dir of dirs) {
    const unquoted = dir.replace(/^"|"$/g, '')
    for (const name of names) {
      const full = p.join(unquoted, name)
      if (isFile(full)) return p.resolve(full)
    }
  }
  return null
}

export function stripAnsi(value: string): string {
  return value
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
}

export function oneLine(value: unknown, max = 500): string {
  const text = stripAnsi(String(value ?? ''))
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

export function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      // The process may already be gone.
    }
    return
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // Ignore.
  }
  const timer = setTimeout(() => {
    try {
      child.kill('SIGKILL')
    } catch {
      // Ignore.
    }
  }, 1500)
  timer.unref?.()
}

export interface SpawnOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
}

/** Start a CLI process without a shell. cross-spawn resolves .cmd shims on Windows. */
export function spawnCli(file: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  return spawn(file, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  })
}

export interface CaptureResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  spawnError?: string
}

export function runCommand(
  file: string,
  args: string[],
  options: SpawnOptions & { timeoutMs?: number; input?: string; maxBytes?: number } = {}
): Promise<CaptureResult> {
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxBytes = options.maxBytes ?? 512_000
  return new Promise((resolve) => {
    const child = spawnCli(file, args, options)
    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let timedOut = false
    let spawnError: string | undefined
    let settled = false
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
        spawnError
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.on('data', (chunk: Buffer) => {
      if (outBytes >= maxBytes) return
      const slice = chunk.subarray(0, Math.max(0, maxBytes - outBytes))
      out.push(slice)
      outBytes += slice.length
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errBytes >= maxBytes) return
      const slice = chunk.subarray(0, Math.max(0, maxBytes - errBytes))
      err.push(slice)
      errBytes += slice.length
    })
    child.on('error', (error) => {
      spawnError = error.message
      finish(-1)
    })
    child.on('close', (code) => finish(code))
    try {
      child.stdin?.on('error', () => {
        // A CLI may close stdin early, or the process may fail to start.
      })
      if (options.input !== undefined) child.stdin?.end(options.input)
      else child.stdin?.end()
    } catch {
      // The error and close handlers report the real failure.
    }
  })
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
