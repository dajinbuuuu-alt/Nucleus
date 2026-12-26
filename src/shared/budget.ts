import type { Turn } from './types'
import { msToHours, turnTotalMs } from './pool'

/** Per-task budget: stop after X minutes or X measured pool hours. 0 turns a limit off. */
export interface BudgetLimits {
  minutes: number
  poolHours: number
}

export interface BudgetStatus {
  active: boolean
  limited: boolean
  reason: string | null
  elapsedMinutes: number
  poolHoursUsed: number
  minutesLimit: number
  poolHoursLimit: number
}

function cleanLimit(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export function normalizeBudgetLimits(input: { budgetMinutes?: number; budgetPoolHours?: number } | undefined): BudgetLimits {
  const minutes = cleanLimit(input?.budgetMinutes)
  const poolHours = cleanLimit(input?.budgetPoolHours)
  return {
    minutes: minutes > 0 ? Math.min(minutes, 24 * 60) : 0,
    poolHours: poolHours > 0 ? Math.min(poolHours, 48) : 0
  }
}

export function budgetFromTurn(turn: Turn | null | undefined): BudgetLimits {
  return normalizeBudgetLimits({
    budgetMinutes: turn?.budget?.minutes ?? turn?.options?.budgetMinutes,
    budgetPoolHours: turn?.budget?.poolHours ?? turn?.options?.budgetPoolHours
  })
}

/**
 * Read the task budget. Elapsed time comes from the turn start time. Pool hours
 * come only from measured step time in the turn; no provider number is invented.
 */
export function budgetStatus(turn: Turn | null | undefined, now: number = Date.now()): BudgetStatus {
  const limits = budgetFromTurn(turn)
  const active = limits.minutes > 0 || limits.poolHours > 0
  const started = turn?.createdAt ? new Date(turn.createdAt).getTime() : NaN
  const elapsedMinutes = Number.isFinite(started) ? Math.max(0, now - started) / 60_000 : 0
  const poolHoursUsed = msToHours(turnTotalMs(turn, now))
  let reason: string | null = null
  if (limits.minutes > 0 && elapsedMinutes >= limits.minutes) {
    reason = `Task budget reached: stopped after ${limits.minutes} minute${limits.minutes === 1 ? '' : 's'}.`
  } else if (limits.poolHours > 0 && poolHoursUsed >= limits.poolHours) {
    reason = `Task budget reached: measured pool time passed ${limits.poolHours} hour${limits.poolHours === 1 ? '' : 's'}.`
  }
  if (!reason && turn?.budget?.reason) {
    // A saved stop reason from an earlier check stays on the turn.
    reason = turn.budget.reason
  }
  return {
    active,
    limited: Boolean(reason),
    reason,
    elapsedMinutes,
    poolHoursUsed,
    minutesLimit: limits.minutes,
    poolHoursLimit: limits.poolHours
  }
}

export function budgetSummary(limits: BudgetLimits): string {
  if (limits.minutes <= 0 && limits.poolHours <= 0) return 'No task budget'
  const parts: string[] = []
  if (limits.minutes > 0) parts.push(`${limits.minutes} min`)
  if (limits.poolHours > 0) parts.push(`${limits.poolHours} pool h`)
  return `Stops at ${parts.join(' or ')}`
}
