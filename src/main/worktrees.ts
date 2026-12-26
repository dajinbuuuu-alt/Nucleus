import fs from 'node:fs'
import path from 'node:path'
import type { AgentId, TurnWorktree } from '@shared/types'
import { joinPath, oneLine, runCommand, toPlatformPath } from './process'
import { findGit } from './git'

/**
 * Git worktrees give each editing agent its own folder and branch. Two or more
 * agents can then edit code at the same time without touching the same files.
 * Each agent's turn ends in one commit on its own branch, so undo is one reset.
 */

function gitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    NO_COLOR: '1',
    GIT_AUTHOR_NAME: 'Nucleus',
    GIT_AUTHOR_EMAIL: 'nucleus@local',
    GIT_COMMITTER_NAME: 'Nucleus',
    GIT_COMMITTER_EMAIL: 'nucleus@local'
  }
}

async function git(cwd: string, args: string[], timeoutMs = 60_000) {
  const gitPath = findGit()
  if (!gitPath) throw new Error('Git was not found. Install Git for Windows, then try again.')
  return runCommand(gitPath, ['-C', cwd, ...args], { timeoutMs, env: gitEnv() })
}

function failure(result: { stdout: string; stderr: string; spawnError?: string; timedOut: boolean }, fallback: string): string {
  if (result.spawnError) return oneLine(result.spawnError, 300)
  if (result.timedOut) return 'The git command timed out.'
  return oneLine(`${result.stderr}\n${result.stdout}`.trim(), 400) || fallback
}

export function worktreeName(agent: AgentId, turnId: string): { branch: string; dir: string } {
  // Lowercase the key so a turn id that differs only by case cannot make a second
  // branch or folder that collides on Windows.
  const key = turnId.trim().toLowerCase().slice(0, 8)
  return {
    branch: `nucleus/${agent}-${key}`,
    dir: `${agent}-${key}`
  }
}

/** True when the project is a Git repository with at least one commit to branch from. */
export async function canUseWorktrees(projectPath: string): Promise<{ ok: boolean; note?: string }> {
  if (!findGit()) return { ok: false, note: 'Git was not found, so agents edit the project folder one at a time.' }
  const top = await git(projectPath, ['rev-parse', '--is-inside-work-tree'], 8000)
  if (top.code !== 0 || top.stdout.trim() !== 'true') {
    return { ok: false, note: 'The project is not a Git repository, so agents edit the project folder one at a time.' }
  }
  const head = await git(projectPath, ['rev-parse', '--verify', 'HEAD'], 8000)
  if (head.code !== 0) {
    return { ok: false, note: 'The repository has no commits yet, so agents edit the project folder one at a time.' }
  }
  return { ok: true }
}

async function ignoreWorktreeFolder(projectPath: string): Promise<void> {
  try {
    const common = await git(projectPath, ['rev-parse', '--git-common-dir'], 8000)
    if (common.code !== 0) return
    const raw = toPlatformPath(common.stdout.trim())
    const gitDir = path.resolve(projectPath, raw)
    const excludeFile = joinPath(process.platform, gitDir, 'info', 'exclude')
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true })
    let current = ''
    try {
      current = fs.readFileSync(excludeFile, 'utf8')
    } catch {
      current = ''
    }
    if (!current.split(/\r?\n/).includes('.nucleus-worktrees/')) {
      fs.appendFileSync(excludeFile, `${current.endsWith('\n') || current === '' ? '' : '\n'}.nucleus-worktrees/\n`)
    }
  } catch {
    // Not fatal: the worktree branch is still isolated. The main status may show the folder.
  }
}

export async function createWorktree(
  projectPath: string,
  turnId: string,
  agent: AgentId
): Promise<TurnWorktree> {
  const top = await git(projectPath, ['rev-parse', '--show-toplevel'], 8000)
  const root = top.code === 0 && top.stdout.trim() ? toPlatformPath(top.stdout.trim()) : projectPath
  const head = await git(projectPath, ['rev-parse', '--verify', 'HEAD'], 8000)
  if (head.code !== 0) throw new Error('The repository has no commits yet, so a worktree cannot be made.')
  const baseSha = head.stdout.trim()
  const { branch, dir } = worktreeName(agent, turnId)
  const rootDir = joinPath(process.platform, root, '.nucleus-worktrees')
  fs.mkdirSync(rootDir, { recursive: true })
  await ignoreWorktreeFolder(root)
  const worktreePath = joinPath(process.platform, rootDir, dir)
  if (fs.existsSync(worktreePath)) fs.rmSync(worktreePath, { recursive: true, force: true })
  const old = await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], 8000)
  if (old.code === 0) {
    const del = await git(root, ['branch', '-D', branch], 8000)
    if (del.code !== 0) {
      throw new Error(`Could not replace the old branch ${branch}: ${failure(del, 'git branch -D failed.')}`)
    }
  }
  const added = await git(root, ['worktree', 'add', '-b', branch, worktreePath, baseSha], 60_000)
  if (added.code !== 0) {
    throw new Error(`Could not make a worktree for ${agent}: ${failure(added, 'git worktree add failed.')}`)
  }
  return {
    agent,
    branch,
    path: worktreePath,
    baseSha,
    state: 'active',
    files: [],
    startedAt: new Date().toISOString()
  }
}

async function changedFiles(worktreePath: string, baseSha: string): Promise<string[]> {
  const diff = await git(worktreePath, ['diff', '--name-only', baseSha], 15_000)
  if (diff.code === 0) {
    const list = diff.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    if (list.length > 0) return list
  }
  const status = await git(worktreePath, ['status', '--porcelain=v1', '-uall'], 15_000)
  if (status.code !== 0) return []
  return status.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .map((line) => {
      const arrow = line.lastIndexOf(' -> ')
      return arrow >= 0 ? line.slice(arrow + 4).trim() : line
    })
    .filter(Boolean)
}

/** Commit the agent's edits in its worktree. One commit per agent turn. */
export async function commitWorktree(worktree: TurnWorktree, message: string): Promise<TurnWorktree> {
  if (!fs.existsSync(worktree.path)) {
    return { ...worktree, state: 'failed', note: 'The worktree folder is missing.', finishedAt: new Date().toISOString() }
  }
  const add = await git(worktree.path, ['add', '-A'], 60_000)
  if (add.code !== 0) {
    return {
      ...worktree,
      state: 'failed',
      note: `Could not stage the edits: ${failure(add, 'git add failed.')}`,
      finishedAt: new Date().toISOString()
    }
  }
  const staged = await git(worktree.path, ['diff', '--cached', '--quiet'], 15_000)
  let commitSha: string | undefined
  let note = ''
  if (staged.code !== 0) {
    const commit = await git(worktree.path, ['commit', '-m', message.slice(0, 2000)], 60_000)
    if (commit.code !== 0) {
      return {
        ...worktree,
        state: 'failed',
        note: `Could not commit the edits: ${failure(commit, 'git commit failed.')}`,
        files: await changedFiles(worktree.path, worktree.baseSha),
        finishedAt: new Date().toISOString()
      }
    }
    const sha = await git(worktree.path, ['rev-parse', 'HEAD'], 8000)
    commitSha = sha.code === 0 ? sha.stdout.trim() : undefined
  } else {
    note = 'No file changes in this turn.'
  }
  const files = await changedFiles(worktree.path, worktree.baseSha)
  if (commitSha === undefined) {
    const head = await git(worktree.path, ['rev-parse', 'HEAD'], 8000)
    if (head.code === 0 && head.stdout.trim() !== worktree.baseSha) commitSha = head.stdout.trim()
  }
  return {
    ...worktree,
    state: 'done',
    commitSha,
    files,
    note,
    finishedAt: new Date().toISOString()
  }
}

/** Roll the agent's branch back to the commit before its turn and clear its edits. */
export async function undoWorktree(worktree: TurnWorktree): Promise<TurnWorktree> {
  if (!fs.existsSync(worktree.path)) {
    return { ...worktree, note: 'The worktree folder is already gone.' }
  }
  const reset = await git(worktree.path, ['reset', '--hard', worktree.baseSha], 60_000)
  if (reset.code !== 0) throw new Error(`Could not undo: ${failure(reset, 'git reset failed.')}`)
  const clean = await git(worktree.path, ['clean', '-fd'], 60_000)
  if (clean.code !== 0) throw new Error(`Could not clean the worktree: ${failure(clean, 'git clean failed.')}`)
  return {
    ...worktree,
    state: 'undone',
    commitSha: undefined,
    files: [],
    note: `Rolled back ${worktree.branch} to before the agent's turn.`,
    finishedAt: new Date().toISOString()
  }
}

/** Merge stopped because both branches changed the same file. Nothing was merged. */
export class MergeConflictError extends Error {
  readonly files: string[]

  constructor(message: string, files: string[]) {
    super(message)
    this.name = 'MergeConflictError'
    this.files = files
  }
}

/**
 * Merge two (or more) worktree branches into the project's current branch in one
 * go. If any merge has a conflict, abort it, roll the project branch back to where
 * it started, and throw MergeConflictError so the UI can offer Retry or Undo.
 */
export async function mergeWorktreesForPair(
  projectPath: string,
  trees: TurnWorktree[]
): Promise<TurnWorktree[]> {
  if (trees.length === 0) return []
  const check = await git(projectPath, ['status', '--porcelain=v1', '-uall'], 15_000)
  if (check.code !== 0) throw new Error(failure(check, 'Could not read the project Git status.'))
  if (check.stdout.trim()) {
    throw new Error(
      'The project folder has uncommitted changes. Commit or stash them first, then merge these branches. The branches are kept.'
    )
  }
  const pre = await git(projectPath, ['rev-parse', '--verify', 'HEAD'], 8000)
  const preSha = pre.code === 0 ? pre.stdout.trim() : ''
  const merged: TurnWorktree[] = []
  for (const tree of trees) {
    if (tree.state === 'undone') throw new Error(`The branch ${tree.branch} was undone. There is nothing to merge.`)
    if (tree.state === 'merged') {
      merged.push(tree)
      continue
    }
    const message = `Merge Nucleus work from ${tree.branch}`
    const result = await git(projectPath, ['merge', '--no-ff', '--no-edit', '-m', message, tree.branch], 60_000)
    if (result.code !== 0) {
      const conflicts = await git(projectPath, ['diff', '--name-only', '--diff-filter=U'], 15_000)
      const files =
        conflicts.code === 0
          ? conflicts.stdout
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
          : []
      await git(projectPath, ['merge', '--abort'], 15_000).catch(() => undefined)
      if (preSha) await git(projectPath, ['reset', '--hard', preSha], 30_000).catch(() => undefined)
      const where = files.length > 0 ? files.join(', ') : 'a shared file'
      throw new MergeConflictError(
        `The two parts touched the same file (${where}), so Git stopped the merge. Nothing was merged. Fix the files, then press Retry, or press Undo to roll both agent turns back. The branches are kept.`,
        files
      )
    }
    const sha = await git(projectPath, ['rev-parse', 'HEAD'], 8000)
    merged.push({
      ...tree,
      state: 'merged',
      mergedIntoProject: true,
      note: `Merged ${tree.branch} into the project branch${sha.code === 0 ? ` (${sha.stdout.trim().slice(0, 8)})` : ''}.`,
      finishedAt: new Date().toISOString()
    })
  }
  // Remove worktree folders only after every branch merged cleanly.
  for (const tree of merged) {
    if (tree.path && fs.existsSync(tree.path)) {
      await git(projectPath, ['worktree', 'remove', '--force', tree.path], 30_000).catch(() => undefined)
    }
  }
  return merged
}

/** Merge the agent's branch into the project's current branch, or refuse cleanly. */
export async function mergeWorktree(projectPath: string, worktree: TurnWorktree): Promise<TurnWorktree> {
  const check = await git(projectPath, ['status', '--porcelain=v1', '-uall'], 15_000)
  if (check.code !== 0) throw new Error(failure(check, 'Could not read the project Git status.'))
  if (check.stdout.trim()) {
    throw new Error('The project folder has uncommitted changes. Commit or stash them first, then merge this branch. The branch is kept.')
  }
  if (worktree.state === 'undone') throw new Error('This agent turn was undone. There is nothing to merge.')
  const message = `Merge Nucleus work from ${worktree.branch}`
  const merge = await git(projectPath, ['merge', '--no-ff', '--no-edit', '-m', message, worktree.branch], 60_000)
  if (merge.code !== 0) {
    await git(projectPath, ['merge', '--abort'], 15_000)
    throw new Error(
      `Could not merge ${worktree.branch} cleanly: ${failure(merge, 'git merge failed.')} The branch and worktree are kept for you to merge by hand.`
    )
  }
  const sha = await git(projectPath, ['rev-parse', 'HEAD'], 8000)
  // Remove the worktree folder, but keep the branch so undo and review still work.
  await git(projectPath, ['worktree', 'remove', '--force', worktree.path], 30_000).catch(() => undefined)
  return {
    ...worktree,
    state: 'merged',
    note: `Merged ${worktree.branch} into the project branch${sha.code === 0 ? ` (${sha.stdout.trim().slice(0, 8)})` : ''}.`,
    finishedAt: new Date().toISOString()
  }
}
