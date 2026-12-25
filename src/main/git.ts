import fs from 'node:fs'
import path from 'node:path'
import type {
  GitFileChange,
  GitInfo,
  GitOpResult,
  GitToolsStatus
} from '@shared/types'
import { oneLine, resolveTool, runCommand } from './process'

export interface RepoRef {
  owner: string
  repo: string
  fullName: string
  cloneUrl: string
}

/** Accept owner/repo, https://github.com/owner/repo, github.com/owner/repo and git@github.com:owner/repo.git. */
export function parseRepoInput(input: string): RepoRef | null {
  let value = input.trim().replace(/^["'<]|["'>]$/g, '')
  if (!value) return null
  const build = (owner: string, repoRaw: string): RepoRef | null => {
    const repo = repoRaw.replace(/\.git$/i, '').replace(/\/+$/, '')
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) return null
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') return null
    return { owner, repo, fullName: `${owner}/${repo}`, cloneUrl: `https://github.com/${owner}/${repo}.git` }
  }

  const ssh = /^git@github\.com:([^/\s]+)\/([^\s]+)$/i.exec(value)
  if (ssh) return build(ssh[1], ssh[2])

  const maybeUrl = /^(?:https?:\/\/)?(?:www\.)?github\.com\//i.test(value)
  if (maybeUrl) {
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
      if (url.hostname.toLowerCase() !== 'github.com' && url.hostname.toLowerCase() !== 'www.github.com') return null
      const parts = url.pathname.split('/').filter(Boolean)
      if (parts.length < 2) return null
      value = `${parts[0]}/${parts[1]}`
    } catch {
      return null
    }
  }

  const plain = /^([^/\s]+)\/([^/\s]+)$/.exec(value)
  if (!plain) return null
  return build(plain[1], plain[2])
}

function extraToolDirs(command: string): string[] {
  if (process.platform !== 'win32') return ['/usr/local/bin', '/usr/bin']
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const local = process.env.LOCALAPPDATA || ''
  const dirs: string[] = []
  if (command === 'git') {
    dirs.push(
      path.win32.join(programFiles, 'Git', 'cmd'),
      path.win32.join(programFiles, 'Git', 'bin'),
      path.win32.join(programFilesX86, 'Git', 'cmd'),
      path.win32.join(programFilesX86, 'Git', 'bin')
    )
    if (local) dirs.push(path.win32.join(local, 'Programs', 'Git', 'cmd'))
  } else if (command === 'gh') {
    dirs.push(path.win32.join(programFiles, 'GitHub CLI'))
    if (local) dirs.push(path.win32.join(local, 'GitHub CLI'), path.win32.join(local, 'Programs', 'GitHub CLI'))
  }
  return dirs
}

export function findGit(): string | null {
  return resolveTool('git', process.env, process.platform, extraToolDirs('git'))
}

export function findGh(): string | null {
  return resolveTool('gh', process.env, process.platform, extraToolDirs('gh'))
}

function cleanEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }
}

async function gitRun(cwd: string, args: string[], timeoutMs = 20_000) {
  const git = findGit()
  if (!git) throw new Error('Git was not found. Install Git for Windows, then try again.')
  return runCommand(git, ['-C', cwd, ...args], { timeoutMs, env: cleanEnv() })
}

async function ghRun(args: string[], timeoutMs = 30_000) {
  const gh = findGh()
  if (!gh) throw new Error('GitHub CLI (gh) was not found. Install it from https://cli.github.com, then try again.')
  return runCommand(gh, args, { timeoutMs, env: cleanEnv() })
}

function firstLine(result: { stdout: string; stderr: string }): string {
  return (
    result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ??
    result.stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ??
    ''
  )
}

function detail(result: { stdout: string; stderr: string; spawnError?: string; timedOut: boolean }, fallback: string): string {
  if (result.spawnError) return oneLine(result.spawnError, 300)
  if (result.timedOut) return 'The command timed out.'
  const text = oneLine(`${result.stderr}\n${result.stdout}`.trim(), 400)
  return text || fallback
}

export async function gitToolsStatus(): Promise<GitToolsStatus> {
  const gitPath = findGit()
  const ghPath = findGh()
  const status: GitToolsStatus = {
    git: { found: Boolean(gitPath) },
    gh: { found: Boolean(ghPath), signedIn: null }
  }
  if (gitPath) {
    const result = await runCommand(gitPath, ['--version'], { timeoutMs: 6000, env: cleanEnv() })
    status.git.version = result.code === 0 ? oneLine(firstLine(result), 80) : undefined
    if (result.code !== 0) status.git.note = 'Git did not answer. Check the install.'
  } else {
    status.git.note = 'Git was not found. Install Git for Windows.'
  }
  if (ghPath) {
    const version = await runCommand(ghPath, ['--version'], { timeoutMs: 6000, env: cleanEnv() })
    status.gh.version = version.code === 0 ? oneLine(firstLine(version), 80) : undefined
    const auth = await ghRun(['auth', 'status'], 10_000).catch(() => null)
    if (auth && auth.code === 0) {
      status.gh.signedIn = true
      status.gh.note = 'Signed in with the GitHub CLI login on this PC.'
    } else {
      status.gh.signedIn = false
      status.gh.note = 'Not signed in. Run `gh auth login` in a terminal, then check again.'
    }
  } else {
    status.gh.note = 'GitHub CLI (gh) was not found. Install it from https://cli.github.com.'
  }
  return status
}

export function isProtectedBranch(branch: string | undefined): boolean {
  if (!branch) return false
  const name = branch.trim().replace(/^refs\/heads\//i, '').toLowerCase()
  return name === 'main' || name === 'master'
}

/** Return a plain reason when a branch name cannot be used, or null when it can. */
export function branchNameProblem(raw: string): string | null {
  const name = raw.trim()
  if (!name) return 'Type a branch name first.'
  if (isProtectedBranch(name)) return `Nucleus will not create or push to ${name}. Choose a feature branch name, for example fix/log-drawer.`
  if (name.startsWith('-')) return 'A branch name cannot start with a dash.'
  if (name.length > 100) return 'Keep the branch name under 100 characters.'
  if (/\s/.test(name)) return 'A branch name cannot contain spaces. Use dashes, for example fix/log-drawer.'
  if (/[~^:?*[\\]/.test(name) || name.includes('..') || name.includes('@{') || name.includes('//')) {
    return 'That branch name has characters Git does not allow.'
  }
  if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) {
    return 'That branch name must not start or end with a slash, and must not end with a dot or .lock.'
  }
  if (name.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    return 'Each part of the branch name must be a normal folder name.'
  }
  return null
}

export interface ParsedGitStatus {
  branch?: string
  detached: boolean
  ahead: number
  behind: number
  files: GitFileChange[]
}

/** Read `git status --porcelain=v1 -uall -b`. */
export function parseGitStatus(stdout: string): ParsedGitStatus {
  const files: GitFileChange[] = []
  let branch: string | undefined
  let detached = false
  let ahead = 0
  let behind = 0
  for (const raw of stdout.split(/\r?\n/)) {
    if (!raw) continue
    if (raw.startsWith('## ')) {
      const header = raw.slice(3).trim()
      if (/^HEAD \(no branch\)/.test(header) || /^HEAD \(detached/i.test(header)) {
        detached = true
        const at = /at ([0-9a-f]{7,})/i.exec(header)
        branch = at ? at[1] : undefined
      } else {
        let name = header.split('...')[0].trim()
        if (name.startsWith('No commits yet on ')) name = name.slice('No commits yet on '.length).trim()
        branch = name || undefined
      }
      const up = /\[([^\]]+)\]/.exec(header)
      if (up) {
        const a = /\bahead (\d+)/.exec(up[1])
        const b = /\bbehind (\d+)/.exec(up[1])
        ahead = a ? Number(a[1]) : 0
        behind = b ? Number(b[1]) : 0
      }
      continue
    }
    const code = raw.slice(0, 2)
    let filePath = raw.slice(3).trim()
    const arrow = filePath.lastIndexOf(' -> ')
    if (arrow >= 0) filePath = filePath.slice(arrow + 4).trim()
    if (!filePath) continue
    const status = code.includes('?') ? '??' : code.trim() || 'M'
    files.push({ path: filePath.replace(/^"|"$/g, ''), status })
  }
  return { branch, detached, ahead, behind, files }
}

function remoteLabel(url: string): string {
  const trimmed = url.trim().replace(/\.git$/i, '')
  const https = /^https?:\/\/[^/]+\/(.+)$/i.exec(trimmed)
  if (https) return https[1]
  const ssh = /^git@[^:]+:(.+)$/i.exec(trimmed)
  if (ssh) return ssh[1]
  return trimmed
}

export async function gitInfo(projectPath: string): Promise<GitInfo> {
  if (!projectPath) return { isRepo: false, changedFiles: 0, files: [], note: 'No folder is set.' }
  try {
    if (!fs.statSync(projectPath).isDirectory()) throw new Error('not a folder')
  } catch {
    return { isRepo: false, changedFiles: 0, files: [], note: 'The project folder is missing.' }
  }
  try {
    const probe = await gitRun(projectPath, ['rev-parse', '--is-inside-work-tree'], 8000)
    if (probe.code !== 0 || probe.stdout.trim() !== 'true') {
      return { isRepo: false, changedFiles: 0, files: [], note: 'This folder is not a Git repository.' }
    }
    const status = await gitRun(projectPath, ['status', '--porcelain=v1', '-uall', '-b'], 15_000)
    if (status.code !== 0) {
      return { isRepo: false, changedFiles: 0, files: [], note: detail(status, 'Git status failed.') }
    }
    const parsed = parseGitStatus(status.stdout)
    let remote: string | undefined
    const remoteResult = await gitRun(projectPath, ['remote', 'get-url', 'origin'], 8000)
    if (remoteResult.code === 0 && remoteResult.stdout.trim()) remote = remoteLabel(remoteResult.stdout)
    let top = projectPath
    const topResult = await gitRun(projectPath, ['rev-parse', '--show-toplevel'], 8000)
    if (topResult.code === 0 && topResult.stdout.trim()) top = topResult.stdout.trim()
    return {
      isRepo: true,
      branch: parsed.branch,
      detached: parsed.detached,
      changedFiles: parsed.files.length,
      files: parsed.files,
      protected: isProtectedBranch(parsed.branch) && !parsed.detached,
      ahead: parsed.ahead,
      behind: parsed.behind,
      hasRemote: Boolean(remoteResult.code === 0 && remoteResult.stdout.trim()),
      remote,
      note: top.toLowerCase() !== path.resolve(projectPath).toLowerCase() ? `Git root: ${top}` : undefined
    }
  } catch (error) {
    return {
      isRepo: false,
      changedFiles: 0,
      files: [],
      note: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function connectRepo(repoInput: string, parentDir: string): Promise<{ path: string; remote: string }> {
  const ref = parseRepoInput(repoInput)
  if (!ref) throw new Error('Paste a GitHub link like owner/repo or https://github.com/owner/repo.')
  if (!findGit()) throw new Error('Git was not found. Install Git for Windows, then try again.')
  if (!findGh()) throw new Error('GitHub CLI (gh) was not found. Install it from https://cli.github.com, then try again.')
  const tools = await gitToolsStatus()
  if (tools.gh.signedIn === false) {
    throw new Error('GitHub CLI is not signed in. Run `gh auth login` in a terminal, then try again. Nucleus uses that login and stores no tokens.')
  }
  let stat: fs.Stats
  try {
    stat = fs.statSync(parentDir)
  } catch {
    throw new Error(`The chosen folder does not exist: ${parentDir}`)
  }
  if (!stat.isDirectory()) throw new Error('Choose a folder where Nucleus can clone the repository.')
  const target = path.join(parentDir, ref.repo)
  if (fs.existsSync(target)) {
    throw new Error(`A folder named ${ref.repo} already exists in ${parentDir}. Choose another parent folder, or connect the existing folder with Connect folder.`)
  }
  const result = await ghRun(['repo', 'clone', ref.fullName, target], 240_000)
  if (result.code !== 0) {
    const message = detail(result, `Could not clone ${ref.fullName}.`)
    const hint = /auth|login|credential|permission|404/i.test(message)
      ? ' Check that `gh auth status` shows your login and that you can access this repository.'
      : ''
    throw new Error(`Clone failed: ${message}${hint}`)
  }
  if (!fs.existsSync(path.join(target, '.git'))) {
    throw new Error(`gh finished, but no Git repository appeared in ${target}.`)
  }
  return { path: path.resolve(target), remote: ref.fullName }
}

export async function createBranch(projectPath: string, rawName: string): Promise<GitInfo> {
  const problem = branchNameProblem(rawName)
  if (problem) throw new Error(problem)
  const name = rawName.trim()
  const info = await gitInfo(projectPath)
  if (!info.isRepo) throw new Error(info.note ?? 'This folder is not a Git repository.')
  const check = await gitRun(projectPath, ['check-ref-format', '--branch', name], 8000)
  if (check.code !== 0) throw new Error('Git does not accept that branch name. Try a name like fix/log-drawer.')
  const exists = await gitRun(projectPath, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], 8000)
  if (exists.code === 0) throw new Error(`Branch ${name} already exists. Switch to it, or pick another name.`)
  const created = await gitRun(projectPath, ['checkout', '-b', name], 20_000)
  if (created.code !== 0) throw new Error(`Could not create branch ${name}: ${detail(created, 'git checkout failed.')}`)
  return gitInfo(projectPath)
}

export async function commitAndPush(projectPath: string, rawMessage: string): Promise<GitOpResult> {
  const info = await gitInfo(projectPath)
  if (!info.isRepo) throw new Error(info.note ?? 'This folder is not a Git repository.')
  if (info.detached || !info.branch) {
    throw new Error('HEAD is detached. Create and switch to a branch before committing.')
  }
  const branch = info.branch
  if (isProtectedBranch(branch)) {
    throw new Error(`Nucleus will not commit and push to ${branch}. Create a branch first, then commit and push to that branch.`)
  }
  const message = rawMessage.trim()
  if (message.length > 2000) throw new Error('Keep the commit message under 2,000 characters.')
  if (info.changedFiles > 0 && !message) throw new Error('Enter a commit message first.')
  if (!info.hasRemote) throw new Error('This repository has no origin remote, so there is nowhere to push.')

  let committed = false
  if (info.changedFiles > 0) {
    const add = await gitRun(projectPath, ['add', '-A'], 30_000)
    if (add.code !== 0) throw new Error(`Could not stage changes: ${detail(add, 'git add failed.')}`)
    const commit = await gitRun(projectPath, ['commit', '-m', message], 30_000)
    if (commit.code !== 0) throw new Error(`Commit failed: ${detail(commit, 'git commit failed.')}`)
    committed = true
  }
  const push = await gitRun(projectPath, ['push', '-u', 'origin', branch], 180_000)
  if (push.code !== 0) {
    const failure = detail(push, 'git push failed.')
    const hint = /auth|permission|denied|credential|403|401|could not read username/i.test(failure)
      ? ' Run `gh auth login` and `gh auth setup-git` in a terminal so Git can use your GitHub login, then try again.'
      : ''
    if (!committed && /src refspec|does not match any/i.test(failure)) {
      throw new Error(`Nothing to commit or push on branch ${branch}.`)
    }
    throw new Error(`Push failed: ${failure}${hint}`)
  }
  const next = await gitInfo(projectPath)
  return {
    info: next,
    message: committed ? `Committed changes and pushed ${branch} to origin.` : `Pushed ${branch} to origin.`,
    committed,
    pushed: true
  }
}
