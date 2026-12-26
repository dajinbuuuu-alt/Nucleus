import fs from 'node:fs'
import path from 'node:path'
import { oneLine, runCommand } from './process'
import { findGit } from './git'

/**
 * Makes a connected project folder a local Git repository when it is not one,
 * so parallel agent worktrees work everywhere. It only runs `git init`, adds a
 * safe `.gitignore` and saves a first commit. It never pushes, never adds a
 * remote and never rewrites history. An existing repository is left alone.
 */

export const AUTO_GIT_CREATED_NOTE =
  'Made this folder a git repo and saved a first commit, so agents can work in parallel.'
export const AUTO_GIT_ALREADY_NOTE = 'This folder is already a git repo. Nothing changed.'
export const AUTO_GIT_FIRST_COMMIT_MESSAGE = 'First commit from Nucleus'

/** Common junk and local secrets. Safe to ignore in almost every project. */
export const AUTO_GIT_IGNORE_LINES = [
  'node_modules/',
  'dist/',
  'out/',
  'build/',
  '.next/',
  '.nuxt/',
  '.cache/',
  'coverage/',
  'logs/',
  '*.log',
  'npm-debug.log*',
  'yarn-debug.log*',
  'yarn-error.log*',
  'pnpm-debug.log*',
  '.env',
  '.env.*',
  '!.env.example',
  '*.tsbuildinfo',
  '.DS_Store',
  'Thumbs.db',
  '__pycache__/',
  '*.pyc',
  '.venv/',
  'venv/',
  '.nucleus-worktrees/'
]

const IGNORE_HEADER =
  '# Junk files and local secrets. Nucleus added this so parallel agents start from a clean first commit.\n'

export type AutoGitStatus = 'created' | 'already' | 'disabled' | 'failed'

export interface AutoGitResult {
  status: AutoGitStatus
  /** True only when the folder is a Git repository with a commit after this call. */
  ok: boolean
  /** Plain words for the UI and the run log. Empty when the switch is off. */
  note: string
}

export interface AutoGitOptions {
  /** False turns automatic setup off. Default is on. */
  enabled?: boolean
  /** Test hook. Use this Git executable instead of searching for one. */
  gitPath?: string | null
}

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

function detail(result: { stdout: string; stderr: string; spawnError?: string; timedOut: boolean }, fallback: string): string {
  if (result.spawnError) return oneLine(result.spawnError, 300)
  if (result.timedOut) return 'The git command timed out.'
  return oneLine(`${result.stderr}\n${result.stdout}`.trim(), 400) || fallback
}

/** Add the missing ignore lines and keep every line that is already there. */
export function ensureIgnoreLines(folder: string): void {
  const file = path.join(folder, '.gitignore')
  let current = ''
  try {
    current = fs.readFileSync(file, 'utf8')
  } catch {
    current = ''
  }
  const existing = new Set(
    current
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  )
  const missing = AUTO_GIT_IGNORE_LINES.filter((line) => !existing.has(line))
  if (missing.length === 0) return
  if (!current) {
    fs.writeFileSync(file, `${IGNORE_HEADER}${AUTO_GIT_IGNORE_LINES.join('\n')}\n`, 'utf8')
    return
  }
  const prefix = current.endsWith('\n') ? '' : '\n'
  fs.writeFileSync(file, `${current}${prefix}${missing.join('\n')}\n`, 'utf8')
}

export async function ensureProjectRepo(folder: string, options: AutoGitOptions = {}): Promise<AutoGitResult> {
  if (options.enabled === false) {
    return { status: 'disabled', ok: false, note: '' }
  }
  const resolved = path.resolve(folder)
  try {
    if (!fs.statSync(resolved).isDirectory()) {
      return { status: 'failed', ok: false, note: 'Could not set up git: the chosen path is not a folder.' }
    }
  } catch {
    return { status: 'failed', ok: false, note: 'Could not set up git: the folder does not exist.' }
  }

  const gitPath = options.gitPath === undefined ? findGit() : options.gitPath
  if (!gitPath) {
    return {
      status: 'failed',
      ok: false,
      note: 'Could not set up git: Git was not found. Install Git for Windows. Agents will edit this folder one at a time.'
    }
  }

  const git = (args: string[], timeoutMs = 30_000) =>
    runCommand(gitPath, ['-C', resolved, ...args], { timeoutMs, env: gitEnv() })

  const inside = await git(['rev-parse', '--is-inside-work-tree'], 8000)
  if (inside.code === 0 && inside.stdout.trim() === 'true') {
    return { status: 'already', ok: true, note: AUTO_GIT_ALREADY_NOTE }
  }

  const init = await git(['init'])
  if (init.code !== 0) {
    return {
      status: 'failed',
      ok: false,
      note: `Could not set up git in this folder: ${detail(init, 'git init failed.')} Agents will edit this folder one at a time.`
    }
  }

  try {
    ensureIgnoreLines(resolved)
  } catch (error) {
    return {
      status: 'failed',
      ok: false,
      note: `Nucleus made a git repo, but could not write the .gitignore file: ${oneLine(error instanceof Error ? error.message : String(error), 300)}. Agents will edit this folder one at a time.`
    }
  }

  const add = await git(['add', '-A'], 60_000)
  if (add.code !== 0) {
    return {
      status: 'failed',
      ok: false,
      note: `Nucleus made a git repo, but could not save the files for the first commit: ${detail(add, 'git add failed.')} Agents will edit this folder one at a time.`
    }
  }

  // An empty folder has nothing staged. An empty first commit still gives agents a base to branch from.
  const staged = await git(['diff', '--cached', '--quiet'])
  const commit =
    staged.code === 0
      ? await git(['commit', '--allow-empty', '-m', AUTO_GIT_FIRST_COMMIT_MESSAGE], 60_000)
      : await git(['commit', '-m', AUTO_GIT_FIRST_COMMIT_MESSAGE], 60_000)
  if (commit.code !== 0) {
    return {
      status: 'failed',
      ok: false,
      note: `Nucleus made a git repo, but the first commit failed: ${detail(commit, 'git commit failed.')} Agents will edit this folder one at a time.`
    }
  }

  return { status: 'created', ok: true, note: AUTO_GIT_CREATED_NOTE }
}
