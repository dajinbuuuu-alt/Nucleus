import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  branchNameProblem,
  commitAndPush,
  createBranch,
  findGit,
  gitInfo,
  isProtectedBranch,
  parseGitStatus,
  parseRepoInput
} from './git'

describe('parseRepoInput', () => {
  it('accepts owner/repo, full links, links without a protocol and SSH links', () => {
    const expected = {
      owner: 'dajin',
      repo: 'nucleus',
      fullName: 'dajin/nucleus',
      cloneUrl: 'https://github.com/dajin/nucleus.git'
    }
    expect(parseRepoInput('dajin/nucleus')).toEqual(expected)
    expect(parseRepoInput('  dajin/nucleus.git  ')).toEqual(expected)
    expect(parseRepoInput('https://github.com/dajin/nucleus')).toEqual(expected)
    expect(parseRepoInput('https://github.com/dajin/nucleus.git')).toEqual(expected)
    expect(parseRepoInput('https://www.github.com/dajin/nucleus/')).toEqual(expected)
    expect(parseRepoInput('github.com/dajin/nucleus')).toEqual(expected)
    expect(parseRepoInput('git@github.com:dajin/nucleus.git')).toEqual(expected)
    expect(parseRepoInput('"https://github.com/dajin/nucleus"')).toEqual(expected)
  })

  it('rejects other hosts, empty input and impossible names', () => {
    expect(parseRepoInput('')).toBeNull()
    expect(parseRepoInput('just-a-name')).toBeNull()
    expect(parseRepoInput('https://gitlab.com/dajin/nucleus')).toBeNull()
    expect(parseRepoInput('https://github.com/dajin')).toBeNull()
    expect(parseRepoInput('-bad/nucleus')).toBeNull()
    expect(parseRepoInput('dajin/..')).toBeNull()
    expect(parseRepoInput('dajin/nucleus/extra')).toBeNull()
  })
})

describe('branch rules', () => {
  it('protects main and master, including refs/heads and different case', () => {
    expect(isProtectedBranch('main')).toBe(true)
    expect(isProtectedBranch('master')).toBe(true)
    expect(isProtectedBranch('refs/heads/Main')).toBe(true)
    expect(isProtectedBranch(' MAIN ')).toBe(true)
    expect(isProtectedBranch('main-fix')).toBe(false)
    expect(isProtectedBranch('feature/master')).toBe(false)
    expect(isProtectedBranch(undefined)).toBe(false)
  })

  it('explains why a branch name cannot be used and accepts a normal feature name', () => {
    expect(branchNameProblem('')).toBe('Type a branch name first.')
    expect(branchNameProblem('main')).toContain('will not create or push to main')
    expect(branchNameProblem('master')).toContain('will not create or push to master')
    expect(branchNameProblem('-oops')).toContain('cannot start with a dash')
    expect(branchNameProblem('two words')).toContain('cannot contain spaces')
    expect(branchNameProblem('a..b')).toContain('characters Git does not allow')
    expect(branchNameProblem('x'.repeat(101))).toContain('under 100 characters')
    expect(branchNameProblem('fix/log-drawer')).toBeNull()
    expect(branchNameProblem('feat/checker_slot-2')).toBeNull()
  })
})

describe('parseGitStatus', () => {
  it('reads a tracking branch with ahead, behind, modified, untracked and renamed files', () => {
    const parsed = parseGitStatus(
      [
        '## feat/log-drawer-copy...origin/feat/log-drawer-copy [ahead 2, behind 1]',
        ' M src/renderer/src/LogDrawer.tsx',
        '?? src/renderer/src/LogDrawer.test.tsx',
        'R  old.ts -> new.ts',
        ''
      ].join('\r\n')
    )
    expect(parsed.branch).toBe('feat/log-drawer-copy')
    expect(parsed.detached).toBe(false)
    expect(parsed.ahead).toBe(2)
    expect(parsed.behind).toBe(1)
    expect(parsed.files).toEqual([
      { path: 'src/renderer/src/LogDrawer.tsx', status: 'M' },
      { path: 'src/renderer/src/LogDrawer.test.tsx', status: '??' },
      { path: 'new.ts', status: 'R' }
    ])
  })

  it('reads a detached HEAD and a branch with no commits yet', () => {
    const detached = parseGitStatus('## HEAD (no branch)\n M file.ts\n')
    expect(detached.detached).toBe(true)
    expect(detached.branch).toBeUndefined()
    expect(detached.files).toEqual([{ path: 'file.ts', status: 'M' }])

    const fresh = parseGitStatus('## No commits yet on main\nA  first.ts\n')
    expect(fresh).toMatchObject({ branch: 'main', detached: false, ahead: 0, behind: 0 })
    expect(fresh.files).toEqual([{ path: 'first.ts', status: 'A' }])
  })
})

const gitAvailable = Boolean(findGit())
const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!gitAvailable)('real Git repository checks', () => {
  function makeRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-git-'))
    temps.push(dir)
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial'],
      { cwd: dir, stdio: 'ignore' }
    )
    return dir
  }

  it('reports branch, changed files and the protected flag, then refuses to commit and push to main', async () => {
    const dir = makeRepo()
    const empty = await gitInfo(dir)
    expect(empty).toMatchObject({ isRepo: true, branch: 'main', protected: true, changedFiles: 0 })
    fs.writeFileSync(path.join(dir, 'note.txt'), 'hello\n', 'utf8')
    const dirty = await gitInfo(dir)
    expect(dirty.changedFiles).toBe(1)
    expect(dirty.files[0]).toEqual({ path: 'note.txt', status: '??' })

    await expect(commitAndPush(dir, 'Add a note')).rejects.toThrow(
      'Nucleus will not commit and push to main. Create a branch first, then commit and push to that branch.'
    )
  })

  it('creates a feature branch, refuses protected names, and reports a missing remote on push', async () => {
    const dir = makeRepo()
    await expect(createBranch(dir, 'main')).rejects.toThrow('will not create or push to main')
    const info = await createBranch(dir, 'fix/log-drawer')
    expect(info).toMatchObject({ branch: 'fix/log-drawer', protected: false })
    await expect(createBranch(dir, 'fix/log-drawer')).rejects.toThrow('already exists')
    fs.writeFileSync(path.join(dir, 'note.txt'), 'hello\n', 'utf8')
    await expect(commitAndPush(dir, 'Add a note')).rejects.toThrow('no origin remote')
  })

  it('reports a plain folder as not a Git repository', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-plain-'))
    temps.push(dir)
    const info = await gitInfo(dir)
    expect(info).toMatchObject({ isRepo: false, changedFiles: 0 })
    expect(info.note).toContain('not a Git repository')
  })
})
