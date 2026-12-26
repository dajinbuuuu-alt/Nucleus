import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { findGit } from './git'
import { AUTO_GIT_CREATED_NOTE, ensureIgnoreLines, ensureProjectRepo } from './autoGit'

const gitAvailable = Boolean(findGit())
const temps: string[] = []

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}

function makeRepo(): string {
  const dir = tempDir('nucleus-autogit-repo-')
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'base\n', 'utf8')
  execFileSync('git', ['add', 'readme.txt'], { cwd: dir, stdio: 'ignore' })
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Existing commit'],
    { cwd: dir, stdio: 'ignore' }
  )
  return dir
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('automatic git setup for a plain folder', () => {
  it('is on by default in the settings', () => {
    expect(DEFAULT_SETTINGS.autoGitInit).toBe(true)
  })

  it('adds missing ignore lines and keeps the ones already there', () => {
    const dir = tempDir('nucleus-autogit-ignore-')
    fs.writeFileSync(path.join(dir, '.gitignore'), '# mine\n*.tmp\nnode_modules/\n', 'utf8')
    ensureIgnoreLines(dir)
    const text = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')
    expect(text.startsWith('# mine\n*.tmp\nnode_modules/\n')).toBe(true)
    expect(text).toContain('.env')
    expect(text).toContain('dist/')
    expect(text.match(/^node_modules\/$/gm)?.length).toBe(1)
    // Running it again changes nothing.
    ensureIgnoreLines(dir)
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toBe(text)
  })

  it('does nothing when the switch is off', async () => {
    const dir = tempDir('nucleus-autogit-off-')
    fs.writeFileSync(path.join(dir, 'index.ts'), 'export {}\n', 'utf8')
    const result = await ensureProjectRepo(dir, { enabled: false })
    expect(result.status).toBe('disabled')
    expect(result.ok).toBe(false)
    expect(result.note).toBe('')
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(false)
  })
})

describe('automatic git setup when git is missing or fails', () => {
  it('returns a clear message when git is missing', async () => {
    const dir = tempDir('nucleus-autogit-nogit-')
    fs.writeFileSync(path.join(dir, 'index.ts'), 'export {}\n', 'utf8')
    const result = await ensureProjectRepo(dir, { gitPath: null })
    expect(result.status).toBe('failed')
    expect(result.ok).toBe(false)
    expect(result.note).toContain('Git was not found')
    expect(result.note).toContain('one at a time')
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(false)
  })

  it.skipIf(!gitAvailable)('returns a clear message and does not crash when git init fails', async () => {
    const dir = tempDir('nucleus-autogit-broken-')
    fs.writeFileSync(path.join(dir, 'index.ts'), 'export {}\n', 'utf8')
    // A plain file named .git is not a valid repository, so git init fails.
    fs.writeFileSync(path.join(dir, '.git'), 'not a git folder\n', 'utf8')
    const result = await ensureProjectRepo(dir)
    expect(result.status).toBe('failed')
    expect(result.ok).toBe(false)
    expect(result.note).toMatch(/Could not set up git in this folder/)
    expect(result.note).toContain('one at a time')
    // The folder is left as it was.
    expect(fs.readFileSync(path.join(dir, '.git'), 'utf8')).toBe('not a git folder\n')
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(false)
  })
})

describe.skipIf(!gitAvailable)('automatic git setup with real git', () => {
  it('makes a plain folder a repo, ignores junk and saves a first commit', async () => {
    const dir = tempDir('nucleus-autogit-new-')
    fs.mkdirSync(path.join(dir, 'src'))
    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'dist'))
    fs.mkdirSync(path.join(dir, 'logs'))
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const answer = 42\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'module.exports = {}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'dist', 'bundle.js'), 'junk\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'logs', 'run.log'), 'junk\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'debug.log'), 'junk\n', 'utf8')
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n', 'utf8')

    const result = await ensureProjectRepo(dir)
    expect(result.status).toBe('created')
    expect(result.ok).toBe(true)
    expect(result.note).toBe(AUTO_GIT_CREATED_NOTE)
    expect(result.note).toBe('Made this folder a git repo and saved a first commit, so agents can work in parallel.')

    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true)
    const ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')
    for (const line of ['node_modules/', 'dist/', 'out/', 'build/', 'logs/', '*.log', '.env', '.env.*']) {
      expect(ignore).toContain(`${line}\n`)
    }

    const log = execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' }).trim().split('\n')
    expect(log).toEqual(['First commit from Nucleus'])

    const tracked = execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8' }).trim().split('\n')
    expect(tracked).toContain('src/index.ts')
    expect(tracked).toContain('README.md')
    expect(tracked).toContain('.gitignore')
    expect(tracked).not.toContain('node_modules/pkg/index.js')
    expect(tracked).not.toContain('dist/bundle.js')
    expect(tracked).not.toContain('logs/run.log')
    expect(tracked).not.toContain('debug.log')
    expect(tracked).not.toContain('.env')

    // No remote was added and the tree is clean after the first commit.
    const remotes = execFileSync('git', ['remote'], { cwd: dir, encoding: 'utf8' }).trim()
    expect(remotes).toBe('')
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).trim()
    expect(status).toBe('')

    // A second call sees the repo and changes nothing.
    const again = await ensureProjectRepo(dir)
    expect(again.status).toBe('already')
    expect(again.ok).toBe(true)
    expect(execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' }).trim()).toBe(
      'First commit from Nucleus'
    )
  })

  it('makes an empty folder a repo with an empty first commit', async () => {
    const dir = tempDir('nucleus-autogit-empty-')
    const result = await ensureProjectRepo(dir)
    expect(result.status).toBe('created')
    const count = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    expect(count).toBe('1')
  })

  it('leaves an existing repo completely untouched', async () => {
    const dir = makeRepo()
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    const commitsBefore = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    // A staged edit and an untracked file must both survive as they are.
    fs.writeFileSync(path.join(dir, 'readme.txt'), 'changed\n', 'utf8')
    execFileSync('git', ['add', 'readme.txt'], { cwd: dir, stdio: 'ignore' })
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'untracked\n', 'utf8')
    const statusBefore = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })

    const result = await ensureProjectRepo(dir)
    expect(result.status).toBe('already')
    expect(result.ok).toBe(true)
    expect(result.note).toBe('This folder is already a git repo. Nothing changed.')

    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()).toBe(headBefore)
    expect(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()).toBe(
      commitsBefore
    )
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })).toBe(statusBefore)
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'readme.txt'), 'utf8')).toBe('changed\n')
  })
})
