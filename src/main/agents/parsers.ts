import type { AccessMode, TaskRole } from '@shared/types'

export type FailureKind = 'rate_limit' | 'auth' | 'failed'

const RATE_LIMIT_PATTERNS: RegExp[] = [
  /usage limit/i,
  /rate[- ]?limit/i,
  /too many requests/i,
  /\b429\b/,
  /quota (?:exceeded|exhausted|reached)/i,
  /out of usage/i,
  /no hours left/i,
  /reached (?:your|the) (?:usage )?limit/i,
  /credits? (?:are )?(?:exhausted|used up)/i,
  /(?:session|daily|weekly|5-hour) limit\b/i,
  /insufficient_quota/i,
  /upgrade (?:your )?plan/i
]

const AUTH_PATTERNS: RegExp[] = [
  /not logged in/i,
  /not signed in/i,
  /please (?:log|sign) in/i,
  /login required/i,
  /authentication required/i,
  /run [^\n]{0,40}login/i,
  /unauthori[sz]ed/i,
  /invalid api key/i,
  /no credentials/i,
  /not authenticated/i,
  /sign in to continue/i,
  /\b401\b/
]

export function classifyFailure(text: string): FailureKind {
  if (RATE_LIMIT_PATTERNS.some((pattern) => pattern.test(text))) return 'rate_limit'
  if (AUTH_PATTERNS.some((pattern) => pattern.test(text))) return 'auth'
  return 'failed'
}

export function shortError(text: string, max = 260): string {
  const clean = text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return 'No error message was printed.'
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

/**
 * Codex config that turns off approval prompts. `codex exec` runs without a
 * human at the terminal, so an approval prompt always fails. The value is TOML,
 * so the string must keep its quotes. Passed as one argv item, no shell sees it.
 */
export const CODEX_APPROVAL_ARGS = ['-c', 'approval_policy="never"'] as const

/** Let an editing Codex run install packages and use the network inside its workspace sandbox. */
export const CODEX_NETWORK_ARGS = ['-c', 'sandbox_workspace_write.network_access=true'] as const

export const INVALID_SCHEMA_MESSAGE =
  'The agent refused the request format because its JSON schema was not valid. This is a bug in Nucleus, not in your setup. Open the log for details.'

function embeddedJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/**
 * Turn a raw API or CLI error into a short plain message. It unwraps JSON error
 * bodies and gives a clear sentence when a provider rejects our JSON schema.
 */
export function plainAgentError(text: string): string {
  const raw = text.trim()
  if (!raw) return raw
  let message = raw
  const record = embeddedJson(raw)
  if (record) {
    const nested = record.error
    const error = nested && typeof nested === 'object' && !Array.isArray(nested) ? (nested as Record<string, unknown>) : null
    const inner =
      typeof error?.message === 'string'
        ? error.message
        : typeof nested === 'string'
          ? nested
          : typeof record.message === 'string'
            ? record.message
            : null
    if (inner) message = inner
  }
  if (/invalid schema for response_format|invalid_json_schema/i.test(message)) return INVALID_SCHEMA_MESSAGE
  return message
}

// ---------------------------------------------------------------------------
// Argument builders. Prompts go through stdin except for Freebuff, which has
// no headless mode and is driven through a terminal.

export function buildCodexArgs(input: {
  cwd: string
  role: TaskRole
  accessMode: AccessMode
  model?: string
  effort?: string
}): string[] {
  const canEdit = input.role === 'work' && input.accessMode === 'edit'
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '-C',
    input.cwd,
    '-s',
    canEdit ? 'workspace-write' : 'read-only',
    ...CODEX_APPROVAL_ARGS,
    ...(canEdit ? CODEX_NETWORK_ARGS : []),
    ...(input.model ? ['-m', input.model] : []),
    ...(input.effort ? ['-c', `model_reasoning_effort=${input.effort}`] : []),
    '-'
  ]
}

export function buildOpenCodeArgs(input: {
  role: TaskRole
  accessMode: AccessMode
  model?: string
}): string[] {
  const canEdit = input.role === 'work' && input.accessMode === 'edit'
  return [
    'run',
    '--format',
    'json',
    ...(input.model ? ['--model', input.model] : []),
    ...(canEdit ? ['--auto'] : [])
  ]
}

export function buildAgyArgs(input: {
  role: TaskRole
  accessMode: AccessMode
  model?: string
  effort?: string
  /** Per-run settings file with narrow permissions.allow rules for edit runs. */
  settingsFile?: string
}): string[] {
  const canEdit = input.role === 'work' && input.accessMode === 'edit'
  return [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--mode',
    canEdit ? 'auto' : 'plan',
    ...(canEdit && input.settingsFile ? ['--settings', input.settingsFile] : []),
    ...(input.model ? ['--model', input.model] : []),
    ...(input.effort ? ['--effort', input.effort] : [])
  ]
}

// ---------------------------------------------------------------------------
// Codex stream: newline-delimited JSON events, item.completed with an agent_message.

export class CodexStream {
  private readonly messages = new Map<string, { order: number; text: string }>()
  private sequence = 0
  private failure: string | null = null

  push(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let event: Record<string, unknown>
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      return
    }
    const type = typeof event.type === 'string' ? event.type : ''
    const item = (event.item ?? null) as Record<string, unknown> | null
    if ((type === 'item.completed' || type === 'item.updated') && item) {
      const itemType = typeof item.type === 'string' ? item.type : ''
      if (itemType === 'agent_message' || itemType === 'assistant_message') {
        const key = item.id !== undefined ? String(item.id) : 'agent-message'
        const text = typeof item.text === 'string' ? item.text : typeof item.content === 'string' ? item.content : ''
        const existing = this.messages.get(key)
        if (existing) existing.text = text
        else {
          this.messages.set(key, { order: this.sequence++, text })
        }
      }
    }
    if (type === 'turn.failed') {
      const error = (event.error ?? null) as Record<string, unknown> | null
      this.failure = this.failure ?? (typeof error?.message === 'string' ? error.message : 'Codex turn failed.')
    }
    if (type === 'error') {
      const error = (event.error ?? null) as Record<string, unknown> | Record<string, unknown> | null
      const message =
        typeof event.message === 'string'
          ? event.message
          : typeof (error as Record<string, unknown> | null)?.message === 'string'
            ? String((error as Record<string, unknown>).message)
            : 'Codex reported an error.'
      // Some versions emit a non-fatal error event and then finish the turn.
      if (type === 'error' && event.fatal !== false) this.failure = this.failure ?? message
    }
  }

  text(): string {
    return [...this.messages.values()]
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.text)
      .filter((text) => text.trim().length > 0)
      .join('\n\n')
  }

  error(): string | null {
    return this.failure
  }
}

// ---------------------------------------------------------------------------
// OpenCode stream: {type:'text', part:{id, text}} plus an error event.

export class OpenCodeStream {
  private readonly parts = new Map<string, { order: number; text: string }>()
  private sequence = 0
  private failure: string | null = null
  readonly rawLines: string[] = []

  push(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let event: Record<string, unknown>
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      this.rawLines.push(trimmed)
      return
    }
    const type = typeof event.type === 'string' ? event.type : ''
    if (type === 'text') {
      const part = (event.part ?? {}) as Record<string, unknown>
      const key = part.id !== undefined ? String(part.id) : typeof part.messageID === 'string' ? part.messageID : 'text'
      const existing = this.parts.get(key)
      let text: string | null = null
      if (typeof part.text === 'string') text = part.text
      else if (typeof event.delta === 'string') text = (existing?.text ?? '') + event.delta
      else if (typeof part.content === 'string') text = part.content
      if (text !== null) {
        if (existing) existing.text = text
        else this.parts.set(key, { order: this.sequence++, text })
      }
    }
    if (type === 'error') {
      this.failure = this.failure ?? this.extractError(event)
    }
  }

  private extractError(event: Record<string, unknown>): string {
    const error = (event.error ?? null) as Record<string, unknown> | null
    const data = (error?.data ?? null) as Record<string, unknown> | null
    if (typeof data?.message === 'string') return data.message
    if (typeof error?.message === 'string') return error.message
    if (typeof error?.name === 'string') return error.name
    if (typeof event.message === 'string') return event.message
    return 'OpenCode reported an error.'
  }

  text(): string {
    return [...this.parts.values()]
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.text)
      .filter((text) => text.trim().length > 0)
      .join('\n\n')
  }

  rawText(): string {
    return this.rawLines.join('\n').trim()
  }

  error(): string | null {
    return this.failure
  }
}

// ---------------------------------------------------------------------------
// Antigravity stream-json: init, step_update text deltas, final result.

export class AgyStream {
  private deltas = ''
  private resultText = ''
  private resultStatus: string | null = null
  private resultError: string | null = null
  private resultSeen = false
  private failure: string | null = null

  push(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let event: Record<string, unknown>
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      return
    }
    const kind = typeof event.event === 'string' ? event.event : typeof event.type === 'string' ? event.type : ''
    if (kind === 'step_update') {
      const update = (event.step_update ?? {}) as Record<string, unknown>
      const delta = update.text_delta ?? event.text_delta ?? event.delta
      if (typeof delta === 'string') this.deltas += delta
      return
    }
    if (kind === 'result') {
      const nested = (event.result ?? null) as Record<string, unknown> | null
      const source = nested && typeof nested === 'object' ? { ...nested, ...event } : event
      this.resultSeen = true
      if (typeof source.status === 'string') this.resultStatus = source.status
      if (typeof source.response === 'string') this.resultText = source.response
      const error = source.error
      if (typeof error === 'string') this.resultError = error
      else if (error && typeof error === 'object') {
        const message = (error as Record<string, unknown>).message
        this.resultError = typeof message === 'string' ? message : JSON.stringify(error)
      }
      return
    }
    if (kind === 'error') {
      const error = event.error
      this.failure =
        typeof error === 'string'
          ? error
          : error && typeof error === 'object' && typeof (error as Record<string, unknown>).message === 'string'
            ? String((error as Record<string, unknown>).message)
            : typeof event.message === 'string'
              ? event.message
              : 'Antigravity reported an error.'
    }
  }

  text(): string {
    if (this.resultSeen && this.resultText.trim()) return this.resultText
    return this.deltas
  }

  error(): string | null {
    if (this.failure) return this.failure
    if (this.resultSeen && this.resultStatus && this.resultStatus.toUpperCase() !== 'SUCCESS') {
      return this.resultError || `Antigravity finished with status ${this.resultStatus}.`
    }
    return null
  }

  sawResult(): boolean {
    return this.resultSeen
  }
}

// ---------------------------------------------------------------------------
// Freebuff transcript helpers. The TUI writes chat-messages.json; the final
// top-level text block of the last AI message is the answer.

export function flattenPrompt(prompt: string): string {
  return prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
}

function normalizeForCompare(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function messageText(message: Record<string, unknown>): string {
  const blocks = Array.isArray(message.blocks) ? (message.blocks as Array<Record<string, unknown>>) : []
  const texts = blocks
    .filter((block) => block && block.type === 'text' && typeof block.content === 'string')
    .map((block) => String(block.content))
    .filter((text) => text.trim().length > 0)
  if (texts.length > 0) return texts[texts.length - 1]
  return typeof message.content === 'string' ? message.content : ''
}

function userText(message: Record<string, unknown>): string {
  if (typeof message.content === 'string' && message.content.trim()) return message.content
  const blocks = Array.isArray(message.blocks) ? (message.blocks as Array<Record<string, unknown>>) : []
  return blocks
    .filter((block) => block && block.type === 'text' && typeof block.content === 'string')
    .map((block) => String(block.content))
    .join('\n')
}

function promptsMatch(transcript: string, expected: string): boolean {
  const a = normalizeForCompare(expected)
  const b = normalizeForCompare(transcript)
  if (!a || !b) return false
  if (a === b) return true
  const head = a.slice(0, Math.min(a.length, 80))
  return b.startsWith(head) || a.startsWith(b.slice(0, Math.min(b.length, 80)))
}

export interface FreebuffAnswer {
  found: boolean
  complete: boolean
  answer: string
}

export function extractFreebuffAnswer(messages: unknown, expectedPrompt: string): FreebuffAnswer {
  if (!Array.isArray(messages)) return { found: false, complete: false, answer: '' }
  let userIndex = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i] as Record<string, unknown> | null
    if (!message || message.variant !== 'user') continue
    if (promptsMatch(userText(message), expectedPrompt)) {
      userIndex = i
      break
    }
  }
  if (userIndex < 0) return { found: false, complete: false, answer: '' }

  let lastAi: Record<string, unknown> | null = null
  for (let i = messages.length - 1; i > userIndex; i -= 1) {
    const message = messages[i] as Record<string, unknown> | null
    if (!message) continue
    if (message.variant === 'ai' || message.variant === 'assistant') {
      lastAi = message
      break
    }
  }
  if (!lastAi) return { found: true, complete: false, answer: '' }
  const answer = messageText(lastAi)
  return {
    found: true,
    complete: answer.trim().length > 0 && lastAi.isComplete === true,
    answer
  }
}

export function freebuffTerminalNeedsSignIn(text: string): boolean {
  const lower = text.toLowerCase()
  return (
    /please log ?in|not logged in|login required|sign in to continue|run freebuff login/.test(lower) ||
    /freebuff login\b/.test(lower)
  )
}

export function freebuffTerminalIsLimited(text: string): boolean {
  const lower = text.toLowerCase()
  return /you'?ve reached|no hours left|daily limit|session limit|usage limit|rate[- ]?limit|out of usage|limit reached|quota exceeded/.test(
    lower
  )
}

export function freebuffAsksToConfirm(text: string): boolean {
  const lower = text.toLowerCase()
  return /confirm and send|enter to confirm|press enter to confirm/.test(lower)
}

export function freebuffAlreadyRunning(text: string): boolean {
  return /already running elsewhere|another instance holds/i.test(text)
}
