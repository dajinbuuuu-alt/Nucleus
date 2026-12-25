import {
  FREEBUFF_DAILY_HOURS,
  type AgentId,
  type CheckerResult,
  type FixRound,
  type FreebuffPool,
  type RouterSettings,
  type Turn,
  type TurnTask,
  type UsageInfo
} from './types'

/** Seats at the work table, in display order. */
export type SeatId = AgentId | 'reviewer' | 'checker'
export const SEAT_IDS: SeatId[] = ['codex', 'opencode', 'antigravity', 'freebuff', 'reviewer', 'checker']

export type PoolKind = 'freebuff' | 'codex' | 'opencode' | 'antigravity' | 'local' | 'custom'

export interface PoolInfo {
  kind: PoolKind
  name: string
  short: string
  /** True for local Ollama steps, which count no pool hours. */
  noPool?: boolean
}

export const AGENT_POOLS: Record<AgentId | 'checker', PoolInfo> = {
  codex: { kind: 'codex', name: 'ChatGPT sign-in (Codex)', short: 'ChatGPT sign-in' },
  opencode: { kind: 'opencode', name: 'OpenCode free models', short: 'OpenCode free' },
  antigravity: { kind: 'antigravity', name: 'Antigravity quota', short: 'Antigravity' },
  freebuff: { kind: 'freebuff', name: 'Freebuff daily free pool', short: 'Freebuff pool' },
  checker: { kind: 'local', name: 'Local Ollama · no pool', short: 'Local · no pool', noPool: true }
}

export function routerPool(router: RouterSettings | undefined): PoolInfo {
  if (router?.kind === 'ollama') {
    return { kind: 'local', name: 'Local Ollama · no pool', short: 'Local · no pool', noPool: true }
  }
  if (router?.kind === 'openai-compatible') {
    return { kind: 'custom', name: 'Custom OpenAI-compatible endpoint', short: 'Custom endpoint' }
  }
  return AGENT_POOLS.codex
}

export function msToHours(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0
  return ms / 3_600_000
}

/** Hours with a stable number of decimals. Small measured times keep some precision. */
export function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return 'not measured'
  if (hours === 0) return '0.00 h'
  const digits = hours >= 0.1 ? 2 : 3
  return `${hours.toFixed(digits)} h`
}

export function formatHoursMs(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return 'not measured'
  return formatHours(msToHours(ms))
}

export function formatRowHours(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—'
  return formatMsCompact(ms)
}

function formatMsCompact(ms: number): string {
  const hours = msToHours(ms)
  if (hours >= 0.1) return `${hours.toFixed(2)} h`
  if (hours >= 0.001) return `${hours.toFixed(3)} h`
  return `${hours.toFixed(4)} h`
}

function isoMs(iso?: string): number | null {
  if (!iso) return null
  const value = new Date(iso).getTime()
  return Number.isFinite(value) ? value : null
}

function liveFrom(startedAt?: string, now?: number): number | undefined {
  const started = isoMs(startedAt)
  if (started === null) return undefined
  return Math.max(0, (now ?? Date.now()) - started)
}

/** Measured or live time for one task attempt. Undefined when nothing was measured yet. */
export function taskMeasuredMs(task: TurnTask, now?: number): number | undefined {
  if (task.state === 'working') {
    const live = liveFrom(task.startedAt, now)
    if (live !== undefined) return Math.max(live, task.durationMs ?? 0)
  }
  return task.durationMs
}

export function fixFixMs(round: FixRound, now?: number): number | undefined {
  if (round.fixDurationMs !== undefined) return round.fixDurationMs
  if (round.state === 'working' && !round.result) return liveFrom(round.startedAt, now)
  return undefined
}

export function fixVerifyMs(round: FixRound, now?: number): number | undefined {
  if (round.verifyDurationMs !== undefined) return round.verifyDurationMs
  if (round.state === 'working' && round.result) return liveFrom(round.verifyStartedAt, now)
  return undefined
}

export function checkerMeasuredMs(checker: CheckerResult | undefined, now?: number): number | undefined {
  if (!checker) return undefined
  if (checker.state === 'working') {
    const live = liveFrom(checker.startedAt, now)
    if (live !== undefined) return Math.max(live, checker.durationMs ?? 0)
  }
  return checker.durationMs
}

/** Total measured hours in one turn: router, agent tasks, fix rounds and the local checker. */
export function turnTotalMs(turn: Turn | null | undefined, now?: number): number {
  if (!turn) return 0
  let total = turn.router?.durationMs && Number.isFinite(turn.router.durationMs) ? turn.router.durationMs : 0
  for (const task of turn.tasks) total += taskMeasuredMs(task, now) ?? 0
  for (const round of turn.fixRounds ?? []) {
    total += fixFixMs(round, now) ?? 0
    total += fixVerifyMs(round, now) ?? 0
  }
  total += checkerMeasuredMs(turn.checker, now) ?? 0
  return total
}

/** The reviewer agent for this turn: the agent holding the review task, else the preferred reviewer. */
export function reviewerAgentFor(turn: Turn | null | undefined, preferred: AgentId): AgentId {
  return turn?.tasks.find((task) => task.role === 'review')?.agent ?? preferred
}

/**
 * Measured (and live) hours for one seat. Every step belongs to one seat only:
 * review tasks and fix verification to the Reviewer seat, other tasks and fix
 * attempts to the worker's agent seat, and local scripts to the checker seat.
 */
export function seatMeasuredMs(
  turn: Turn | null | undefined,
  seat: SeatId,
  preferredReviewer: AgentId,
  now?: number
): number | undefined {
  if (!turn) return undefined
  let total = 0
  let sawMeasured = false
  const add = (ms: number | undefined): void => {
    if (ms === undefined) return
    total += ms
    sawMeasured = true
  }
  if (seat === 'checker') {
    add(checkerMeasuredMs(turn.checker, now))
    return sawMeasured ? total : undefined
  }
  if (seat === 'reviewer') {
    for (const task of turn.tasks) {
      if (task.role === 'review') add(taskMeasuredMs(task, now))
    }
    for (const round of turn.fixRounds ?? []) add(fixVerifyMs(round, now))
    return sawMeasured ? total : undefined
  }
  for (const task of turn.tasks) {
    if (task.agent === seat && task.role !== 'review') add(taskMeasuredMs(task, now))
  }
  for (const round of turn.fixRounds ?? []) {
    if (round.to === seat) add(fixFixMs(round, now))
  }
  // A reviewer that is also this agent still keeps its review steps on the Reviewer seat.
  void preferredReviewer
  return sawMeasured ? total : undefined
}

/** Freebuff hours for one turn. Completed steps when now is omitted; live steps for the selected run. */
export function freebuffMeasuredMs(turn: Turn | null | undefined, now?: number): number {
  if (!turn) return 0
  let total = 0
  for (const task of turn.tasks) {
    if (task.agent !== 'freebuff') continue
    const ms = now === undefined ? task.durationMs : taskMeasuredMs(task, now)
    if (ms !== undefined) total += ms
  }
  for (const round of turn.fixRounds ?? []) {
    if (round.to === 'freebuff') total += (now === undefined ? round.fixDurationMs : fixFixMs(round, now)) ?? 0
    if (round.from === 'freebuff') total += (now === undefined ? round.verifyDurationMs : fixVerifyMs(round, now)) ?? 0
  }
  return total
}

/** Freebuff task time that is still running in this turn. Never includes finished steps. */
export function freebuffLiveMs(turn: Turn | null | undefined, now: number): number {
  if (!turn) return 0
  let total = 0
  for (const task of turn.tasks) {
    if (task.agent === 'freebuff' && task.state === 'working') total += liveFrom(task.startedAt, now) ?? 0
  }
  for (const round of turn.fixRounds ?? []) {
    if (round.state !== 'working') continue
    if (round.to === 'freebuff' && round.fixDurationMs === undefined) total += liveFrom(round.startedAt, now) ?? 0
    if (round.from === 'freebuff' && round.verifyStartedAt) total += liveFrom(round.verifyStartedAt, now) ?? 0
  }
  return total
}

export function dayKey(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

function shortGroup(group?: string): string {
  if (!group) return ''
  if (/^gemini/i.test(group)) return 'Gemini'
  if (/claude.*gpt/i.test(group)) return 'Claude & GPT'
  return group.replace(/\s*models?$/i, '')
}

/**
 * Provider usage as a short text, or "not measured" when the provider gives no
 * readable number. Numbers come only from the CLI's own usage reading.
 */
export function usageReading(usage?: UsageInfo): string {
  if (!usage || !usage.readable || usage.windows.length === 0) return 'not measured'
  const shown = usage.windows.slice(0, 2).map((window) => {
    const group = shortGroup(window.group)
    return `${group ? `${group} · ` : ''}${window.label} ${window.usedPercent}%`
  })
  const more = usage.windows.length > 2 ? ` · +${usage.windows.length - 2} more` : ''
  return `${usage.limited ? 'Limit reached · ' : ''}${shown.join(' · ')}${more}`
}

export function freebuffRateLabel(pool: FreebuffPool | null | undefined): string {
  if (!pool?.rateLabel) return 'Rate not known'
  const suffix = pool.sample ? ' (sample)' : ''
  const model = pool.rateModel ? `${pool.rateModel}${suffix} · ` : ''
  return `${model}${pool.rateLabel}${pool.sample && !pool.rateModel ? suffix : ''} rate`
}

export interface CapState {
  level: 'none' | 'ok' | 'near' | 'over'
  ratio: number
  message: string
}

/** Soft cap warning. Warns before the task crosses the cap at 80 percent, then at or over it. */
export function capState(totalMs: number, capHours: number): CapState {
  const hours = msToHours(totalMs)
  if (!Number.isFinite(capHours) || capHours <= 0) {
    return { level: 'none', ratio: 0, message: 'No soft cap set.' }
  }
  const ratio = hours / capHours
  if (ratio >= 1) {
    return {
      level: 'over',
      ratio,
      message: `Soft cap crossed: ${formatHours(hours)} of ${formatHours(capHours)}. The run continues, but it is over the soft cap.`
    }
  }
  if (ratio >= 0.8) {
    const left = Math.max(0, capHours - hours)
    return {
      level: 'near',
      ratio,
      message: `Nearing the soft cap: ${formatHours(hours)} of ${formatHours(capHours)} used. About ${formatHours(left)} left before the task crosses it.`
    }
  }
  return {
    level: 'ok',
    ratio,
    message: `${formatHours(hours)} of the ${formatHours(capHours)} soft cap used (${Math.round(ratio * 100)}%).`
  }
}

/** Freebuff daily pool meter, with live Freebuff time from the selected run added. */
export function freebuffPoolView(
  pool: FreebuffPool | null | undefined,
  liveMs: number
): { measuredHours: number; limitHours: number; percent: number; date: string; note: string } {
  const limitHours = pool?.limitHours ?? FREEBUFF_DAILY_HOURS
  const measuredHours = (pool?.measuredHours ?? 0) + msToHours(liveMs)
  const percent = limitHours > 0 ? Math.min(100, (measuredHours / limitHours) * 100) : 0
  return {
    measuredHours,
    limitHours,
    percent,
    date: pool?.date ?? dayKey(),
    note:
      pool?.note ??
      'Freebuff does not report pool usage. This meter shows task time that Nucleus measured today.'
  }
}

export function noteSortKey(note: { pinned?: boolean; createdAt: string }): number {
  const time = new Date(note.createdAt).getTime()
  return Number.isFinite(time) ? time : 0
}
