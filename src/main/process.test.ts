import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { candidateNames, resolveExecutable, searchDirs, oneLine, stripAnsi } from './process'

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

describe('text cleanup', () => {
  it('strips ANSI sequences and flattens to one line', () => {
    const ansi = '\u001b[32mready\u001b[0m \u001b]0;title\u0007\r\n next'
    expect(stripAnsi(ansi)).toBe('ready \r\n next')
    expect(oneLine(ansi)).toBe('ready next')
    expect(oneLine('x'.repeat(20), 5)).toBe('xxxxx…')
  })
})
