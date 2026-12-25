import { FREEBUFF_DAILY_HOURS, type FreebuffPool, type Turn, type TurnTask } from '@shared/types'
import { dayKey, msToHours } from '@shared/pool'
import type { Store } from './store'

function localDay(iso: string | undefined, fallback: string): string {
  const date = new Date(iso ?? fallback)
  return Number.isFinite(date.getTime()) ? dayKey(date) : ''
}

function taskDay(task: TurnTask, turn: Turn): string {
  return localDay(task.startedAt, turn.createdAt)
}

/**
 * Today's Freebuff pool meter.
 *
 * Freebuff does not report a readable pool usage number today, so reportedHours
 * stays null and the UI writes "not measured" for the provider reading. The
 * measuredHours value is wall time from Freebuff tasks that this app actually
 * ran today. It is never a guess.
 */
export function freebuffPoolToday(store: Store, now: Date = new Date()): FreebuffPool {
  const today = dayKey(now)
  let measuredMs = 0
  for (const meta of store.getState().chats) {
    const chat = store.getChat(meta.id)
    if (!chat) continue
    for (const turn of chat.turns) {
      for (const task of turn.tasks) {
        if (task.agent === 'freebuff' && task.durationMs && taskDay(task, turn) === today) {
          measuredMs += task.durationMs
        }
      }
      for (const round of turn.fixRounds ?? []) {
        if (round.to === 'freebuff' && round.fixDurationMs && localDay(round.startedAt, turn.createdAt) === today) {
          measuredMs += round.fixDurationMs
        }
        if (
          round.from === 'freebuff' &&
          round.verifyDurationMs &&
          localDay(round.verifyStartedAt, turn.createdAt) === today
        ) {
          measuredMs += round.verifyDurationMs
        }
      }
    }
  }
  return {
    date: today,
    limitHours: FREEBUFF_DAILY_HOURS,
    measuredHours: msToHours(measuredMs),
    reportedHours: null,
    rateLabel: null,
    rateModel: null,
    note: 'Freebuff does not report pool usage. This meter shows task time that Nucleus measured today.',
    sample: false
  }
}
