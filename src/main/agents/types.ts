import type { AccessMode, AgentId, TaskRole } from '@shared/types'
import type { RunLog } from '../log'

export type AgentErrorKind = 'rate_limit' | 'auth' | 'timeout' | 'cancelled' | 'failed'

export class AgentRunError extends Error {
  readonly kind: AgentErrorKind

  constructor(kind: AgentErrorKind, message: string) {
    super(message)
    this.name = 'AgentRunError'
    this.kind = kind
  }
}

export interface RunContext {
  agent: AgentId
  executable: string
  cwd: string
  prompt: string
  role: TaskRole
  accessMode: AccessMode
  /** Worker or reviewer model. Empty means the CLI default. */
  model?: string
  /** Thinking level. Only passed for CLIs that support it. */
  effort?: string
  timeoutMs: number
  signal: AbortSignal
  log: RunLog
  userDataDir: string
  onOutput(text: string): void
}

export interface AgentOutput {
  text: string
}

export interface AgentAdapter {
  run(context: RunContext): Promise<AgentOutput>
}
