import fs from 'node:fs'
import path from 'node:path'
import type { IntentBrief, SplitPart, TurnSplit } from '@shared/types'

/**
 * Split one edit task into Part A and Part B with no shared files or areas.
 * A model may propose a split; the app checks and repairs it. When there is no
 * good proposal, the app splits by the brief's requirements or by the file list.
 * A one-file or one-change task is not split.
 */

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  '.next',
  'coverage',
  '.nucleus-worktrees',
  '.cache'
])

const KNOWN_EXT = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'md',
  'mdx',
  'css',
  'scss',
  'html',
  'yml',
  'yaml',
  'toml',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'cs',
  'rb',
  'php',
  'sh',
  'ps1',
  'bat',
  'cmd',
  'sql',
  'txt',
  'xml',
  'svg',
  'lock'
])

const FILE_RE = /(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.[A-Za-z][A-Za-z0-9]{0,7}\b/g

export interface SplitProposalPart {
  title?: string
  instructions?: string
  owns?: string[]
}

export interface SplitInput {
  title: string
  instructions: string
  brief?: Pick<IntentBrief, 'whatYouWant' | 'requirements' | 'doneLooksLike' | 'assumptions'> | null
  message: string
  /** Relative files that exist in the project. Used to keep real paths. */
  projectFiles?: string[]
  /** Optional model proposal. The app checks it before use. */
  proposal?: { parts?: SplitProposalPart[] }
}

export interface ProposalResult {
  ok: boolean
  parts: SplitPart[]
  dropped: string[]
  reason?: string
}

function normalizePath(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase()
}

function unique(list: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    const key = item.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item.trim())
  }
  return out
}

/** Relative file paths in a project, for split checks. Skips heavy and hidden folders. */
export function listProjectFiles(projectPath: string, max = 1500): string[] {
  const out: string[] = []
  const walk = (dir: string, prefix: string): void => {
    if (out.length >= max) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= max) return
      if (entry.name.startsWith('.') && entry.name !== '.github') {
        if (SKIP_DIRS.has(entry.name)) continue
      }
      if (SKIP_DIRS.has(entry.name)) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel)
      else if (entry.isFile()) out.push(rel)
    }
  }
  walk(projectPath, '')
  return out
}

/** File names with a known code or document extension that the text names. */
export function mentionedFiles(text: string, projectFiles?: string[]): string[] {
  const listed = projectFiles && projectFiles.length > 0 ? new Set(projectFiles.map(normalizePath)) : null
  const baseMap = new Map<string, string[]>()
  if (projectFiles) {
    for (const file of projectFiles) {
      const base = path.posix.basename(file).toLowerCase()
      baseMap.set(base, [...(baseMap.get(base) ?? []), normalizePath(file)])
    }
  }
  const found: string[] = []
  for (const match of text.matchAll(FILE_RE)) {
    const raw = match[0].replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
    const ext = (raw.split('.').pop() ?? '').toLowerCase()
    if (!KNOWN_EXT.has(ext)) continue
    const key = normalizePath(raw)
    if (listed) {
      if (listed.has(key)) found.push(raw)
      else {
        const bases = baseMap.get(path.posix.basename(key)) ?? []
        if (bases.length === 1) found.push(bases[0])
        else if (raw.includes('/') && [...listed].some((file) => file.endsWith(`/${key}`))) found.push(raw)
      }
    } else {
      found.push(raw)
    }
  }
  return unique(found)
}

/** One creative deliverable that must stay in one agent's hands. */
const CREATIVE_BUILD_RE =
  /\b(?:make|create|build|produce|generate|design|render|animate|record|edit)\b[^.\n]{0,60}\b(?:motion video|video|animation|movie|film|trailer|logo|poster|illustration|infographic|image|song|music|audio|jingle|slideshow|presentation|3d model)\b/i

/** True when the request builds one creative artifact, such as a motion video. */
export function isSingleCreativeBuild(text: string): boolean {
  return CREATIVE_BUILD_RE.test(text)
}

function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean
}

function areaLabel(text: string): string {
  return `Area: ${clip(text, 70)}`
}

function splitSentences(text: string): string[] {
  return text
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map((line) => line.replace(/^[-*\d.)\s]+/, '').trim())
    .filter((line) => line.length >= 3)
}

function requirementsOf(input: SplitInput): string[] {
  const fromBrief = (input.brief?.requirements ?? []).map((item) => item.trim()).filter(Boolean)
  if (fromBrief.length >= 2) return fromBrief
  const fromInstructions = splitSentences(input.instructions)
  if (fromInstructions.length >= 2) return fromInstructions
  if (fromBrief.length === 1) return fromBrief
  return fromInstructions
}

function makePart(id: 'A' | 'B', items: string[], owns: string[], taskTitle: string): SplitPart {
  const joined = items.join(' ')
  const title = clip(items[0] ?? taskTitle, 70)
  return {
    id,
    title: `${id === 'A' ? 'Part A' : 'Part B'}: ${title}`,
    instructions: [
      `Do only this part of the task (Part ${id}). Another agent works on the other part at the same time.`,
      '',
      'Your requirements:',
      ...items.map((item) => `- ${item}`),
      '',
      owns.length > 0
        ? `Files or areas you own: ${owns.join(', ')}. Change only these.`
        : 'Change only the files named above.'
    ].join('\n'),
    owns: owns.length > 0 ? owns : [areaLabel(joined || taskTitle)]
  }
}

function ownsKey(owns: string[]): string {
  return owns.map((item) => item.trim().toLowerCase()).sort().join('|')
}

/** Check a model split. Shared files are dropped; an empty or missing part is rejected. */
export function validateSplitProposal(proposal: { parts?: SplitProposalPart[] } | undefined): ProposalResult {
  const parts = proposal?.parts ?? []
  if (!parts || parts.length !== 2) {
    return { ok: false, parts: [], dropped: [], reason: 'The split needs exactly two parts.' }
  }
  const cleaned = parts.map((part, index) => {
    const title = typeof part?.title === 'string' ? part.title.trim().slice(0, 120) : ''
    const instructions = typeof part?.instructions === 'string' ? part.instructions.trim() : ''
    const owns = Array.isArray(part?.owns)
      ? unique(part.owns.filter((item): item is string => typeof item === 'string' && item.trim().length > 0))
      : []
    return { id: (index === 0 ? 'A' : 'B') as 'A' | 'B', title, instructions, owns }
  })
  if (cleaned.some((part) => !part.instructions)) {
    return { ok: false, parts: [], dropped: [], reason: 'A part of the split is empty.' }
  }
  const keysA = new Set(cleaned[0].owns.map((item) => normalizePath(item)))
  const dropped: string[] = []
  const keepA: string[] = []
  const keepB: string[] = []
  for (const item of cleaned[0].owns) {
    if (cleaned[1].owns.some((other) => normalizePath(other) === normalizePath(item))) {
      if (!dropped.some((file) => normalizePath(file) === normalizePath(item))) dropped.push(item)
    } else keepA.push(item)
  }
  for (const item of cleaned[1].owns) {
    if (keysA.has(normalizePath(item))) continue
    keepB.push(item)
  }
  if (keepA.length === 0 || keepB.length === 0) {
    return {
      ok: false,
      parts: [],
      dropped,
      reason: 'After shared files were dropped, one part had nothing left to own.'
    }
  }
  const out: SplitPart[] = [
    {
      id: 'A',
      title: cleaned[0].title ? cleaned[0].title : 'Part A',
      instructions: cleaned[0].instructions,
      owns: keepA
    },
    {
      id: 'B',
      title: cleaned[1].title ? cleaned[1].title : 'Part B',
      instructions: cleaned[1].instructions,
      owns: keepB
    }
  ]
  if (ownsKey(out[0].owns) === ownsKey(out[1].owns)) {
    return { ok: false, parts: [], dropped, reason: 'Both parts claim the same files or areas.' }
  }
  return { ok: true, parts: out, dropped }
}

export interface SplitResult {
  split: TurnSplit
  /** True when the model proposal was checked and used. */
  usedProposal: boolean
}

export function splitTask(input: SplitInput): SplitResult {
  const allText = [input.title, input.instructions, input.message, ...(input.brief?.requirements ?? [])].join('\n')
  const creativeSource = [input.title, input.message, input.brief?.whatYouWant ?? '', ...(input.brief?.requirements ?? [])].join('\n')
  const files = mentionedFiles(allText, input.projectFiles)

  // One creative artifact is one deliverable. It must not be split across agents.
  if (isSingleCreativeBuild(creativeSource)) {
    return {
      usedProposal: false,
      split: {
        state: 'not_split',
        reason: 'This is one creative deliverable, so one agent builds it alone.',
        source: 'requirements',
        parts: []
      }
    }
  }

  // One file is one clear unit. Do not split it, even when a proposal asks to.
  if (files.length === 1) {
    return {
      usedProposal: false,
      split: {
        state: 'not_split',
        reason: `This task touches one file (${files[0]}), so one agent does it alone.`,
        source: 'files',
        parts: []
      }
    }
  }

  if (input.proposal) {
    const checked = validateSplitProposal(input.proposal)
    if (checked.ok) {
      return {
        usedProposal: true,
        split: {
          state: 'ready',
          reason: 'The model proposed a split; Nucleus checked it and dropped any shared files.',
          source: 'model',
          parts: checked.parts,
          dropped: checked.dropped.length > 0 ? checked.dropped : undefined
        }
      }
    }
  }

  const items = requirementsOf(input)
  const fileSource = files.length >= 2 && items.length < 2

  if (items.length < 2 && !fileSource) {
    return {
      usedProposal: false,
      split: {
        state: 'not_split',
        reason: 'This looks like one clear change, so one agent does it alone.',
        source: 'requirements',
        parts: []
      }
    }
  }

  // Two requirements alone are not enough. The parts must name separate files
  // or areas with a real boundary, or both agents will guess at shared details.
  if (!fileSource && files.length < 2) {
    return {
      usedProposal: false,
      split: {
        state: 'not_split',
        reason: 'The task does not name separate files or clear separate parts, so one agent does it alone.',
        source: 'requirements',
        parts: []
      }
    }
  }

  if (fileSource) {
    const half = Math.ceil(files.length / 2)
    const filesA = files.slice(0, half)
    const filesB = files.slice(half)
    const dropped = unique(files.filter((_, index) => index >= half && filesA.includes(files[index])))
    const partA = makePart('A', filesA, filesA, input.title)
    const partB = makePart('B', filesB, filesB, input.title)
    return {
      usedProposal: false,
      split: {
        state: 'ready',
        reason: 'Nucleus split the task by the files it names.',
        source: 'files',
        parts: [partA, partB],
        dropped: dropped.length > 0 ? dropped : undefined
      }
    }
  }

  const half = Math.ceil(items.length / 2)
  const itemsA = items.slice(0, half)
  const itemsB = items.slice(half)
  const textA = itemsA.join('\n')
  const textB = itemsB.join('\n')
  const ownsA: string[] = []
  const ownsB: string[] = []
  const dropped: string[] = []
  for (const file of files) {
    const inA = textA.toLowerCase().includes(file.toLowerCase())
    const inB = textB.toLowerCase().includes(file.toLowerCase())
    if (inA && inB) dropped.push(file)
    else if (inB && !inA) ownsB.push(file)
    else ownsA.push(file)
  }
  // A shared file is dropped from both parts. A part with no files owns its area instead.
  const partA = makePart('A', itemsA, ownsA, input.title)
  const partB = makePart('B', itemsB, ownsB, input.title)
  if (ownsKey(partA.owns) === ownsKey(partB.owns)) {
    return {
      usedProposal: false,
      split: {
        state: 'not_split',
        reason: 'The two halves claim the same files or areas, so one agent does it alone.',
        source: 'requirements',
        parts: []
      }
    }
  }
  return {
    usedProposal: false,
    split: {
      state: 'ready',
      reason: 'Nucleus split the brief requirements into two halves.',
      source: 'requirements',
      parts: [partA, partB],
      dropped: dropped.length > 0 ? dropped : undefined
    }
  }
}
