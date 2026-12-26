import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertCommandLineSafe,
  candidateNames,
  cmdCommandLine,
  friendlySpawnError,
  isCmdLauncher,
  joinPath,
  missingExecutableMessage,
  pathsEqual,
  quoteCmdArg,
  removeTempFile,
  resolveExecutable,
  searchDirs,
  oneLine,
  stripAnsi,
  toPlatformPath,
  writeTempFile,
  WINDOWS_CMD_LIMIT,
  WINDOWS_CREATE_PROCESS_LIMIT
} from './process'

const tempDirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-process-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('candidateNames', () => {
  it('returns the bare command on non-Windows platforms', () => {
    expect(candidateNames('codex', 'linux', {})).toEqual(['codex'])
    expect(candidateNames('codex', 'darwin', {})).toEqual(['codex'])
  })

  it('tries the .cmd shim first on Windows, then PATHEXT entries', () => {
    const names = candidateNames('codex', 'win32', {})
    expect(names[0]).toBe('codex.cmd')
    expect(names).toContain('codex.exe')
    expect(names).toContain('codex.bat')
    expect(names).toContain('codex.com')
    expect(new Set(names).size).toBe(names.length)
  })

  it('respects PATH-style extensions and leaves names that already have an extension alone', () => {
    expect(candidateNames('agy', 'win32', { PATHEXT: '.EXE;.CMD' })).toEqual(['agy.cmd', 'agy.exe', 'agy.bat', 'agy.com'])
    expect(candidateNames('codex.cmd', 'win32', {})).toEqual(['codex.cmd'])
    expect(candidateNames('agy.exe', 'win32', {})).toEqual(['agy.exe'])
  })
})

describe('searchDirs', () => {
  it('covers PATH and the usual Windows install folders without duplicates', () => {
    const env = {
      PATH: 'C:\\Windows\\system32;C:\\Users\\dajin\\AppData\\Roaming\\npm',
      USERPROFILE: 'C:\\Users\\dajin',
      APPDATA: 'C:\\Users\\dajin\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\dajin\\AppData\\Local',
      PROGRAMDATA: 'C:\\ProgramData',
      PNPM_HOME: 'C:\\Users\\dajin\\AppData\\Local\\pnpm'
    }
    const dirs = searchDirs('win32', env)
    expect(dirs).toContain('C:\\Users\\dajin\\AppData\\Roaming\\npm')
    expect(dirs).toContain('C:\\Users\\dajin\\AppData\\Local\\agy\\bin')
    expect(dirs).toContain('C:\\Users\\dajin\\.opencode\\bin')
    expect(dirs).toContain('C:\\Users\\dajin\\.bun\\bin')
    expect(dirs).toContain('C:\\ProgramData\\chocolatey\\bin')
    expect(dirs.filter((d) => d.toLowerCase() === 'c:\\users\\dajin\\appdata\\roaming\\npm')).toHaveLength(1)
  })

  it('covers common Unix folders', () => {
    const dirs = searchDirs('linux', { HOME: '/home/dajin', PATH: '/usr/bin:/bin' })
    expect(dirs).toContain('/home/dajin/.local/bin')
    expect(dirs).toContain('/usr/local/bin')
    expect(dirs.filter((d) => d === '/bin')).toHaveLength(1)
  })
})

describe('resolveExecutable', () => {
  it('finds a command on PATH through the default lookup', () => {
    const dir = tempDir()
    const fileName = process.platform === 'win32' ? 'codex.cmd' : 'codex'
    const file = path.join(dir, fileName)
    fs.writeFileSync(file, '')
    const found = resolveExecutable('codex', undefined, { HOME: dir, PATH: dir } as NodeJS.ProcessEnv)
    expect(found).toBe(fs.realpathSync(file))
  })

  it('accepts a full file path and a folder that contains the CLI', () => {
    const dir = tempDir()
    const fileName = process.platform === 'win32' ? 'codex.cmd' : 'codex'
    const file = path.join(dir, fileName)
    fs.writeFileSync(file, '')
    const env = { HOME: tempDir(), PATH: '' } as NodeJS.ProcessEnv
    expect(resolveExecutable('codex', file, env)).toBe(file)
    expect(resolveExecutable('codex', dir, env)).toBe(fs.realpathSync(file))
  })

  it('returns null when an explicit path or folder does not contain the CLI', () => {
    const dir = tempDir()
    const env = { HOME: dir, PATH: dir } as NodeJS.ProcessEnv
    expect(resolveExecutable('codex', path.join(dir, 'missing.cmd'), env)).toBeNull()
    expect(resolveExecutable('codex', dir, env)).toBeNull()
    expect(resolveExecutable('codex', undefined, { HOME: tempDir(), PATH: '' } as NodeJS.ProcessEnv)).toBeNull()
  })
})

describe('Windows command quoting', () => {
  it('quotes paths with spaces, quotes and & for cmd.exe launchers', () => {
    expect(isCmdLauncher('C:\\Program Files\\Codex CLI\\codex.cmd')).toBe(true)
    expect(isCmdLauncher('C:\\Tools\\npx.bat')).toBe(true)
    expect(isCmdLauncher('C:\\Program Files\\Codex CLI\\codex.exe')).toBe(false)
    expect(quoteCmdArg('C:\\Users\\dajin\\LocalAI')).toBe('"C:\\Users\\dajin\\LocalAI"')
    expect(quoteCmdArg('C:\\Program Files\\Codex CLI\\codex.cmd')).toBe(
      '"C:\\Program Files\\Codex CLI\\codex.cmd"'
    )
    expect(quoteCmdArg('C:\\Users\\dajin\\R&D Tools\\codex.cmd')).toBe(
      '"C:\\Users\\dajin\\R^&D Tools\\codex.cmd"'
    )
    expect(quoteCmdArg('')).toBe('""')
    const quoted = quoteCmdArg('approval_policy="never"')
    expect(quoted.startsWith('"')).toBe(true)
    expect(quoted.endsWith('"')).toBe(true)
    expect(quoted).toContain('^"')
    expect(quoted).not.toMatch(/(^|[^\\])"never"/)
  })

  it('builds one cmd.exe command line with every path protected', () => {
    const line = cmdCommandLine('C:\\Program Files\\Codex CLI\\codex.cmd', [
      '-C',
      'C:\\Users\\dajin\\LocalAI',
      '-c',
      'approval_policy="never"'
    ])
    expect(line).toContain('"C:\\Program Files\\Codex CLI\\codex.cmd"')
    expect(line).toContain('"C:\\Users\\dajin\\LocalAI"')
    expect(line).toContain('approval_policy=\\^"never\\^"')
  })

  it('refuses a command line above the Windows limit, so a big prompt must use stdin', () => {
    const bigBrief = 'B'.repeat(WINDOWS_CMD_LIMIT + 100)
    expect(() =>
      assertCommandLineSafe('C:\\Program Files\\nodejs\\npx.cmd', ['-e', bigBrief], 'win32')
    ).toThrow('too long for Windows')
    const giantBrief = 'B'.repeat(WINDOWS_CREATE_PROCESS_LIMIT + 100)
    expect(() =>
      assertCommandLineSafe('C:\\Program Files\\Codex CLI\\codex.exe', ['--prompt', giantBrief], 'win32')
    ).toThrow('too long for Windows')
    expect(() => assertCommandLineSafe('C:\\Tools\\codex.cmd', ['-C', 'C:\\Users\\dajin\\LocalAI'], 'win32')).not.toThrow()
    expect(() => assertCommandLineSafe('codex', [bigBrief], 'linux')).not.toThrow()
  })
})

describe('path helpers for both platforms', () => {
  it('joins paths per platform', () => {
    expect(joinPath('win32', 'C:\\Users\\dajin', 'Project', '.nucleus-worktrees', 'codex-123')).toBe(
      'C:\\Users\\dajin\\Project\\.nucleus-worktrees\\codex-123'
    )
    expect(joinPath('linux', '/home/dajin', 'Project', '.nucleus-worktrees')).toBe(
      '/home/dajin/Project/.nucleus-worktrees'
    )
  })

  it('turns git forward slashes into Windows backslashes', () => {
    expect(toPlatformPath('C:/Users/dajin/Project', 'win32')).toBe('C:\\Users\\dajin\\Project')
    expect(toPlatformPath('/home/dajin/Project', 'linux')).toBe('/home/dajin/Project')
  })

  it('compares paths without case on Windows and with case on Linux', () => {
    expect(pathsEqual('C:\\Users\\Dajin\\Project', 'c:/users/dajin/project/', 'win32')).toBe(true)
    expect(pathsEqual('/home/Dajin/Project', '/home/dajin/project', 'linux')).toBe(false)
    expect(pathsEqual('/home/dajin/Project', '/home/dajin/Project', 'linux')).toBe(true)
  })
})

describe('temp files and missing executables', () => {
  it('creates the temp folder, closes the file, and deletes it', () => {
    const base = tempDir()
    const folder = path.join(base, 'missing folder', 'router-work')
    const file = writeTempFile(folder, 'schema.json', '{"ok":true}')
    expect(fs.existsSync(folder)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('{"ok":true}')
    // A rename only works on Windows when the writer closed the handle.
    const moved = path.join(folder, 'moved.json')
    fs.renameSync(file, moved)
    removeTempFile(moved)
    expect(fs.existsSync(moved)).toBe(false)
    expect(() => removeTempFile(moved)).not.toThrow()
  })

  it('turns a missing executable into one plain sentence without a stack trace', () => {
    expect(friendlySpawnError('Codex', 'spawn C:\\Users\\dajin\\LocalAI\\codex.cmd ENOENT')).toBe(
      'Codex was not found at the path in Settings.'
    )
    expect(missingExecutableMessage('OpenCode')).toBe('OpenCode was not found at the path in Settings.')
    const other = friendlySpawnError('Antigravity', 'access denied\n    at spawn (node:child_process:1:1)')
    expect(other).not.toContain('\n')
    expect(other.startsWith('Could not start Antigravity:')).toBe(true)
  })
})

describe('text cleanup', () => {
  it('strips ANSI sequences and flattens to one line', () => {
    const ansi = '\u001b[32mready\u001b[0m \u001b]0;title\u0007\r\n next'
    expect(stripAnsi(ansi)).toBe('ready \r\n next')
    expect(oneLine(ansi)).toBe('ready next')
    expect(oneLine('x'.repeat(20), 5)).toBe('xxxxx…')
  })
})
