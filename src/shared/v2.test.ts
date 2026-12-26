import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, DEFAULT_TURN_OPTIONS, type AgentId, type Turn } from './types'
import { rebalancePlan, fallbackOrder, skipReasonFor } from './routing'
import { budgetStatus, normalizeBudgetLimits } from './budget'
import { applyTurnOptions, normalizeTurnOptions } from './runOptions'

function ready(...agents: AgentId[]): AgentId[] {
  return agents
}

describe('routing policy', () => {
  it('spreads a plan across ready agents by task difficulty', () => {
    // The model sent every task to Codex. The policy hands them out by fit.
    const routed = rebalancePlan(
      [
        { agent: 'codex', role: 'research', title: 'Map the files', instructions: 'Read the folder.', difficulty: 'light' },
        { agent: 'codex', role: 'work', title: 'Add the button', instructions: 'Add it.', difficulty: 'deep' },
        { agent: 'codex', role: 'review', title: 'Review the button', instructions: 'Check it.', difficulty: 'deep' }
      ],
      { readyAgents: ready('codex', 'opencode', 'antigravity', 'freebuff') }
    )
    const byRole = Object.fromEntries(routed.map((task) => [task.role, task]))
    expect(byRole.work.agent).toBe('codex')
    expect(byRole.review.agent).toBe('freebuff')
    expect(byRole.research.agent).toBe('opencode')
    expect(byRole.work.why).toContain('Deep code work')
    expect(byRole.research.why).toContain('Light research')
    expect(byRole.review.why).toContain('did not write the work')
    expect(new Set(routed.map((task) => task.agent)).size).toBe(3)
  })

  it('sends light work to OpenCode or Antigravity and deep work to Freebuff when Codex is busy', () => {
    const routed = rebalancePlan(
      [
        { agent: 'codex', role: 'work', title: 'Deep fix', instructions: 'Fix the race.', difficulty: 'deep' },
        { agent: 'codex', role: 'work', title: 'Deep refactor', instructions: 'Refactor.', difficulty: 'deep' },
        { agent: 'codex', role: 'work', title: 'Rename', instructions: 'Rename a field.', difficulty: 'light' }
      ],
      { readyAgents: ready('codex', 'opencode', 'antigravity', 'freebuff') }
    )
    expect(routed.map((task) => task.agent)).toEqual(['codex', 'freebuff', 'opencode'])
    expect(routed[1].why).toContain('Freebuff')
    expect(routed[2].why).toContain('OpenCode')
  })

  it('uses only ready agents and gives the review your preferred reviewer when it is free', () => {
    const routed = rebalancePlan(
      [
        { agent: 'codex', role: 'work', title: 'Edit', instructions: 'Change it.', difficulty: 'deep' },
        { agent: 'codex', role: 'review', title: 'Review', instructions: 'Check it.', difficulty: 'deep' }
      ],
      {
        readyAgents: ready('codex', 'opencode', 'antigravity'),
        preferredReviewer: 'antigravity'
      }
    )
    expect(routed.find((task) => task.role === 'work')?.agent).toBe('codex')
    expect(routed.find((task) => task.role === 'review')?.agent).toBe('antigravity')
    expect(routed.find((task) => task.role === 'review')?.why).toContain('preferred reviewer')
  })

  it('keeps deep research on a strong agent and writes a plain skip reason', () => {
    const routed = rebalancePlan(
      [{ agent: 'codex', role: 'research', title: 'Find the bug', instructions: 'Deep look.', difficulty: 'deep' }],
      { readyAgents: ready('codex', 'opencode') }
    )
    expect(routed).toHaveLength(1)
    expect(routed[0].agent).toBe('codex')
    expect(skipReasonFor('opencode', routed, 1)).toContain('not the best fit')
    expect(fallbackOrder('work', 'deep')[0]).toBe('codex')
    expect(fallbackOrder('work', 'light')[0]).toBe('opencode')
  })
})

describe('task budget', () => {
  const baseTurn = (createdAt: string, extras: Partial<Turn> = {}): Turn => ({
    id: 't1',
    chatId: 'c1',
    userMessage: 'x',
    createdAt,
    accessMode: 'edit',
    phase: 'running',
    status: 'running',
    checks: [],
    tasks: [],
    ...extras
  })

  it('normalizes limits and turns zero or bad values off', () => {
    expect(normalizeBudgetLimits({ budgetMinutes: 15, budgetPoolHours: 0.5 })).toEqual({ minutes: 15, poolHours: 0.5 })
    expect(normalizeBudgetLimits({ budgetMinutes: -3, budgetPoolHours: Number.NaN })).toEqual({ minutes: 0, poolHours: 0 })
    expect(normalizeBudgetLimits({ budgetMinutes: 99999, budgetPoolHours: 99 })).toEqual({ minutes: 1440, poolHours: 48 })
  })

  it('stops after X minutes using the turn start time', () => {
    const turn = baseTurn('2026-01-01T00:00:00.000Z', { options: { ...DEFAULT_TURN_OPTIONS, budgetMinutes: 10, budgetPoolHours: 0 } })
    const before = budgetStatus(turn, new Date('2026-01-01T00:09:00.000Z').getTime())
    expect(before.limited).toBe(false)
    expect(before.elapsedMinutes).toBe(9)
    const after = budgetStatus(turn, new Date('2026-01-01T00:10:01.000Z').getTime())
    expect(after.limited).toBe(true)
    expect(after.reason).toContain('stopped after 10 minutes')
  })

  it('stops after X measured pool hours and never invents a number', () => {
    const turn = baseTurn('2026-01-01T00:00:00.000Z', {
      options: { ...DEFAULT_TURN_OPTIONS, budgetMinutes: 0, budgetPoolHours: 0.5 },
      tasks: [
        { agent: 'codex', state: 'done', output: '', durationMs: 20 * 60_000 },
        { agent: 'opencode', state: 'done', output: '', durationMs: 5 * 60_000 }
      ]
    })
    const before = budgetStatus(turn, new Date('2026-01-01T00:40:00.000Z').getTime())
    expect(before.poolHoursUsed).toBeCloseTo(25 / 60, 5)
    expect(before.limited).toBe(false)
    turn.tasks[1].durationMs = 15 * 60_000
    const over = budgetStatus(turn, new Date('2026-01-01T00:40:00.000Z').getTime())
    expect(over.limited).toBe(true)
    expect(over.reason).toContain('measured pool time passed 0.5 hours')
  })

  it('is off when both limits are zero', () => {
    const status = budgetStatus(baseTurn('2026-01-01T00:00:00.000Z'), new Date('2026-01-02T00:00:00.000Z').getTime())
    expect(status.active).toBe(false)
    expect(status.limited).toBe(false)
  })
})

describe('chat effort and per-provider options', () => {
  it('normalizes bad option shapes', () => {
    expect(normalizeTurnOptions(null)).toEqual({ effort: '', providers: {}, budgetMinutes: 0, budgetPoolHours: 0 })
    expect(
      normalizeTurnOptions({ effort: ' high ', providers: { codex: { model: ' gpt-5 ', effort: 'max' }, junk: {} }, budgetMinutes: 5 })
    ).toEqual({ effort: 'high', providers: { codex: { model: 'gpt-5', effort: 'max' } }, budgetMinutes: 5, budgetPoolHours: 0 })
  })

  it('applies overall effort and lets a provider choice win', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      router: { ...DEFAULT_SETTINGS.router, kind: 'codex' as const, effort: '' },
      models: { opencode: 'saved/model' },
      efforts: { codex: '' },
      reviewer: { agent: 'codex' as const, model: '', effort: '' }
    }
    const next = applyTurnOptions(settings, {
      effort: 'high',
      providers: { codex: { model: 'gpt-5.3-codex', effort: 'xhigh' }, antigravity: { model: 'gemini-3-pro' } }
    })
    expect(next.router.effort).toBe('xhigh')
    expect(next.router.codexModel).toBe('gpt-5.3-codex')
    expect(next.efforts.codex).toBe('xhigh')
    expect(next.models.codex).toBe('gpt-5.3-codex')
    expect(next.efforts.opencode).toBe('high')
    expect(next.models.opencode).toBe('saved/model')
    expect(next.models.antigravity).toBe('gemini-3-pro')
    expect(next.efforts.antigravity).toBe('high')
    expect(settings.router.effort).toBe('')
  })
})
