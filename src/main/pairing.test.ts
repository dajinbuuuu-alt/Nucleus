import { describe, expect, it } from 'vitest'
import type { AgentCheck, AgentId, TurnSplit } from '@shared/types'
import { pairOutcome, partnerFor, pickPair, runPairJobs } from './pairing'

function check(agent: AgentId, extra: Partial<AgentCheck> = {}): AgentCheck {
  return {
    agent,
    installed: true,
    signedIn: true,
    authNote: '',
    usage: { readable: false, summary: 'not measured', windows: [], source: 'test' },
    available: true,
    executable: `C:\\bin\\${agent}.cmd`,
    ...extra
  }
}

const split: TurnSplit = {
  state: 'ready',
  reason: 'Two halves.',
  source: 'requirements',
  parts: [
    { id: 'A', title: 'Part A: first half', instructions: 'Do A.', owns: ['src/a.ts'] },
    { id: 'B', title: 'Part B: second half', instructions: 'Do B.', owns: ['src/b.ts'] }
  ]
}

const allReady = (): AgentCheck[] => [
  check('codex'),
  check('opencode'),
  check('antigravity'),
  check('freebuff', { signedIn: null })
]

describe('pairing rule', () => {
  it('pairs Codex with Freebuff on the two parts', () => {
    const pick = pickPair('codex', allReady(), split)
    expect(pick.plan?.mainAgent).toBe('codex')
    expect(pick.plan?.partner).toBe('freebuff')
    expect(pick.plan?.partA.id).toBe('A')
    expect(pick.plan?.partB.id).toBe('B')
    expect(pick.fallbackReason).toBeUndefined()
  })

  it('pairs Antigravity with Freebuff on the two parts', () => {
    const pick = pickPair('antigravity', allReady(), split)
    expect(pick.plan?.mainAgent).toBe('antigravity')
    expect(pick.plan?.partner).toBe('freebuff')
    expect(pick.plan?.partA.owns).toEqual(['src/a.ts'])
    expect(pick.plan?.partB.owns).toEqual(['src/b.ts'])
  })

  it('pairs Freebuff with OpenCode only when OpenCode is ready', () => {
    expect(partnerFor('freebuff')).toBe('opencode')
    const readyPick = pickPair('freebuff', allReady(), split)
    expect(readyPick.plan?.partner).toBe('opencode')

    const checks = allReady().map((entry) =>
      entry.agent === 'opencode' ? check('opencode', { available: false, skipKind: 'not_signed_in', skipReason: 'OpenCode is not signed in.' }) : entry
    )
    const denied = pickPair('freebuff', checks, split)
    expect(denied.plan).toBeNull()
    expect(denied.fallbackReason).toContain('not signed in')
    expect(partnerFor('codex')).toBe('freebuff')
    expect(partnerFor('opencode')).toBeNull()
  })

  it('does not pair an invalid or missing split', () => {
    const notSplit: TurnSplit = { state: 'not_split', reason: 'One file.', source: 'files', parts: [] }
    expect(pickPair('codex', allReady(), notSplit).plan).toBeNull()
    expect(pickPair('codex', allReady(), undefined).plan).toBeNull()
  })

  it('falls back to the main agent alone when Freebuff is at its usage limit', () => {
    const checks = allReady().map((entry) =>
      entry.agent === 'freebuff'
        ? check('freebuff', {
            available: false,
            skipKind: 'out_of_usage',
            skipReason: 'Freebuff has reached its usage limit.',
            usage: { readable: true, limited: true, summary: 'limit', windows: [], source: 'test' }
          })
        : entry
    )
    const pick = pickPair('codex', checks, split)
    expect(pick.plan).toBeNull()
    expect(pick.fallbackReason).toContain('usage limit')
  })

  it('starts both agents before either one finishes', async () => {
    const events: string[] = []
    let releaseMain: () => void = () => undefined
    let releasePartner: () => void = () => undefined
    const mainGate = new Promise<void>((resolve) => {
      releaseMain = resolve
    })
    const partnerGate = new Promise<void>((resolve) => {
      releasePartner = resolve
    })
    const job = runPairJobs(
      async () => {
        events.push('main:start')
        await mainGate
        events.push('main:end')
        return 'main'
      },
      async () => {
        events.push('partner:start')
        await partnerGate
        events.push('partner:end')
        return 'partner'
      }
    )
    // Yield once so both async jobs reach their first await.
    await Promise.resolve()
    expect(events).toEqual(['main:start', 'partner:start'])
    releaseMain()
    releasePartner()
    await expect(job).resolves.toEqual(['main', 'partner'])
    expect(events).toContain('main:end')
    expect(events).toContain('partner:end')
  })

  it('reports a missing half when the main agent fails and Freebuff finishes', () => {
    const outcome = pairOutcome({ mainOk: false, partnerOk: true, mainAgent: 'codex', partnerAgent: 'freebuff' })
    expect(outcome.state).toBe('incomplete')
    expect(outcome.error).toContain('Freebuff finished Part B')
    expect(outcome.error).toContain('other half is missing')
  })

  it('falls back to the main agent alone when the partner fails', () => {
    const outcome = pairOutcome({
      mainOk: true,
      partnerOk: false,
      mainAgent: 'antigravity',
      partnerAgent: 'freebuff',
      partnerReason: 'it failed to start'
    })
    expect(outcome.state).toBe('fallback')
    expect(outcome.reason).toContain('Antigravity does the whole task alone')
  })

  it('reports both halves done when both succeed', () => {
    expect(
      pairOutcome({ mainOk: true, partnerOk: true, mainAgent: 'codex', partnerAgent: 'freebuff' }).state
    ).toBe('both_done')
  })
})
