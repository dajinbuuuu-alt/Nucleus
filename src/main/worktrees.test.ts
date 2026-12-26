import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { findGit } from './git'
import {
  MergeConflictError,
  canUseWorktrees,
  commitWorktree,
  createWorktree,
  mergeWorktree,
  mergeWorktreesForPair,
  undoWorktree,
  worktreeName
} from './worktrees'

const gitAvailable = Boolean(findGit())
const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('worktree helpers without a repository', () => {
  it('uses lowercase branch and folder names so case variants cannot collide on Windows', () => {
    expect(worktreeName('codex', 'TURN-ABCDEF12')).toEqual({
      branch: 'nucleus/codex-turn-abc',
      dir: 'codex-turn-abc'
    })
    expect(worktreeName('opencode', 'Turn-ABCDEF12')).toEqual(worktreeName('opencode', 'turn-abcdef12'))
  })

  it('reports a plain folder as not able to use worktrees', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-plain-wt-'))
    temps.push(dir)
    const result = await canUseWorktrees(dir)
    expect(result.ok).toBe(false)
    expect(result.note).toBeTruthy()
  })
})

describe.skipIf(!gitAvailable)('real Git worktrees for parallel agents', () => {
  /** Read a file with normalized line endings so CRLF checkouts on Windows pass. */
  function readText(file: string): string {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  }

  function makeRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-wt-'))
    temps.push(dir)
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    fs.writeFileSync(path.join(dir, 'shared.txt'), 'base\n', 'utf8')
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' })
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Initial'],
      { cwd: dir, stdio: 'ignore' }
    )
    return dir
  }

  it('gives two agents separate folders and branches from the same base', async () => {
    const repo = makeRepo()
    expect((await canUseWorktrees(repo)).ok).toBe(true)
    const [codex, opencode] = await Promise.all([
      createWorktree(repo, 'turn-abcdef12', 'codex'),
      createWorktree(repo, 'turn-abcdef12', 'opencode')
    ])
    expect(codex.branch).toBe('nucleus/codex-turn-abc')
    expect(opencode.branch).toBe('nucleus/opencode-turn-abc')
    expect(codex.path).not.toBe(opencode.path)
    expect(fs.existsSync(codex.path)).toBe(true)
    expect(fs.existsSync(opencode.path)).toBe(true)
    expect(codex.baseSha).toBe(opencode.baseSha)
    // The main folder stays clean; the worktree folder is excluded from status.
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' })
    expect(status.trim()).toBe('')
  })

  it('commits each agent turn to its own branch and keeps the files apart', async () => {
    const repo = makeRepo()
    const codex = await createWorktree(repo, 'turn-11112222', 'codex')
    const opencode = await createWorktree(repo, 'turn-11112222', 'opencode')
    fs.writeFileSync(path.join(codex.path, 'codex.txt'), 'codex edit\n', 'utf8')
    fs.writeFileSync(path.join(opencode.path, 'opencode.txt'), 'opencode edit\n', 'utf8')
    fs.writeFileSync(path.join(codex.path, 'shared.txt'), 'codex version\n', 'utf8')
    fs.writeFileSync(path.join(opencode.path, 'shared.txt'), 'opencode version\n', 'utf8')

    const doneCodex = await commitWorktree(codex, 'Nucleus: Codex work')
    const doneOpencode = await commitWorktree(opencode, 'Nucleus: OpenCode work')
    expect(doneCodex.state).toBe('done')
    expect(doneCodex.commitSha).toBeTruthy()
    expect(doneCodex.files.sort()).toEqual(['codex.txt', 'shared.txt'])
    expect(doneOpencode.files.sort()).toEqual(['opencode.txt', 'shared.txt'])
    expect(doneCodex.commitSha).not.toBe(doneOpencode.commitSha)
    // Each branch has only its own version of the shared file.
    expect(readText(path.join(codex.path, 'shared.txt'))).toBe('codex version\n')
    expect(readText(path.join(opencode.path, 'shared.txt'))).toBe('opencode version\n')
    // The main folder still has the base file.
    expect(readText(path.join(repo, 'shared.txt'))).toBe('base\n')
  })

  it('undoes one agent turn back to the commit before it without touching the other branch', async () => {
    const repo = makeRepo()
    const codex = await createWorktree(repo, 'turn-33334444', 'codex')
    const opencode = await createWorktree(repo, 'turn-33334444', 'opencode')
    fs.writeFileSync(path.join(codex.path, 'codex.txt'), 'codex edit\n', 'utf8')
    fs.writeFileSync(path.join(opencode.path, 'opencode.txt'), 'opencode edit\n', 'utf8')
    const doneCodex = await commitWorktree(codex, 'Codex turn')
    const doneOpencode = await commitWorktree(opencode, 'OpenCode turn')

    const undone = await undoWorktree(doneCodex)
    expect(undone.state).toBe('undone')
    expect(undone.files).toEqual([])
    expect(undone.commitSha).toBeUndefined()
    expect(fs.existsSync(path.join(codex.path, 'codex.txt'))).toBe(false)
    expect(readText(path.join(codex.path, 'shared.txt'))).toBe('base\n')
    // The other agent's turn is still there.
    expect(fs.existsSync(path.join(opencode.path, 'opencode.txt'))).toBe(true)
    expect(doneOpencode.commitSha).toBeTruthy()
  })

  it('merges a finished branch into the project and refuses a dirty project folder', async () => {
    const repo = makeRepo()
    const codex = await createWorktree(repo, 'turn-55556666', 'codex')
    fs.writeFileSync(path.join(codex.path, 'codex.txt'), 'merged content\n', 'utf8')
    const done = await commitWorktree(codex, 'Codex turn')

    fs.writeFileSync(path.join(repo, 'dirty.txt'), 'not committed\n', 'utf8')
    await expect(mergeWorktree(repo, done)).rejects.toThrow('uncommitted changes')
    fs.rmSync(path.join(repo, 'dirty.txt'))

    const merged = await mergeWorktree(repo, done)
    expect(merged.state).toBe('merged')
    expect(readText(path.join(repo, 'codex.txt'))).toBe('merged content\n')
    const log = execFileSync('git', ['log', '--oneline', '-3'], { cwd: repo, encoding: 'utf8' })
    expect(log).toContain('Merge Nucleus work from nucleus/codex-turn-555')
  })

  it('merges both paired branches cleanly into the project branch', async () => {
    const repo = makeRepo()
    const [codex, freebuff] = await Promise.all([
      createWorktree(repo, 'turn-77778888', 'codex'),
      createWorktree(repo, 'turn-77778888', 'freebuff')
    ])
    fs.writeFileSync(path.join(codex.path, 'part-a.txt'), 'part A\n', 'utf8')
    fs.writeFileSync(path.join(freebuff.path, 'part-b.txt'), 'part B\n', 'utf8')
    const doneCodex = await commitWorktree(codex, 'Nucleus: Codex Part A')
    const doneFree = await commitWorktree(freebuff, 'Nucleus: Freebuff Part B')

    const merged = await mergeWorktreesForPair(repo, [doneCodex, doneFree])
    expect(merged.map((tree) => tree.state)).toEqual(['merged', 'merged'])
    expect(merged.every((tree) => tree.mergedIntoProject)).toBe(true)
    expect(readText(path.join(repo, 'part-a.txt'))).toBe('part A\n')
    expect(readText(path.join(repo, 'part-b.txt'))).toBe('part B\n')
    const log = execFileSync('git', ['log', '--oneline', '-5'], { cwd: repo, encoding: 'utf8' })
    expect(log).toContain('Merge Nucleus work from nucleus/codex-turn-777')
    expect(log).toContain('Merge Nucleus work from nucleus/freebuff-turn-777')
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' })
    expect(status.trim()).toBe('')
  })

  it('stops on a shared-file conflict and leaves the project branch as it was', async () => {
    const repo = makeRepo()
    const [codex, freebuff] = await Promise.all([
      createWorktree(repo, 'turn-99990000', 'codex'),
      createWorktree(repo, 'turn-99990000', 'freebuff')
    ])
    fs.writeFileSync(path.join(codex.path, 'shared.txt'), 'codex version\n', 'utf8')
    fs.writeFileSync(path.join(freebuff.path, 'shared.txt'), 'freebuff version\n', 'utf8')
    const doneCodex = await commitWorktree(codex, 'Nucleus: Codex Part A')
    const doneFree = await commitWorktree(freebuff, 'Nucleus: Freebuff Part B')

    let error: unknown = null
    try {
      await mergeWorktreesForPair(repo, [doneCodex, doneFree])
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(MergeConflictError)
    expect((error as MergeConflictError).files).toContain('shared.txt')
    expect((error as MergeConflictError).message).toContain('shared.txt')
    expect(readText(path.join(repo, 'shared.txt'))).toBe('base\n')
    expect(fs.existsSync(path.join(codex.path, 'shared.txt'))).toBe(true)
    expect(fs.existsSync(path.join(freebuff.path, 'shared.txt'))).toBe(true)
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' })
    expect(status.trim()).toBe('')
  })
})
