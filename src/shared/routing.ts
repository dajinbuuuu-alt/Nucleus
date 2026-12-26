import { AGENT_META, type AgentId, type TaskDifficulty, type TaskRole } from './types'

/**
 * Routing policy shared by the router and the work table. The router model still
 * reads the request and writes the tasks. This policy then hands each task to the
 * agent that fits it, so one model cannot send every job to Codex by habit.
 */
export interface RouteTaskInput {
  agent?: AgentId
  role: TaskRole
  title: string
  instructions: string
  difficulty?: TaskDifficulty
}

export interface RoutedTask extends RouteTaskInput {
  agent: AgentId
  difficulty: TaskDifficulty
  why: string
}

/** Best first. Deep thinking goes to Codex and Freebuff; light work to OpenCode and Antigravity. */
export const AFFINITY: Record<TaskRole, Record<TaskDifficulty, AgentId[]>> = {
  work: {
    deep: ['codex', 'freebuff', 'opencode', 'antigravity'],
    light: ['opencode', 'antigravity', 'codex', 'freebuff']
  },
  review: {
    deep: ['codex', 'freebuff', 'opencode', 'antigravity'],
    light: ['antigravity', 'opencode', 'codex', 'freebuff']
  },
  research: {
    deep: ['codex', 'freebuff', 'opencode', 'antigravity'],
    light: ['opencode', 'antigravity', 'codex', 'freebuff']
  }
}

export const DIFFICULTY_LABEL: Record<TaskDifficulty, string> = {
  deep: 'Deep',
  light: 'Light'
}

export function defaultDifficulty(role: TaskRole): TaskDifficulty {
  return role === 'research' ? 'light' : 'deep'
}

export function normalizeDifficulty(value: unknown, role: TaskRole): TaskDifficulty {
  return value === 'deep' || value === 'light' ? value : defaultDifficulty(role)
}

function useText(agent: AgentId, role: TaskRole, difficulty: TaskDifficulty): string {
  const name = AGENT_META[agent].name
  if (role === 'review') {
    return difficulty === 'deep'
      ? `Deep review: ${name} checks bugs, regressions and missing cases.`
      : `Light review: ${name} does a quick check of the result.`
  }
  if (role === 'research') {
    return difficulty === 'deep'
      ? `Deep research: ${name} maps the code and finds the cause.`
      : `Light research: ${name} is fast for file lookups and short summaries.`
  }
  if (difficulty === 'deep') {
    if (agent === 'freebuff') {
      return 'Deep code work: Freebuff (DeepSeek) is a strong reasoner and edits in its own worktree.'
    }
    return `Deep code work: ${name} is the strongest ready agent for hard reasoning and risky edits.`
  }
  if (agent === 'opencode') return 'Light code work: OpenCode is fast and fits small, mechanical edits.'
  if (agent === 'antigravity') return 'Light code work: Antigravity is fast and fits short, clear edits.'
  return `Light code work: ${name} takes this small edit.`
}

export interface RebalanceInput {
  readyAgents: AgentId[]
  preferredReviewer?: AgentId
  /** Agent that held the work task, so review can go to a different agent when possible. */
  workerAgent?: AgentId
}

/**
 * Give every ready agent at most one task, in the order that fits each task.
 * Tasks are handled deepest first so heavy work gets first pick of Codex/Freebuff.
 * If the model named a ready agent that fits, it keeps it. Otherwise a better fit
 * gets the task and the reason is written in plain words.
 */
export function rebalancePlan(tasks: RouteTaskInput[], input: RebalanceInput): RoutedTask[] {
  const ready = new Set(input.readyAgents)
  if (ready.size === 0 || tasks.length === 0) return []
  const normalized = tasks
    .filter((task) => task && task.title && task.instructions)
    .map((task) => ({
      ...task,
      role: task.role,
      title: task.title.trim().slice(0, 120),
      instructions: task.instructions.trim().slice(0, 6000),
      difficulty: normalizeDifficulty(task.difficulty, task.role)
    }))
    .filter((task) => task.title && task.instructions)
  // Deep tasks first, then work before review before research, keeping model order on ties.
  const order = normalized
    .map((task, index) => ({ task, index }))
    .sort((a, b) => {
      const depth = (a.task.difficulty === 'deep' ? 0 : 1) - (b.task.difficulty === 'deep' ? 0 : 1)
      if (depth !== 0) return depth
      const roleRank: Record<TaskRole, number> = { work: 0, review: 1, research: 2 }
      const rank = roleRank[a.task.role] - roleRank[b.task.role]
      if (rank !== 0) return rank
      return a.index - b.index
    })

  const used = new Set<AgentId>()
  const placed: Array<{ task: (typeof normalized)[number]; routed?: RoutedTask; index: number }> = []
  let workerAgent = input.workerAgent
  for (const { task, index } of order) {
    const prefer = [...AFFINITY[task.role][task.difficulty]]
    if (task.role === 'review' && input.preferredReviewer) {
      const preferred = input.preferredReviewer
      // The preferred reviewer goes first when it is ready and does not hold the work task.
      if (ready.has(preferred) && preferred !== workerAgent) {
        placed.push({ task, index }) // reserve below in second pass
        continue
      }
    }
    const candidates = prefer
      .filter((agent) => ready.has(agent) && !used.has(agent))
      .filter((agent) => !(task.role === 'review' && agent === workerAgent))
    const pool = candidates.length > 0 ? candidates : prefer.filter((agent) => ready.has(agent) && !used.has(agent))
    const agent = pool[0] ?? prefer.find((id) => ready.has(id) && !used.has(id))
    if (!agent) {
      placed.push({ task, index })
      continue
    }
    used.add(agent)
    if (task.role === 'work') workerAgent = agent
    placed.push({ task, index, routed: route(task, agent, { ...input, workerAgent }) })
  }

  // Preferred reviewer pass: hand a review it can take when it is ready and free.
  for (const entry of placed) {
    if (entry.routed || entry.task.role !== 'review') continue
    const preferred = input.preferredReviewer
    if (!preferred || !ready.has(preferred) || used.has(preferred) || preferred === workerAgent) continue
    used.add(preferred)
    entry.routed = route(entry.task, preferred, { ...input, workerAgent }, true)
  }

  return placed
    .filter((entry): entry is { task: (typeof normalized)[number]; routed: RoutedTask; index: number } => Boolean(entry.routed))
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.routed)
}

function route(
  task: RouteTaskInput & { difficulty: TaskDifficulty },
  agent: AgentId,
  input: RebalanceInput,
  preferredReview = false
): RoutedTask {
  let why = useText(agent, task.role, task.difficulty)
  if (task.role === 'review') {
    if (preferredReview) why = `Review: ${AGENT_META[agent].name} is your preferred reviewer and was free for this run.`
    else if (input.workerAgent && agent !== input.workerAgent) {
      why = `${why} It did not write the work, so it can check it fresh.`
    }
  }
  return {
    agent,
    role: task.role,
    title: task.title,
    instructions: task.instructions,
    difficulty: task.difficulty,
    why
  }
}

/**
 * Plain-words reason an agent that is ready got no task. Used in the work table.
 */
export function skipReasonFor(agent: AgentId, routed: RoutedTask[], totalTasks: number): string {
  const name = AGENT_META[agent].name
  if (routed.length === 0) return 'No tasks were planned for this run.'
  if (routed.length < totalTasks) return 'No task fit this agent; the other agents matched the plan better.'
  return `The router gave the ${routed.length} task${routed.length === 1 ? '' : 's'} to other agents; ${name} was not the best fit this time.`
}

/** Order to try when an agent fails or hits a usage limit. */
export function fallbackOrder(role: TaskRole, difficulty: TaskDifficulty): AgentId[] {
  return [...AFFINITY[role][difficulty]]
}

export function fallbackReason(from: AgentId, to: AgentId, cause: string): string {
  const short = cause.replace(/\s+/g, ' ').trim()
  const clipped = short.length > 160 ? `${short.slice(0, 159)}…` : short
  return `Automatic fallback: ${AGENT_META[from].name} could not finish (${clipped}). ${AGENT_META[to].name} took over this task.`
}
