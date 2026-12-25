import {
  AGENT_IDS,
  AGENT_META,
  type AgentId,
  type AgentMessage,
  type BoardItem,
  type BoardStatus,
  type Finding,
  type ProjectNote,
  type TaskRole
} from '@shared/types'
import { cleanNoteLine } from './notes'

const BLOCK_RE = /<<<\s*NUCLEUS\b([\s\S]*?)\bNUCLEUS\s*>>>/i

export interface ParsedBoardNote {
  /** Existing item id, or undefined for a new item. */
  id?: string
  title?: string
  status?: BoardStatus
  note: string
}

export interface ParsedCoordination {
  cleanOutput: string
  summary?: string
  files: string[]
  questions: string[]
  messages: Array<{ to: string; text: string }>
  boardNotes: ParsedBoardNote[]
  notes: string[]
  faults: string[]
  fixRequest?: string
}

function normalizeStatus(raw: string | undefined): BoardStatus | undefined {
  const value = (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (value === 'open' || value === 'todo' || value === 'new') return 'open'
  if (value === 'working' || value === 'in_progress' || value === 'doing') return 'working'
  if (value === 'blocked' || value === 'waiting') return 'blocked'
  if (value === 'done' || value === 'complete' || value === 'completed' || value === 'closed') return 'done'
  return undefined
}

function normalizeRecipient(raw: string): string {
  const value = raw.trim().replace(/^@/, '').toLowerCase()
  const named = AGENT_IDS.find((id) => id === value || AGENT_META[id].name.toLowerCase() === value)
  if (named) return named
  if (value === 'everyone' || value === 'team' || value === 'all') return 'all'
  if (/^[a-z][a-z0-9_-]{0,20}$/.test(value)) return value
  return ''
}

function cleanFileList(raw: string): string[] {
  return raw
    .split(/[,;]/)
    .map((item) => item.trim().replace(/^["'`]|["'`]$/g, ''))
    .filter((item) => item && item.length <= 240 && !/^(none|n\/a)$/i.test(item))
    .filter((item) => !/^[a-z]+:\/\//i.test(item))
    .slice(0, 30)
}

/**
 * Read the optional `<<<NUCLEUS ... NUCLEUS>>>` block that agents append to their
 * report. Everything inside is removed from the displayed answer. Agents that do
 * not write the block still work; Nucleus then records their report as the finding.
 */
export function parseCoordination(text: string): ParsedCoordination {
  const match = BLOCK_RE.exec(text)
  const rawBody = match ? match[1] : ''
  const cleanOutput = (match ? text.replace(BLOCK_RE, '') : text).trim()
  const parsed: ParsedCoordination = {
    cleanOutput,
    files: [],
    questions: [],
    messages: [],
    boardNotes: [],
    notes: [],
    faults: []
  }
  if (!rawBody) return parsed

  for (const rawLine of rawBody.split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*[-*]\s*/, '').replace(/^`|`$/g, '').trim()
    if (!line) continue
    const upper = line.toUpperCase()

    if (upper.startsWith('SUMMARY:')) {
      parsed.summary = line.slice('SUMMARY:'.length).trim().slice(0, 1200) || parsed.summary
      continue
    }
    if (upper.startsWith('FILES:')) {
      for (const file of cleanFileList(line.slice('FILES:'.length))) {
        if (!parsed.files.includes(file)) parsed.files.push(file)
      }
      continue
    }
    if (upper.startsWith('QUESTION:') || upper.startsWith('OPEN QUESTION:')) {
      const colon = line.indexOf(':')
      const question = line.slice(colon + 1).trim().slice(0, 500)
      if (question) parsed.questions.push(question)
      continue
    }
    if (upper.startsWith('NOTE:') || upper.startsWith('SHARED NOTE:')) {
      const colon = line.indexOf(':')
      const note = cleanNoteLine(line.slice(colon + 1))
      if (note && !parsed.notes.includes(note)) parsed.notes.push(note)
      continue
    }
    if (upper.startsWith('FAULT:') || upper.startsWith('PINNED NOTE:')) {
      const colon = line.indexOf(':')
      const fault = cleanNoteLine(line.slice(colon + 1))
      if (fault && !parsed.faults.includes(fault)) parsed.faults.push(fault)
      continue
    }
    if (upper.startsWith('FIX:') || upper.startsWith('FIX REQUEST:')) {
      const colon = line.indexOf(':')
      const fix = line.slice(colon + 1).trim().slice(0, 3000)
      if (fix) parsed.fixRequest = parsed.fixRequest ? `${parsed.fixRequest}\n${fix}` : fix
      continue
    }
    const message = /^MESSAGE\s+(?:TO\s+)?([^:]{1,24}):\s*(.+)$/i.exec(line)
    if (message) {
      const to = normalizeRecipient(message[1])
      const body = message[2].trim().slice(0, 600)
      if (to && body) parsed.messages.push({ to, text: body })
      continue
    }
    if (upper.startsWith('BOARD NEW:')) {
      const rest = line.slice('BOARD NEW:'.length).trim()
      const parts = rest.split('|').map((part) => part.trim())
      const title = (parts[0] ?? '').slice(0, 160)
      const status = normalizeStatus(parts[1]) ?? 'open'
      const note = (parts.slice(2).join(' | ') || parts[1] || '').slice(0, 600)
      if (title) parsed.boardNotes.push({ title, status, note })
      continue
    }
    const boardUpdate = /^BOARD(?:\s+NOTE)?\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/i.exec(line)
    if (boardUpdate) {
      const id = boardUpdate[1].trim()
      const parts = boardUpdate[2].split('|').map((part) => part.trim())
      const status = normalizeStatus(parts[0])
      const note = (status ? parts.slice(1).join(' | ').trim() || parts[0] : parts.join(' | ')).slice(0, 600)
      parsed.boardNotes.push({ id: id.toUpperCase(), status, note })
      continue
    }
    if (upper.startsWith('BOARD:')) {
      const parts = line.slice('BOARD:'.length).split('|').map((part) => part.trim())
      const id = (parts[0] ?? '').trim().toUpperCase()
      if (!id) continue
      const status = normalizeStatus(parts[1])
      const note = (status ? parts.slice(2).join(' | ').trim() || parts[1] : parts.slice(1).join(' | ')).slice(0, 600)
      parsed.boardNotes.push({ id, status, note })
    }
  }
  return parsed
}

/** Build the first board from the router's tasks: one item per assigned task. */
export function initialBoard(
  tasks: Array<{ id?: string; agent: AgentId; role?: TaskRole; title?: string; instructions?: string }>
): BoardItem[] {
  const board: BoardItem[] = []
  let index = 0
  for (const task of tasks) {
    if (!task.role) continue
    index += 1
    board.push({
      id: task.id ?? `T${index}`,
      title: task.title ?? 'Task',
      owner: task.agent,
      status: 'open',
      note: task.instructions ? task.instructions.slice(0, 180) : `${task.role} task`
    })
  }
  return board
}

/** Apply an agent's board notes to the shared board without mutating the input. */
export function applyBoardNotes(
  board: BoardItem[],
  notes: ParsedBoardNote[],
  agent: AgentId
): BoardItem[] {
  const next = board.map((item) => ({ ...item }))
  for (const note of notes) {
    if (note.id) {
      const existing = next.find((item) => item.id === note.id)
      if (existing) {
        if (note.status) existing.status = note.status
        if (note.note) existing.note = note.note
        continue
      }
    }
    if (note.title) {
      let id = 'N1'
      let n = 1
      while (next.some((item) => item.id === id)) {
        n += 1
        id = `N${n}`
      }
      next.push({
        id,
        title: note.title.slice(0, 160),
        owner: agent,
        status: note.status ?? 'open',
        note: note.note.slice(0, 600)
      })
    }
  }
  return next
}

/** Mark the task item owned by this run done after its agent succeeds. */
export function markBoardTask(board: BoardItem[], owner: AgentId, status: BoardStatus, note?: string): BoardItem[] {
  return board.map((item) =>
    item.owner === owner && item.id.startsWith('T') && item.status !== 'done' && (status === 'done' || item.status === 'open' || item.status === 'working' || item.status === 'blocked')
      ? { ...item, status, note: note ? note.slice(0, 600) : item.note }
      : item
  )
}

export function makeMessage(from: string, to: string, text: string): AgentMessage {
  return {
    id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    from,
    to,
    text: text.slice(0, 600),
    createdAt: new Date().toISOString()
  }
}

export function findingFromReport(
  agent: AgentId,
  role: TaskRole,
  title: string,
  cleanOutput: string,
  parsed: ParsedCoordination,
  extraFiles: string[] = []
): Finding {
  const fallback = cleanOutput
    .replace(/[#*`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 700)
  const files = [...parsed.files]
  for (const file of extraFiles) if (file && !files.includes(file)) files.push(file)
  return {
    id: `find-${agent}-${Date.now().toString(36)}`,
    agent,
    role,
    title,
    summary: (parsed.summary || fallback || 'The agent did not leave a written report.').slice(0, 900),
    files: files.slice(0, 30),
    questions: parsed.questions.slice(0, 8)
  }
}

function agentName(id: string): string {
  const found = AGENT_IDS.find((agent) => agent === id)
  if (found) return AGENT_META[found].name
  if (id === 'all') return 'All agents'
  if (id === 'checker') return 'Local checker'
  return id
}

export interface DigestInput {
  tasks: Array<{ agent: AgentId; role?: TaskRole; title?: string; state: string }>
  board: BoardItem[]
  findings: Finding[]
  messages: AgentMessage[]
  changedFiles: string[]
  forAgent: AgentId
  /** Project id used to keep notes from other projects out of the digest. */
  projectId?: string
  /** Shared notes for this project. Newest active notes are placed at the start of the digest. */
  notes?: ProjectNote[]
}

/** A short shared digest placed in every worker prompt. */
export function buildDigest(input: DigestInput): string {
  const lines: string[] = []
  lines.push('Task board:')
  if (input.board.length === 0) lines.push('- (empty)')
  for (const item of input.board) {
    lines.push(`- ${item.id} [${item.status}] ${item.title} (owner: ${agentName(item.owner)})${item.note ? ` — ${item.note}` : ''}`)
  }
  lines.push('')
  lines.push('Shared notes board (newest first):')
  const activeNotes = [...(input.notes ?? [])]
    .filter((note) => !note.archived && (!input.projectId || note.projectId === input.projectId))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  const boardNotes = activeNotes.slice(0, 16)
  for (const note of activeNotes) {
    if (!note.pinned || boardNotes.includes(note)) continue
    if (boardNotes.length >= 16) boardNotes.pop()
    boardNotes.push(note)
  }
  if (boardNotes.length === 0) lines.push('- (empty)')
  for (const note of boardNotes) {
    const when = note.createdAt.replace('T', ' ').slice(0, 16)
    lines.push(`- ${agentName(note.agent)}${note.pinned ? ' [pinned fault]' : ''} (${when} UTC): ${note.text}`)
  }
  lines.push('Read the newest notes before you start. Do not repeat a note that is already on the board.')
  lines.push('')
  lines.push('What other agents found and changed:')
  const others = input.findings.filter((finding) => finding.agent !== input.forAgent)
  const mine = input.findings.filter((finding) => finding.agent === input.forAgent)
  const format = (finding: Finding): string => {
    const files = finding.files.length > 0 ? ` Files: ${finding.files.join(', ')}.` : ''
    const questions = finding.questions.length > 0 ? ` Open questions: ${finding.questions.join(' | ')}` : ''
    return `- ${agentName(finding.agent)} (${finding.role ?? 'task'}) ${finding.title}: ${finding.summary}${files}${questions}`
  }
  if (others.length === 0) lines.push('- No other agent has reported yet.')
  for (const finding of others) lines.push(format(finding))
  if (mine.length > 0) {
    lines.push('Your earlier reports in this run:')
    for (const finding of mine) lines.push(format(finding))
  }
  if (input.changedFiles.length > 0) {
    lines.push('')
    lines.push(`Files changed in the project so far (from Git): ${input.changedFiles.join(', ')}`)
  }
  const addressed = input.messages.filter((message) => message.to === input.forAgent || message.to === 'all')
  if (input.messages.length > 0) {
    lines.push('')
    lines.push('Messages between agents:')
    for (const message of input.messages) {
      lines.push(`- ${agentName(message.from)} → ${agentName(message.to)}: ${message.text}`)
    }
    lines.push(
      addressed.length > 0
        ? 'Messages for you are listed above. Act on them.'
        : 'None of these messages is addressed to you; use them as shared context.'
    )
  }
  const text = lines.join('\n')
  return text.length > 6000 ? `${text.slice(0, 6000)}…` : text
}

/** The block each agent is asked to append so it can write to the shared board and message other agents. */
export function coordinationProtocol(agent: AgentId, role: TaskRole, accessMode: 'read-only' | 'edit'): string {
  return [
    'Team protocol (required): after your normal report, add one block in exactly this shape:',
    '<<<NUCLEUS',
    'SUMMARY: one or two sentences about what you found, changed or reviewed.',
    'FILES: relative/path.ts, other.ts',
    'QUESTION: an open question, if any (optional, repeatable)',
    'MESSAGE codex: a short note for a named agent, or MESSAGE all: for everyone (optional)',
    'NOTE: one new short line for the shared notes board (optional, repeatable). Do not repeat a note that is already on the board.',
    'BOARD: <item id> | <open|working|blocked|done> | short note to update a board item (optional)',
    'BOARD NEW: <new board title> | <open|working|blocked|done> | short note (optional)',
    ...(role === 'review' && accessMode === 'edit'
      ? [
          'FIX: concrete fix instructions for the worker, only when a fix round is needed (optional)',
          'FAULT: short pinned fault note for the shared notes board, only when you find a fault (optional)'
        ]
      : []),
    'NUCLEUS>>>',
    'Use relative file paths. Do not put secrets in the block. Nucleus removes the block from your displayed report and uses it to update the shared thread.',
    'You are the local checker only when the prompt says so. Otherwise you are ' + AGENT_META[agent].name + '.'
  ].join('\n')
}

