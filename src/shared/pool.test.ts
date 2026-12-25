import { describe, expect, it } from 'vitest'
import type { FreebuffPool, Turn, TurnTask } from './types'
import {
  capState,
  dayKey,
  formatHours,
  formatHoursMs,
  freebuffLiveMs,
  freebuffMeasuredMs,
  freebuffPoolView,
  freebuffRateLabel,
  seatMeasuredMs,
  turnTotalMs,
  usageReading
} from './pool'

function task(patch: Partial<TurnTask>): TurnTask {
  return { agent: 'codex', state: 'done', output: '', ...patch }
}

function turn(patch: Partial<Turn>): Turn {
  return {
    id: 't1',
    chatId: 'c1',
    userMessage: 'Do the task',
    createdAt: '2026-12-25T10:00:00.000Z',
    accessMode: 'edit',
    phase: 'finished',
    status: 'done',
    checks: [],
    tasks: [],
    ...patch
  }
}

describe('hours and pool helpers', () => {
  it('formats measured hours without inventing a value for missing data', () => {
    expect(formatHours(0)).toBe('0.00 h')
    expect(formatHours(0.8)).toBe('0.80 h')
    expect(formatHours(0.0006)).toBe('0.001 h')
    expect(formatHoursMs(undefined)).toBe('not measured')
    expect(formatHoursMs(1_800_000)).toBe('0.50 h')
  })

  it('warns before the soft cap and again when the task crosses it', () => {
    expect(capState(1_000_000, 0).level).toBe('none')
    expect(capState(1_000_000, 2).level).toBe('ok')
    const near = capState(2_880_000, 1) // 0.8 h of 1 h
    expect(near.level).toBe('near')
    expect(near.message).toContain('Nearing the soft cap')
    expect(near.message).toContain('0.80 h of 1.00 h')
    const over = capState(3_960_000, 1) // 1.1 h of 1 h
    expect(over.level).toBe('over')
    expect(over.message).toContain('Soft cap crossed')
  })

  it('reads provider usage only from real CLI windows and writes not measured otherwise', () => {
    expect(usageReading(undefined)).toBe('not measured')
    expect(
      usageReading({ readable: false, summary: 'No reading', windows: [], source: 'Freebuff CLI' })
    ).toBe('not measured')
    expect(usageReading({ readable: true, summary: '', windows: [], source: 'Codex' })).toBe('not measured')
    expect(
      usageReading({
        readable: true,
        summary: '',
        source: 'Codex',
        windows: [
          { label: '5-hour', usedPercent: 22 },
          { label: 'Weekly', usedPercent: 8 }
        ]
      })
    ).toBe('5-hour 22% · Weekly 8%')
    expect(
      usageReading({
        readable: true,
        limited: true,
        summary: '',
        source: 'Antigravity',
        windows: [{ group: 'Gemini Models', label: '5-hour', usedPercent: 100 }]
      })
    ).toBe('Limit reached · Gemini · 5-hour 100%')
  })
})

describe('seat and task totals', () => {
  const sampleTurn = turn({
    router: { label: 'Codex', durationMs: 60_000 },
    tasks: [
      task({ agent: 'opencode', role: 'research', durationMs: 360_000 }),
      task({ agent: 'codex', role: 'work', durationMs: 1_140_000 }),
      task({ agent: 'freebuff', role: 'review', durationMs: 540_000 }),
      task({ agent: 'antigravity', state: 'not_needed' })
    ],
    fixRounds: [
      {
        round: 1,
        from: 'freebuff',
        to: 'codex',
        instructions: 'Fix it',
        state: 'done',
        fixDurationMs: 360_000,
        verifyDurationMs: 240_000
      }
    ],
    checker: { state: 'done', model: 'dolphin3:8b', commands: [], durationMs: 240_000 }
  })

  it('adds every measured step to the task total', () => {
    expect(turnTotalMs(sampleTurn)).toBe(
      60_000 + 360_000 + 1_140_000 + 540_000 + 360_000 + 240_000 + 240_000
    )
    expect(formatHoursMs(turnTotalMs(sampleTurn))).toBe('0.82 h')
  })

  it('puts every step on one seat and shows not measured when nothing ran', () => {
    expect(seatMeasuredMs(sampleTurn, 'opencode', 'freebuff')).toBe(360_000)
    expect(seatMeasuredMs(sampleTurn, 'codex', 'freebuff')).toBe(1_500_000)
    // Freebuff's review and verify steps sit on the Reviewer seat, not the Freebuff worker seat.
    expect(seatMeasuredMs(sampleTurn, 'freebuff', 'freebuff')).toBeUndefined()
    expect(seatMeasuredMs(sampleTurn, 'reviewer', 'freebuff')).toBe(780_000)
    expect(seatMeasuredMs(sampleTurn, 'checker', 'freebuff')).toBe(240_000)
    expect(seatMeasuredMs(sampleTurn, 'antigravity', 'freebuff')).toBeUndefined()
  })

  it('counts live time only for working steps', () => {
    const now = Date.parse('2026-12-25T10:10:00.000Z')
    const live = turn({
      tasks: [task({ agent: 'freebuff', role: 'review', state: 'working', startedAt: '2026-12-25T10:00:00.000Z' })]
    })
    expect(freebuffLiveMs(live, now)).toBe(600_000)
    expect(freebuffMeasuredMs(live, now)).toBe(600_000)
    expect(freebuffMeasuredMs(live)).toBe(0)
    expect(turnTotalMs(live, now)).toBe(600_000)
  })

  it('counts completed Freebuff work for today without a live term', () => {
    expect(freebuffMeasuredMs(sampleTurn)).toBe(540_000 + 240_000)
    expect(freebuffLiveMs(sampleTurn, Date.now())).toBe(0)
  })
})

describe('Freebuff daily pool meter', () => {
  const pool: FreebuffPool = {
    date: '2026-12-25',
    limitHours: 30,
    measuredHours: 7.4,
    reportedHours: null,
    rateLabel: '1.5×',
    rateModel: 'deepseek-v3.1',
    note: 'Sample data',
    sample: true
  }

  it('adds live Freebuff time to the measured meter and caps the bar at 100 percent', () => {
    const view = freebuffPoolView({ ...pool, measuredHours: 29.5 }, 1_800_000)
    expect(view.measuredHours).toBe(30)
    expect(view.percent).toBe(100)
    expect(freebuffPoolView(pool, 0).measuredHours).toBe(7.4)
    expect(freebuffPoolView(null, 0).limitHours).toBe(30)
    expect(freebuffPoolView(null, 0).note).toContain('does not report pool usage')
  })

  it('shows the Freebuff rate only when it is known', () => {
    expect(freebuffRateLabel(pool)).toBe('deepseek-v3.1 (sample) · 1.5× rate')
    expect(freebuffRateLabel({ ...pool, rateLabel: null, rateModel: null })).toBe('Rate not known')
    expect(freebuffRateLabel(null)).toBe('Rate not known')
  })

  it('uses a local calendar day key', () => {
    expect(dayKey(new Date(2026, 11, 25, 12, 0, 0))).toBe('2026-12-25')
    expect(dayKey(new Date(2026, 0, 5, 1, 0, 0))).toBe('2026-01-05')
  })
})
