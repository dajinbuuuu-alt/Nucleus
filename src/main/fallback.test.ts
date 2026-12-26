import { describe, expect, it } from 'vitest'
import type { AgentCheck, AgentId, TurnTask } from '@shared/types'
import { pickFallback } from './fallback'

function check(agent: AgentId, available = true): AgentCheck {
  return {
    agent,
    installed: available,
    signedIn: available,
    authNote: '',
    usage: { readable: false, summary: 'not measured', windows: [], source: 'test' },
    available,
    executable: available ? `C:\\bin\\${agent}.cmd` : undefined
  }
}

const routed = [
  {
    agent: 'codex' as const,
    role: 'work' as const,
    title: 'Edit',
    instructions: 'Do it.',
    difficulty: 'deep' as const,
    why: ''
  }
]

const row = (agent: AgentId, extra: Partial<TurnTask> = {}): TurnTask => ({
  agent,
  state: 'not_needed',
  stateReason: 'The router did not assign work to this agent.',
  output: '',
  ...extra
})

describe('automatic fallback', () => {
  it('picks the next ready free agent for a failed deep task', () => {
    const tasks = [
      row('codex', { role: 'work', state: 'working', title: 'Edit', difficulty: 'deep' }),
      row('opencode'),
      row('antigravity'),
      row('freebuff')
    ]
    const choice = pickFallback(
      { agent: 'codex', role: 'work', difficulty: 'deep' },
      tasks,
      [check('codex'), check('opencode'), check('antigravity'), check('freebuff')],
      routed
    )
    expect(choice?.task.agent).toBe('freebuff')
  })

  it('skips agents that are not ready, already busy or already gave the fallback once', () => {
    const tasks = [
      row('codex', { role: 'work', state: 'failed' }),
      row('opencode', { role: 'research', state: 'waiting' }),
      row('antigravity', { switchedFrom: 'codex', state: 'skipped' }),
      row('freebuff')
    ]
    const choice = pickFallback(
      { agent: 'codex', role: 'work', difficulty: 'deep' },
      tasks,
      [check('codex'), check('opencode'), check('antigravity', false), check('freebuff')],
      routed
    )
    expect(choice?.task.agent).toBe('freebuff')
    const none = pickFallback(
      { agent: 'codex', role: 'work', difficulty: 'deep' },
      tasks,
      [check('codex'), check('opencode'), check('antigravity', false), check('freebuff', false)],
      routed
    )
    expect(none).toBeNull()
  })

  it('sends a failed light task to the next fast agent', () => {
    const tasks = [row('codex'), row('opencode', { role: 'work', state: 'failed' }), row('antigravity'), row('freebuff')]
    const light = pickFallback(
      { agent: 'opencode', role: 'work', difficulty: 'light' },
      tasks,
      [check('codex'), check('opencode'), check('antigravity'), check('freebuff')],
      []
    )
    expect(light?.task.agent).toBe('antigravity')
  })
})
