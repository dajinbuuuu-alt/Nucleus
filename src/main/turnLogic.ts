import {
  AGENT_IDS,
  AGENT_META,
  type AccessMode,
  type AgentCheck,
  type AgentId,
  type TaskRole,
  type Turn,
  type TurnTask
} from '@shared/types'
import type { PlanTask, RoutePlan } from './router'
import { coordinationProtocol } from './coordination'

/** Build the four agent rows before routing: skipped, turned off, or ready for the router. */
export function initialTasks(checks: AgentCheck[], enabledAgents: AgentId[]): TurnTask[] {
  const enabled = new Set(enabledAgents)
  return AGENT_IDS.map((agent) => {
    const check = checks.find((entry) => entry.agent === agent)
    const base: TurnTask = { agent, state: 'skipped', output: '' }
    if (!check || !check.available) {
      return {
        ...base,
        state: 'skipped',
        stateReason: check?.skipReason ?? 'This agent was not checked.',
        usageAtStart: check?.usage
      }
    }
    if (!enabled.has(agent)) {
      return { ...base, state: 'not_needed', stateReason: 'Turned off in the agent picker.' }
    }
    return { ...base, state: 'pending', stateReason: 'Ready for the router.', usageAtStart: check.usage }
  })
}

/** Apply the router's plan to the rows. Only pending (ready and enabled) agents can receive work. */
export function applyPlan(tasks: TurnTask[], plan: RoutePlan): TurnTask[] {
  const assigned = new Map<AgentId, PlanTask>(plan.tasks.map((task) => [task.agent, task]))
  return tasks.map((task) => {
    if (task.state !== 'pending') return task
    const planned = assigned.get(task.agent)
    if (!planned) {
      return {
        ...task,
        state: 'not_needed',
        stateReason: 'The router did not assign work to this agent.'
      }
    }
    return {
      ...task,
      role: planned.role,
      title: planned.title,
      instructions: planned.instructions,
      difficulty: planned.difficulty,
      routingWhy: planned.why,
      state: 'waiting',
      stateReason: 'Waiting for its turn.'
    }
  })
}

/**
 * Move the first review task to the preferred reviewer when that agent can run and
 * is not already busy with another role. If the preferred reviewer cannot run, the
 * router's review assignment stays as it is.
 */
export function applyReviewerPreference(tasks: TurnTask[], reviewer: AgentId): TurnTask[] {
  const plannedReview = tasks.find((task) => task.state === 'waiting' && task.role === 'review')
  if (!plannedReview || plannedReview.agent === reviewer) return tasks
  const row = tasks.find((task) => task.agent === reviewer)
  const eligible =
    row &&
    (row.state === 'pending' ||
      (row.state === 'not_needed' && row.stateReason === 'The router did not assign work to this agent.'))
  if (!row || !eligible) return tasks
  return tasks.map((task) => {
    if (task.agent === reviewer) {
      return {
        ...task,
        role: 'review',
        title: plannedReview.title,
        instructions: plannedReview.instructions,
        difficulty: plannedReview.difficulty,
        routingWhy: `Review: ${AGENT_META[reviewer].name} is your preferred reviewer and was free for this run.`,
        state: 'waiting',
        stateReason: 'Waiting for its turn.'
      }
    }
    if (task.agent === plannedReview.agent) {
      return {
        ...task,
        role: undefined,
        title: undefined,
        instructions: undefined,
        state: 'not_needed',
        stateReason: `The preferred reviewer (${AGENT_META[reviewer].name}) will do the review.`
      }
    }
    return task
  })
}

export function taskStateFor(turn: Turn, agent: AgentId): TurnTask | undefined {
  return turn.tasks.find((task) => task.agent === agent)
}

function roleInstructions(role: TaskRole, accessMode: AccessMode): string {
  if (role === 'work' && accessMode === 'edit') {
    return [
      'Your role is WORK. You may edit files inside the project folder and run project checks or tests.',
      'Make the requested changes directly. Do not touch files outside the project folder.',
      'Another agent may review your result after you finish, so leave clear notes about what changed.'
    ].join('\n')
  }
  if (role === 'review') {
    return [
      'Your role is REVIEW. Do not edit files or run commands that change the project.',
      'Check the work described below against the user request. Look for bugs, missing cases and regressions.',
      'Report concrete findings with file names or commands. If nothing is wrong, say what you checked.'
    ].join('\n')
  }
  return [
    'Your role is RESEARCH. Do not edit files or run commands that change the project.',
    'Inspect the codebase and return a clear, useful answer for the user or for the agent that will do the work.',
    'Use file names and short code references so the result is easy to act on.'
  ].join('\n')
}

export interface WorkerPromptInput {
  agent: AgentId
  role: TaskRole
  title: string
  instructions: string
  message: string
  projectName: string
  projectPath: string
  accessMode: AccessMode
  planSummary: string
  /** Plain-text brief of what the user really wants, from the intent step. */
  brief?: string
  team: Array<{ agent: AgentId; role: TaskRole; title: string }>
  history: string
  /** Short digest of the shared board, other agents' findings, files and messages. */
  digest?: string
  reviewNotes?: string
  /** Skill text the agent should use for this task, when it has skills switched on. */
  skills?: string
  /** Worktree folder and branch for an editing agent. */
  worktreeNote?: string
  /** Part A or B when this task is one half of a paired run. */
  part?: { label: 'A' | 'B'; owns: string[] }
}

/** The full prompt for one worker. Each task is self-contained; agents do not share a chat. */
export function buildWorkerPrompt(input: WorkerPromptInput): string {
  const name = AGENT_META[input.agent].name
  const team = input.team
    .map((item) => `- ${AGENT_META[item.agent].name} (${item.role}): ${item.title}`)
    .join('\n')
  const access =
    input.accessMode === 'edit'
      ? 'Edit mode. Work tasks may change files in the project. Research and review tasks must stay read-only.'
      : 'Read-only mode. No agent may change files in this project.'
  return [
    `You are ${name}, one coding agent in a team coordinated by Nucleus.`,
    '',
    `Project: ${input.projectName}`,
    `Folder: ${input.projectPath}`,
    `Access: ${access}`,
    ...(input.worktreeNote ? [input.worktreeNote] : []),
    '',
    `Overall plan: ${input.planSummary}`,
    'Team:',
    team || '- Only you are assigned.',
    '',
    ...(input.digest ? ['Shared team digest (task board, findings, files and messages):', input.digest, ''] : []),
    ...(input.brief
      ? ['Intent brief (what the user really wants; aim all work at this):', input.brief, '']
      : []),
    ...(input.part
      ? [
          `You work on PART ${input.part.label} of this task, at the same time as one other agent.`,
          `Part ${input.part.label} owns: ${input.part.owns.join(', ')}`,
          `Change only the files or areas that Part ${input.part.label} owns. Do not edit the other part.`,
          ''
        ]
      : []),
    `Your task: ${input.title}`,
    `Your role: ${input.role.toUpperCase()}`,
    '',
    'Task instructions:',
    input.instructions,
    '',
    roleInstructions(input.role, input.accessMode),
    '',
    'Working rules:',
    '- Work only inside the project folder. Do not revert or overwrite another agent\'s work without a clear reason.',
    ...(input.part
      ? ['- Another agent works on the other part at the same time in its own Git worktree. Stay inside your part\'s files and areas.']
      : ['- Work tasks run one at a time in the same folder. Research tasks run first, then work, then review.']),
    '- Read the shared notes board in the digest before you start. Do not repeat a note that is already on the board.',
    '- Do not ask the user questions; make a reasonable choice and state it in your report.',
    '- Do not print secrets, tokens or API keys.',
    '- End with a concise report: what you found or changed, which files matter, what you ran to check it, and anything still open.',
    ...(input.reviewNotes ? ['', 'Work already completed by the team (use this for your review):', input.reviewNotes] : []),
    ...(input.skills ? ['', input.skills] : []),
    '',
    input.history ? `Earlier in this chat:\n${input.history}\n` : '',
    'Original user request:',
    input.message,
    '',
    coordinationProtocol(input.agent, input.role, input.accessMode)
  ].join('\n')
}

/** A compact view of earlier turns to give one-shot agents continuity inside a chat. */
export function buildHistory(turns: Turn[], currentTurnId: string, maxChars: number): string {
  const previous = turns.filter((turn) => turn.id !== currentTurnId && turn.status === 'done').slice(-2)
  if (previous.length === 0) return ''
  const blocks: string[] = []
  for (const turn of previous) {
    const lines = [`User: ${turn.userMessage.replace(/\s+/g, ' ').trim().slice(0, 600)}`]
    for (const task of turn.tasks) {
      if (task.state !== 'done' || !task.output.trim()) continue
      const role = task.role ? ` ${task.role}` : ''
      lines.push(
        `${AGENT_META[task.agent].name}${role}: ${task.title ?? 'Task'}\n${task.output.trim().slice(0, 900)}`
      )
    }
    blocks.push(lines.join('\n'))
  }
  const joined = blocks.join('\n\n')
  return joined.length > maxChars ? `…${joined.slice(-maxChars)}` : joined
}

export function chatTitleFromMessage(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim()
  if (clean.length <= 56) return clean || 'New chat'
  return `${clean.slice(0, 56).trimEnd()}…`
}
