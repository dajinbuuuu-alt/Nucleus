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

/** Join path parts for the given platform. */
export function joinPath(platform: NodeJS.Platform, ...parts: string[]): string {
  return pathApi(platform).join(...parts)
}

/** Turn forward slashes into backslashes on Windows, so git paths work in file APIs. */
export function toPlatformPath(value: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? value.replace(/\//g, '\\') : value
}

/** Compare two paths, ignoring case on Windows where the file system does too. */
export function pathsEqual(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const p = pathApi(platform)
  const left = p.resolve(a)
  const right = p.resolve(b)
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** True for a .cmd or .bat launcher that cmd.exe must parse. */
export function isCmdLauncher(file: string): boolean {
  return /\.(cmd|bat)$/i.test(file.trim())
}

/**
 * Quote one argument for cmd.exe. Spaces and metacharacters stay inside quotes.
 * A quote inside the argument is backslash-escaped, as Windows argv parsing expects.
 * Do not caret-escape a quote: cmd.exe reads the caret as text inside quotes and breaks the argument.
 */
export function quoteCmdArg(value: string): string {
  const text = String(value)
  if (!text) return '""'
  // Double backslashes before a quote and at the end, then escape the quote with a backslash.
  const inner = text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')
  return `"${inner}"`
}

/** Build one cmd.exe command line for a .cmd or .bat launcher. */
export function cmdCommandLine(executable: string, args: string[]): string {
  return [executable, ...args].map(quoteCmdArg).join(' ')
}

export const WINDOWS_CMD_LIMIT = 8191
export const WINDOWS_CREATE_PROCESS_LIMIT = 32767

/** Refuse a command line that is too long for Windows. Long text must go on stdin. */
export function assertCommandLineSafe(
  executable: string,
  args: string[],
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') return
  const cmdLine = isCmdLauncher(executable) || args.some((arg) => /\.(cmd|bat)$/i.test(arg))
  const limit = cmdLine ? WINDOWS_CMD_LIMIT : WINDOWS_CREATE_PROCESS_LIMIT
  const length = [executable, ...args].reduce((sum, part) => sum + part.length + 3, 0)
  if (args.some((arg) => arg.length > limit) || length > limit) {
    throw new Error('The command line is too long for Windows. Send long text on stdin instead of as one argument.')
  }
}

/** One plain sentence for an executable that does not exist. */
export function missingExecutableMessage(name: string): string {
  return `${name} was not found at the path in Settings.`
}

/** Turn a spawn error into a plain sentence. A missing file never shows a stack trace. */
export function friendlySpawnError(name: string, message: string): string {
  if (/ENOENT|not found|no such file|cannot find/i.test(message)) return missingExecutableMessage(name)
  return `Could not start ${name}: ${oneLine(message, 200)}`
}

/** Write a temp file in a folder that is created if missing. The handle is closed before return. */
export function writeTempFile(folder: string, fileName: string, content: string): string {
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(folder, fileName)
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 })
  return file
}

/** Delete a temp file. Safe when the file is already gone. */
export function removeTempFile(file: string): void {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    // The file may already be removed by a failed run or cleanup.
  }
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

/**
 * Start a CLI process without a shell. On Windows, .cmd and .bat launchers run
 * through cmd.exe with quoted arguments. Other files use cross-spawn.
 */
export function spawnCli(file: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  const env = options.env ?? process.env
  // A missing .cmd launcher must fail like a missing program, not like a cmd.exe error.
  if (process.platform === 'win32' && isCmdLauncher(file) && /[\\/]/.test(file) && !fs.existsSync(file)) {
    throw new Error(`ENOENT: ${file} was not found`)
  }
  if (process.platform === 'win32' && isCmdLauncher(file)) {
    assertCommandLineSafe(file, args, 'win32')
    const comspec = envGet(env, 'ComSpec') || envGet(env, 'COMSPEC') || 'cmd.exe'
    return nodeSpawn(comspec, ['/d', '/s', '/c', `"${cmdCommandLine(file, args)}"`], {
      cwd: options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true
    })
  }
  assertCommandLineSafe(file, args, process.platform)
  return spawn(file, args, {
    cwd: options.cwd,
    env,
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
