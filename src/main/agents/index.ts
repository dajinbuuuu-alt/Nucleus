import type { AgentId } from '@shared/types'
import { antigravityAdapter } from './antigravity'
import { codexAdapter } from './codex'
import { freebuffAdapter } from './freebuff'
import { opencodeAdapter } from './opencode'
import type { AgentAdapter } from './types'

export const ADAPTERS: Record<AgentId, AgentAdapter> = {
  codex: codexAdapter,
  opencode: opencodeAdapter,
  antigravity: antigravityAdapter,
  freebuff: freebuffAdapter
}
