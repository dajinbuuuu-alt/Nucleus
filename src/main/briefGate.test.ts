import { describe, expect, it } from 'vitest'
import type { BriefResponse } from '@shared/types'
import { Runner } from './orchestrator'

interface GateInternals {
  active: Map<string, { controller: AbortController }>
  pendingBriefs: Map<string, { timer?: NodeJS.Timeout }>
  waitBrief: (turnId: string, graceMs: number) => Promise<BriefResponse>
  holdBrief: (turnId: string, held: boolean) => void
  resolveBrief: (turnId: string, response: BriefResponse) => unknown
}

function makeGate(): { internals: GateInternals; controller: AbortController; turnId: string } {
  const runner = new Runner({} as never, () => {})
  const internals = runner as unknown as GateInternals
  const turnId = 'turn-1'
  const controller = new AbortController()
  internals.active.set(turnId, { controller })
  return { internals, controller, turnId }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('brief wait and auto-start', () => {
  it('auto-starts once after the grace time and then stops waiting', async () => {
    const { internals, turnId } = makeGate()
    await expect(internals.waitBrief(turnId, 20)).resolves.toEqual({ action: 'run' })
    expect(internals.pendingBriefs.size).toBe(0)
    expect(() => internals.resolveBrief(turnId, { action: 'run' })).toThrow('not waiting')
    // Calling resolve after the timer fired must not resolve a second time.
    expect(() => internals.resolveBrief(turnId, { action: 'edit' })).toThrow('not waiting')
  })

  it('does not auto-start after Dajin opens Edit brief, and sends the edit when ready', async () => {
    const { internals, turnId } = makeGate()
    const pending = internals.waitBrief(turnId, 25)
    let settled: BriefResponse | null = null
    void pending.then((value) => {
      settled = value
    })
    internals.holdBrief(turnId, true)
    await wait(60)
    expect(settled).toBeNull()
    expect(internals.pendingBriefs.size).toBe(1)
    internals.resolveBrief(turnId, {
      action: 'edit',
      brief: { whatYouWant: 'Make the tests faster.', requirements: [], doneLooksLike: '', assumptions: [] }
    })
    await expect(pending).resolves.toMatchObject({ action: 'edit' })
    expect(internals.pendingBriefs.size).toBe(0)
  })

  it('restarts the short wait when Dajin cancels the edit', async () => {
    const { internals, turnId } = makeGate()
    const pending = internals.waitBrief(turnId, 20)
    internals.holdBrief(turnId, true)
    await wait(40)
    internals.holdBrief(turnId, false)
    await expect(pending).resolves.toEqual({ action: 'run' })
    expect(internals.pendingBriefs.size).toBe(0)
  })

  it('stops waiting at once when the run was already cancelled', async () => {
    const { internals, controller, turnId } = makeGate()
    controller.abort()
    const started = Date.now()
    await expect(internals.waitBrief(turnId, 500)).resolves.toEqual({ action: 'run' })
    expect(Date.now() - started).toBeLessThan(100)
    expect(internals.pendingBriefs.size).toBe(0)
  })

  it('stops waiting when the run is cancelled during the answer or grace wait', async () => {
    const { internals, controller, turnId } = makeGate()
    const pending = internals.waitBrief(turnId, 500)
    controller.abort()
    await expect(pending).resolves.toEqual({ action: 'run' })
    expect(internals.pendingBriefs.size).toBe(0)
    // The aborted timer cannot fire later and delete a different wait.
    await wait(30)
    expect(internals.pendingBriefs.size).toBe(0)
  })

  it('hold on a run that is not waiting is a safe no-op', () => {
    const { internals, turnId } = makeGate()
    expect(() => internals.holdBrief(turnId, true)).not.toThrow()
    expect(() => internals.holdBrief(turnId, false)).not.toThrow()
    expect(internals.pendingBriefs.size).toBe(0)
  })
})
