import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { AGENT_IDS, type AgentId, type SkillEntry } from '@shared/types'
import { findGit, parseRepoInput } from './git'
import { oneLine, resolveTool, runCommand } from './process'

/**
 * Skills are folders from GitHub with a SKILL.md file of instructions. Nucleus
 * keeps a copy in its own data folder and gives the text to the agents that have
 * the skill switched on.
 */

export const SKILL_FILENAMES = ['SKILL.md']

export interface ParsedSkillFile {
  name: string
  description: string
  instructions: string
}

function clean(text: string, max: number): string {
  return oneLine(text, max)
}

/** Read a SKILL.md file: YAML front matter (name, description) plus the body. */
export function parseSkillMarkdown(text: string, fallbackName: string): ParsedSkillFile {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  let body = source
  let name = ''
  let description = ''
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(source)
  if (front) {
    body = source.slice(front[0].length)
    for (const line of front[1].split('\n')) {
      const match = /^([A-Za-z0-9_-]+)\s*:\s*(.+?)\s*$/.exec(line)
      if (!match) continue
      const key = match[1].toLowerCase()
      const value = match[2].replace(/^["']|["']$/g, '').trim()
      if (key === 'name' && value) name = value
      if (key === 'description' && value) description = value
    }
  }
  if (!description) {
    const heading = /^#\s+(.+)$/m.exec(body)
    const paragraph = body
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('#') && !line.startsWith('```'))
    description = paragraph ? paragraph.slice(0, 240) : heading ? heading[1].trim().slice(0, 240) : ''
  }
  if (!name) {
    const heading = /^#\s+(.+)$/m.exec(body)
    name = heading ? heading[1].trim() : fallbackName
  }
  return {
    name: clean(name, 80),
    description: clean(description, 300),
    instructions: body.trim().slice(0, 6000)
  }
}

/** Find SKILL.md files in a folder, up to three folders deep. Names are sorted. */
export function findSkillFiles(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 3) walk(full, depth + 1)
      } else if (entry.isFile() && SKILL_FILENAMES.includes(entry.name)) {
        found.push(path.relative(root, full).split(path.sep).join('/'))
      }
    }
  }
  walk(root, 0)
  return found.sort()
}

export function skillsFolder(storeDir: string): string {
  return path.join(storeDir, 'skills')
}

export function skillFolder(storeDir: string, entry: Pick<SkillEntry, 'path'>): string {
  return path.join(skillsFolder(storeDir), entry.path)
}

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' }
}

function repoId(owner: string, repo: string): string {
  return `${owner}/${repo}`.toLowerCase()
}

/** Clone or refresh a skill repo and build the stored entry. */
export async function installSkillFromGitHub(
  storeDir: string,
  repoInput: string,
  now: string = new Date().toISOString()
): Promise<SkillEntry> {
  const ref = parseRepoInput(repoInput)
  if (!ref) {
    throw new Error('Paste a GitHub link like https://github.com/owner/repo or owner/repo.')
  }
  const gitPath = findGit() || resolveTool('git')
  if (!gitPath) throw new Error('Git was not found. Install Git for Windows, then try again.')
  const base = skillsFolder(storeDir)
  fs.mkdirSync(base, { recursive: true })
  const folderName = crypto.createHash('sha1').update(ref.fullName.toLowerCase()).digest('hex').slice(0, 12)
  const target = path.join(base, folderName)
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true })
  }
  const clone = await runCommand(gitPath, ['clone', '--depth', '1', ref.cloneUrl, target], {
    timeoutMs: 180_000,
    env: gitEnv()
  })
  if (clone.code !== 0) {
    fs.rmSync(target, { recursive: true, force: true })
    const detail = oneLine(clone.spawnError || clone.stderr || clone.stdout || 'git clone failed', 300)
    throw new Error(`Could not clone ${ref.fullName}: ${detail}`)
  }
  const files = findSkillFiles(target)
  if (files.length === 0) {
    fs.rmSync(target, { recursive: true, force: true })
    throw new Error(`${ref.fullName} has no SKILL.md file. A skill is a folder with a SKILL.md file of instructions.`)
  }
  let main: ParsedSkillFile | null = null
  let parsedFiles = files
  for (const file of files) {
    try {
      main = parseSkillMarkdown(fs.readFileSync(path.join(target, file), 'utf8'), ref.repo)
      break
    } catch {
      // Try the next SKILL.md file.
    }
  }
  if (!main) {
    fs.rmSync(target, { recursive: true, force: true })
    throw new Error(`${ref.fullName} has no readable SKILL.md file.`)
  }
  return {
    id: repoId(ref.owner, ref.repo),
    owner: ref.owner,
    repo: ref.repo,
    url: `https://github.com/${ref.fullName}`,
    name: main.name || ref.repo,
    description: main.description,
    path: folderName,
    files: parsedFiles,
    enabledFor: [...AGENT_IDS],
    addedAt: now
  }
}

export function removeSkillFiles(storeDir: string, entry: SkillEntry): void {
  const folder = skillFolder(storeDir, entry)
  const base = skillsFolder(storeDir)
  if (!path.resolve(folder).startsWith(path.resolve(base) + path.sep)) return
  try {
    fs.rmSync(folder, { recursive: true, force: true })
  } catch {
    // The stored entry is removed even if the folder cannot be deleted now.
  }
}

export interface LoadedSkill {
  id: string
  name: string
  description: string
  instructions: string
  file: string
}

/** Read the skill text for the agents that have the skill switched on. */
export function loadSkillsForAgent(storeDir: string, entries: SkillEntry[], agent: AgentId): LoadedSkill[] {
  const loaded: LoadedSkill[] = []
  for (const entry of entries) {
    if (!entry.enabledFor.includes(agent)) continue
    const folder = skillFolder(storeDir, entry)
    for (const file of entry.files.slice(0, 3)) {
      try {
        const full = path.join(folder, file)
        if (!path.resolve(full).startsWith(path.resolve(folder) + path.sep)) continue
        const parsed = parseSkillMarkdown(fs.readFileSync(full, 'utf8'), entry.name)
        loaded.push({
          id: entry.id,
          name: parsed.name || entry.name,
          description: parsed.description || entry.description,
          instructions: parsed.instructions,
          file
        })
      } catch {
        // A missing file is skipped; the skill entry stays for the user to fix or remove.
      }
    }
  }
  return loaded
}

export function skillsPromptBlock(skills: LoadedSkill[]): string {
  if (skills.length === 0) return ''
  const parts = ['Skills available to you. Use these instructions when they fit this task:']
  for (const skill of skills) {
    parts.push('', `Skill: ${skill.name}${skill.description ? ` — ${skill.description}` : ''}`, skill.instructions)
  }
  return parts.join('\n')
}
