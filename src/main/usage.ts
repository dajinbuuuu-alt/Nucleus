import type { UsageInfo, UsageWindow } from '@shared/types'

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

export function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    // Some CLIs print a banner or a log line before the JSON object.
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function toIso(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Codex reports seconds; accept milliseconds too.
    const ms = value > 100_000_000_000 ? value : value * 1000
    const date = new Date(ms)
    return Number.isNaN(date.getTime()) || date.getFullYear() <= 1971 ? undefined : date.toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) || date.getFullYear() <= 1971 ? undefined : date.toISOString()
  }
  return undefined
}

function windowLabel(minutes: number): string {
  if (minutes === 300) return '5-hour'
  if (minutes === 10080) return 'Weekly'
  if (minutes > 0 && minutes % 1440 === 0) return `${minutes / 1440}-day`
  if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60}-hour`
  return minutes > 0 ? `${minutes}-minute` : 'Window'
}

export interface CodexUsageRead {
  usage: UsageInfo | null
  error?: string
}

/**
 * Read the result of the Codex app-server `account/rateLimits/read` call.
 * Only ChatGPT sign-in exposes this; API-key accounts return an error from the server.
 */
export function parseCodexRateLimits(result: unknown): CodexUsageRead {
  const root = asRecord(result)
  if (!root) return { usage: null, error: 'Codex returned an empty usage reply.' }
  const byId = asRecord(root.rateLimitsByLimitId)
  const limits = (byId ? asRecord(byId.codex) ?? asRecord(Object.values(byId)[0]) : null) ?? asRecord(root.rateLimits)
  if (!limits) return { usage: null, error: 'Codex did not report rate limits.' }

  const windows: UsageWindow[] = []
  let limited = root.ordinaryUsageAllowed === false || Boolean(limits.rateLimitReachedType)
  const readWindow = (raw: unknown): void => {
    const win = asRecord(raw)
    if (!win || typeof win.usedPercent !== 'number') return
    const minutes = typeof win.windowDurationMins === 'number' ? win.windowDurationMins : 0
    const usedPercent = clampPercent(win.usedPercent)
    if (usedPercent >= 100) limited = true
    windows.push({
      label: windowLabel(minutes),
      usedPercent,
      resetsAt: toIso(win.resetsAt)
    })
  }
  readWindow(limits.primary)
  readWindow(limits.secondary)
  if (windows.length === 0) return { usage: null, error: 'Codex did not report a usage window.' }

  return {
    usage: {
      readable: true,
      limited,
      summary: limited ? 'Codex reports a usage limit.' : 'Read from your Codex account.',
      windows,
      source: 'Codex account'
    }
  }
}

function agyWindowLabel(bucket: Record<string, unknown>): string {
  const window = typeof bucket.window === 'string' ? bucket.window.toLowerCase() : ''
  if (window === '5h' || window === 'five_hour' || window === 'five-hour') return '5-hour'
  if (window === 'weekly' || window === '7d' || window === 'seven_day') return 'Weekly'
  const name = typeof bucket.name === 'string' ? bucket.name : ''
  if (/five hour/i.test(name)) return '5-hour'
  if (/weekly/i.test(name)) return 'Weekly'
  return name.replace(/\s*limit remaining$/i, '').trim() || 'Window'
}

/**
 * Read `agy usage --json` (same envelope as `agy -p /usage --output-format json`).
 * command.data.groups[].buckets[] carries a remaining fraction for each quota window.
 * Antigravity does not need a model call for this.
 */
export function parseAgyUsage(stdout: string): UsageInfo | null {
  const root = asRecord(parseJsonLoose(stdout))
  if (!root) return null
  if (typeof root.status === 'string' && root.status.toUpperCase() === 'ERROR') return null
  const command = asRecord(root.command)
  if (command && typeof command.name === 'string' && command.name !== 'usage') return null
  const data = asRecord(command?.data)
  const groups = Array.isArray(data?.groups) ? data.groups : null
  if (!groups) return null

  const windows: UsageWindow[] = []
  const groupStatus: Array<{ anyZero: boolean; active: number }> = []
  let groupIndex = 0
  for (const rawGroup of groups) {
    const group = asRecord(rawGroup)
    if (!group) continue
    const groupName = typeof group.name === 'string' ? group.name.trim() : ''
    const buckets = Array.isArray(group.buckets) ? group.buckets : []
    let active = 0
    let anyZero = false
    for (const rawBucket of buckets) {
      const bucket = asRecord(rawBucket)
      if (!bucket || bucket.disabled === true) continue
      if (typeof bucket.remaining_fraction !== 'number') continue
      const remaining = Math.max(0, Math.min(1, bucket.remaining_fraction))
      const label = agyWindowLabel(bucket)
      if (remaining <= 0.0001) anyZero = true
      active += 1
      windows.push({
        group: groupName || `Pool ${groupIndex + 1}`,
        label,
        usedPercent: clampPercent((1 - remaining) * 100),
        resetsAt: toIso(bucket.reset_time)
      })
    }
    if (active > 0) {
      groupStatus.push({ anyZero, active })
      groupIndex += 1
    }
  }
  if (windows.length === 0) return null

  // Only call it exhausted when every pool the CLI reports has a used-up window.
  const limited = groupStatus.length > 0 && groupStatus.every((g) => g.anyZero)
  return {
    readable: true,
    limited,
    summary: limited ? 'All Antigravity quota pools are used up.' : 'Read from Antigravity CLI.',
    windows,
    source: 'Antigravity CLI'
  }
}

/** Read the experimental OpenCode usage endpoint when the signed-in account supports it. */
export function parseOpenCodeUsage(stdout: string): UsageInfo | null {
  const root = asRecord(parseJsonLoose(stdout))
  if (!root) return null
  const candidate = asRecord(root.usage) ?? asRecord(asRecord(root.data)?.usage) ?? asRecord(root.data) ?? root
  const keys: Array<[string, string]> = [
    ['rolling', '5-hour'],
    ['five_hour', '5-hour'],
    ['fiveHour', '5-hour'],
    ['5h', '5-hour'],
    ['session', '5-hour'],
    ['weekly', 'Weekly'],
    ['seven_day', 'Weekly'],
    ['weeklyLimit', 'Weekly'],
    ['7d', 'Weekly'],
    ['monthly', 'Monthly'],
    ['month', 'Monthly']
  ]
  const windows: UsageWindow[] = []
  let limited = false
  for (const [key, label] of keys) {
    const item = asRecord(candidate[key])
    if (!item) continue
    const rawPercent =
      typeof item.percent === 'number'
        ? item.percent
        : typeof item.used_percent === 'number'
          ? item.used_percent
          : typeof item.usedPercent === 'number'
            ? item.usedPercent
            : null
    if (rawPercent === null) continue
    const usedPercent = clampPercent(rawPercent)
    const status = typeof item.status === 'string' ? item.status : ''
    if (usedPercent >= 100 || /rate.?limit|exhaust|blocked|limited|quota/i.test(status)) limited = true
    windows.push({
      label,
      usedPercent,
      resetsAt: toIso(item.resetsAt ?? item.resets_at ?? item.reset_at)
    })
  }
  if (windows.length === 0) return null
  return {
    readable: true,
    limited,
    summary: limited ? 'OpenCode reports a usage limit.' : 'Read from the OpenCode usage endpoint.',
    windows,
    source: 'OpenCode account'
  }
}

/** Count credentials in `opencode auth list --format json` or its plain-text fallback. */
export function countOpenCodeCredentials(stdout: string): number {
  const parsed = parseJsonLoose(stdout)
  if (Array.isArray(parsed)) return parsed.length
  const record = asRecord(parsed)
  if (record) {
    for (const key of ['providers', 'credentials', 'auth', 'data', 'items']) {
      const value = record[key]
      if (Array.isArray(value)) return value.length
      const nested = asRecord(value)
      if (nested) {
        // Envelopes such as { data: { items: [...] } } wrap the real list one level deeper.
        for (const innerKey of ['providers', 'credentials', 'auth', 'items']) {
          const inner = nested[innerKey]
          if (Array.isArray(inner)) return inner.length
          const innerRecord = asRecord(inner)
          if (innerRecord) return Object.keys(innerRecord).length
        }
        return Object.keys(nested).length
      }
    }
    return Object.keys(record).filter((key) => !['total', 'count'].includes(key)).length
  }
  const lower = stdout.toLowerCase()
  if (/no credentials|0 credentials|not logged in|no providers/.test(lower)) return 0
  return stdout
    .split(/\r?\n/)
    .map((line) => line.replace(/[│|]/g, '').trim())
    .filter((line) => line && !/^[─━\-=]+$/.test(line) && !/provider|credentials|logged/i.test(line)).length
}
