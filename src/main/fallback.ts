import { AGENT_IDS, type AgentId, type TurnTask } from '@shared/types'
import { fallbackOrder, type RoutedTask } from '@shared/routing'
import type { AgentCheck } from '@shared/types'

/**
 * Automatic fallback: when an agent fails or hits a limit, the next best ready
 * agent that has no task in this run takes the task. The failed agent keeps its
 * row with the reason, so the work table shows the switch.
 */
export interface FallbackChoice {
  task: TurnTask
  /** The row in turn.tasks that should become the new task. */
  rowIndex: number
}

export function pickFallback(
  failed: Pick<TurnTask, 'agent' | 'role' | 'difficulty'>,
  tasks: TurnTask[],
  checks: AgentCheck[],
  routed: RoutedTask[],
  preferredReviewer?: AgentId
): FallbackChoice | null {
  if (!failed.role) return null
  const order = fallbackOrder(failed.role, failed.difficulty ?? 'deep')
  const candidates = order.filter((agent) => agent !== failed.agent)
  if (failed.role === 'review' && preferredReviewer && !candidates.includes(preferredReviewer)) {
    candidates.unshift(preferredReviewer)
  }
  const workAgent = routed.find((task) => task.role === 'work')?.agent
  const ordered =
    failed.role === 'review' && workAgent
      ? [...candidates.filter((agent) => agent !== workAgent), ...candidates.filter((agent) => agent === workAgent)]
      : candidates
  for (const agent of ordered) {
    const check = checks.find((entry) => entry.agent === agent)
    if (!check?.available || !check.executable) continue
    const rowIndex = tasks.findIndex((task) => task.agent === agent)
    if (rowIndex < 0) continue
    const row = tasks[rowIndex]
    // The agent must be free: no assigned task and not already used by a fallback.
    if (row.role || row.switchedFrom || row.state === 'working' || row.state === 'done') continue
    const planned = routed.find((task) => task.agent === agent)
    if (planned) continue
    return { task: row, rowIndex }
  }
  return null
}

export function allAgentIds(): readonly AgentId[] {
  return AGENT_IDS
}
