import { describe, expect, it } from 'vitest'
import { countOpenCodeCredentials, parseAgyUsage, parseCodexRateLimits, parseJsonLoose, parseOpenCodeUsage } from './usage'

describe('parseJsonLoose', () => {
  it('reads plain JSON and JSON printed after a banner', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 })
    expect(parseJsonLoose('warning: update available\n{"groups":[]}\n')).toEqual({ groups: [] })
    expect(parseJsonLoose('no json here')).toBeNull()
    expect(parseJsonLoose('   ')).toBeNull()
  })
})

describe('parseCodexRateLimits', () => {
  it('reads the two windows from rateLimitsByLimitId', () => {
    const result = parseCodexRateLimits({
      rateLimitsByLimitId: {
        codex: {
          primary: { usedPercent: 22, windowDurationMins: 300, resetsAt: 1766700000 },
          secondary: { usedPercent: 8, windowDurationMins: 10080, resetsAt: 1766900000 }
        }
      },
      ordinaryUsageAllowed: true
    })
    expect(result.error).toBeUndefined()
    expect(result.usage?.readable).toBe(true)
    expect(result.usage?.limited).toBe(false)
    expect(result.usage?.windows.map((w) => [w.label, w.usedPercent])).toEqual([
      ['5-hour', 22],
      ['Weekly', 8]
    ])
    expect(result.usage?.windows[0].resetsAt).toMatch(/^2025-12/)
  })

  it('marks a full window or a server limit as limited', () => {
    const full = parseCodexRateLimits({
      rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } }
    })
    expect(full.usage?.limited).toBe(true)

    const blocked = parseCodexRateLimits({
      ordinaryUsageAllowed: false,
      rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300 } }
    })
    expect(blocked.usage?.limited).toBe(true)
  })

  it('returns an error when no window is present', () => {
    expect(parseCodexRateLimits({}).usage).toBeNull()
    expect(parseCodexRateLimits({ rateLimits: {} }).error).toBeTruthy()
    expect(parseCodexRateLimits(null).error).toBeTruthy()
  })
})

describe('parseAgyUsage', () => {
  const bucket = (window: string, remaining: number, extra: Record<string, unknown> = {}) => ({
    window,
    remaining_fraction: remaining,
    reset_time: '2026-12-25T02:09:00Z',
    ...extra
  })

  it('reads every enabled bucket and keeps disabled buckets out', () => {
    const usage = parseAgyUsage(
      JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              { name: 'Gemini', buckets: [bucket('5h', 0.38), bucket('weekly', 0.5, { disabled: true })] }
            ]
          }
        }
      })
    )
    expect(usage?.readable).toBe(true)
    expect(usage?.limited).toBe(false)
    expect(usage?.windows).toEqual([
      { group: 'Gemini', label: '5-hour', usedPercent: 62, resetsAt: '2026-12-25T02:09:00.000Z' }
    ])
  })

  it('is limited only when every pool has a used-up window', () => {
    const oneExhausted = parseAgyUsage(
      JSON.stringify({
        command: {
          name: 'usage',
          data: {
            groups: [
              { name: 'Gemini', buckets: [bucket('5h', 0.5), bucket('weekly', 0)] },
              { name: 'Claude & GPT', buckets: [bucket('5h', 0.8), bucket('weekly', 0.4)] }
            ]
          }
        }
      })
    )
    expect(oneExhausted?.limited).toBe(false)
    expect(oneExhausted?.windows.map((w) => w.group)).toEqual(['Gemini', 'Gemini', 'Claude & GPT', 'Claude & GPT'])

    const bothExhausted = parseAgyUsage(
      JSON.stringify({
        command: {
          name: 'usage',
          data: {
            groups: [
              { name: 'Gemini', buckets: [bucket('5h', 0.5), bucket('weekly', 0)] },
              { name: 'Claude & GPT', buckets: [bucket('5h', 0.2), bucket('weekly', 0)] }
            ]
          }
        }
      })
    )
    expect(bothExhausted?.limited).toBe(true)
  })

  it('returns null for errors, other commands and missing data', () => {
    expect(parseAgyUsage(JSON.stringify({ status: 'ERROR' }))).toBeNull()
    expect(parseAgyUsage(JSON.stringify({ command: { name: 'chat', data: { groups: [] } } }))).toBeNull()
    expect(parseAgyUsage('not json')).toBeNull()
    expect(parseAgyUsage(JSON.stringify({ command: { name: 'usage', data: { groups: [] } } }))).toBeNull()
  })
})

describe('parseOpenCodeUsage', () => {
  it('reads known usage keys and marks a full window as limited', () => {
    const usage = parseOpenCodeUsage(
      JSON.stringify({
        usage: {
          rolling: { percent: 40, resetsAt: '2026-12-25T04:00:00Z' },
          weekly: { used_percent: 100 }
        }
      })
    )
    expect(usage?.windows.map((w) => [w.label, w.usedPercent])).toEqual([
      ['5-hour', 40],
      ['Weekly', 100]
    ])
    expect(usage?.limited).toBe(true)
  })

  it('returns null when the endpoint shape is not understood', () => {
    expect(parseOpenCodeUsage(JSON.stringify({ usage: { somethingElse: true } }))).toBeNull()
    expect(parseOpenCodeUsage('error: 404')).toBeNull()
  })
})

describe('countOpenCodeCredentials', () => {
  it('counts JSON arrays, provider maps and nested lists', () => {
    expect(countOpenCodeCredentials('[{"provider":"a"},{"provider":"b"}]')).toBe(2)
    expect(countOpenCodeCredentials(JSON.stringify({ providers: { a: {}, b: {} } }))).toBe(2)
    expect(countOpenCodeCredentials(JSON.stringify({ data: { items: [{}, {}, {}] } }))).toBe(3)
  })

  it('reads the plain-text fallback and recognizes an empty list', () => {
    expect(countOpenCodeCredentials('No credentials found.')).toBe(0)
    const table = ['', 'Provider   Credentials', '──────────────────', 'openai     ***', 'anthropic  ***'].join('\n')
    expect(countOpenCodeCredentials(table)).toBe(2)
  })
})
