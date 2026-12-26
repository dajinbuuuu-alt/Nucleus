import {
  AGENT_META,
  type AgentId,
  type AppSettings,
  type TaskRole,
  type Turn,
  type TurnTask
} from '@shared/types'
import { reviewerAgentFor, seatMeasuredMs, type SeatId } from '@shared/pool'
import { roleLabel } from './format'

export type SeatStatus = 'idle' | 'working' | 'waiting'

export interface SeatView {
  seat: SeatId
  agent?: AgentId
  name: string
  sub: string
  monogram: string
  status: SeatStatus
  task: string
  detail?: string
  /** Plain words for why the router gave this seat its task. */
  why?: string
  /** Shown when automatic fallback moved the task to this agent. */
  switchNote?: string
  /** Worktree branch for an editing agent. */
  branch?: string
  /** Part A or B when the task is half of a paired run. */
  part?: 'A' | 'B'
  /** Files or areas this part owns. */
  owns?: string[]
  hoursMs?: number
  logId?: string
  logLabel: string
  logTitle: string
}

export type HandoffKind = 'note' | 'work' | 'check' | 'fix' | 'verify'

export interface Handoff {
  id: string
  from: SeatId
  to: SeatId
  fromName: string
  toName: string
  text: string
  kind: HandoffKind
  time: number
}

function oneLine(text: string, limit = 150): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1).trimEnd()}…` : clean
}

function statusOf(state: TurnTask['state']): SeatStatus {
  if (state === 'working') return 'working'
  if (state === 'waiting' || state === 'pending') return 'waiting'
  return 'idle'
}

function taskTime(task: TurnTask, turn: Turn | undefined): number {
  const base = task.startedAt ?? turn?.createdAt
  const started = base ? new Date(base).getTime() : NaN
  if (!Number.isFinite(started)) return 0
  return started + (task.durationMs ?? 0)
}

function taskDetail(task: TurnTask, status: SeatStatus): string | undefined {
  if (status === 'waiting') return task.stateReason ?? 'Waiting for its turn.'
  if (task.state === 'done') return 'Finished this run.'
  if (task.state === 'failed' || task.state === 'skipped') return task.stateReason ?? task.error
  if (task.state === 'not_needed') return task.stateReason ?? 'No task in this run.'
  return undefined
}

export function buildSeats(turn: Turn | null, settings: AppSettings, now: number): SeatView[] {
  const preferred = settings.reviewer.agent
  const reviewerAgent = reviewerAgentFor(turn, preferred)
  const seats: SeatView[] = []

  for (const agent of ['codex', 'opencode', 'antigravity', 'freebuff'] as AgentId[]) {
    const meta = AGENT_META[agent]
    const own = turn?.tasks.find(
      (task) => task.agent === agent && task.role !== undefined && task.role !== 'review'
    )
    const other = turn?.tasks.find((task) => task.agent === agent)
    const base: SeatView = {
      seat: agent,
      agent,
      name: meta.name,
      sub: meta.command,
      monogram: meta.monogram,
      status: 'idle',
      task: turn ? 'No task in this run' : 'No run yet',
      detail: turn ? undefined : 'Send a task to seat the agents.',
      hoursMs: seatMeasuredMs(turn, agent, preferred, now),
      logId: own?.logId,
      logLabel: `${meta.name} log`,
      logTitle: own?.title ?? `${meta.name} run`
    }
    if (own) {
      const status = statusOf(own.state)
      seats.push({
        ...base,
        status,
        task: own.title ?? (status === 'working' ? 'Working on the request' : 'Task'),
        detail: taskDetail(own, status),
        why: own.routingWhy ?? (status === 'idle' && own.state !== 'done' ? own.stateReason : undefined),
        switchNote: own.switchedFrom
          ? `Switched from ${AGENT_META[own.switchedFrom].name}: ${oneLine(own.switchReason ?? 'it could not finish', 110)}`
          : undefined,
        branch: own.worktree,
        part: own.part,
        owns: own.owns,
        logId: own.logId,
        logTitle: own.title ?? `${meta.name} run`
      })
      continue
    }
    if (other?.role === 'review') {
      seats.push({
        ...base,
        task: 'Review is at the Reviewer seat',
        detail: 'This agent reviews there for this run.'
      })
      continue
    }
    if (other) {
      seats.push({
        ...base,
        task: 'No task in this run',
        detail: other.stateReason ?? other.error
      })
      continue
    }
    seats.push(base)
  }

  // Reviewer seat
  {
    const reviewTask = turn?.tasks.find((task) => task.role === 'review')
    const rounds = turn?.fixRounds ?? []
    const latest = rounds[rounds.length - 1]
    const verifying = latest?.state === 'working' && Boolean(latest.result)
    const waitingFix = latest?.state === 'working' && !latest.result
    const reviewerMeta = AGENT_META[reviewerAgent]
    const base: SeatView = {
      seat: 'reviewer',
      agent: reviewerAgent,
      name: 'Reviewer',
      sub: `${reviewerMeta.name} agent`,
      monogram: 'Rv',
      status: 'idle',
      task: turn ? 'No review in this run' : 'No run yet',
      detail: turn
        ? turn.accessMode === 'read-only'
          ? 'Review tasks run on edit tasks.'
          : undefined
        : 'Send a task to start a review.',
      hoursMs: seatMeasuredMs(turn, 'reviewer', preferred, now),
      logId: reviewTask?.logId ?? latest?.reviewLogId,
      logLabel: 'Reviewer log',
      logTitle: reviewTask?.title ?? 'Reviewer'
    }
    if (verifying && latest) {
      seats.push({
        ...base,
        status: 'working',
        task: `Verify fix round ${latest.round}`,
        detail: `Checking ${AGENT_META[latest.to].name}'s fix.`,
        logId: latest.reviewLogId ?? reviewTask?.logId,
        logTitle: `Verify fix round ${latest.round}`
      })
    } else if (waitingFix && latest) {
      seats.push({
        ...base,
        status: 'waiting',
        task: `Fix round ${latest.round}`,
        detail: `Waiting for ${AGENT_META[latest.to].name} to finish the fix.`,
        logId: latest.reviewLogId ?? reviewTask?.logId,
        logTitle: `Fix round ${latest.round}`
      })
    } else if (reviewTask) {
      const status = statusOf(reviewTask.state)
      seats.push({
        ...base,
        status,
        task: reviewTask.title ?? 'Review the work',
        detail:
          status === 'working'
            ? 'Reviewing the work and changed files.'
            : taskDetail(reviewTask, status),
        why: reviewTask.routingWhy,
        switchNote: reviewTask.switchedFrom
          ? `Switched from ${AGENT_META[reviewTask.switchedFrom].name}: ${oneLine(reviewTask.switchReason ?? 'it could not finish', 110)}`
          : undefined,
        logId: reviewTask.logId ?? latest?.reviewLogId,
        logTitle: reviewTask.title ?? 'Review'
      })
    } else if (latest?.reviewLogId) {
      seats.push({
        ...base,
        task: `Fix round ${latest.round} verified`,
        detail: 'Review finished for this run.'
      })
    } else {
      seats.push(base)
    }
  }

  // Local checker seat
  {
    const checker = turn?.checker
    const pendingCheck =
      Boolean(turn) &&
      turn!.accessMode === 'edit' &&
      turn!.phase === 'running' &&
      !checker &&
      turn!.tasks.some((task) => task.role === 'work' && (task.state === 'working' || task.state === 'waiting'))
    const base: SeatView = {
      seat: 'checker',
      name: 'Local checker',
      sub: checker?.model || settings.checker.model || 'No local model',
      monogram: 'Lc',
      status: pendingCheck ? 'waiting' : 'idle',
      task: pendingCheck ? 'Local check' : turn ? 'No local check in this run' : 'No run yet',
      why: 'Small checks: a local 8B model runs the project scripts and a short sanity review. No pool hours.',
      detail: pendingCheck
        ? 'Runs after the work task.'
        : turn && turn.accessMode === 'edit' && turn.status === 'running'
          ? 'Waiting for work to finish.'
          : undefined,
      hoursMs: seatMeasuredMs(turn, 'checker', preferred, now),
      logId: checker?.logId,
      logLabel: 'Local checker log',
      logTitle: 'Local check'
    }
    if (!checker) {
      seats.push(base)
    } else if (checker.state === 'working') {
      seats.push({
        ...base,
        status: 'working',
        task: 'Run local checks',
        detail: checker.note ?? 'Running project scripts, then a short sanity review.'
      })
    } else if (checker.state === 'done') {
      const passed = checker.commands.filter((command) => command.code === 0).length
      const count = checker.commands.length
      seats.push({
        ...base,
        status: 'idle',
        task: 'Local check finished',
        detail: checker.note
          ? oneLine(checker.note, 120)
          : count > 0
            ? `${passed} of ${count} scripts passed.`
            : 'Short sanity review is ready.',
        logId: checker.logId
      })
    } else if (checker.state === 'failed') {
      seats.push({
        ...base,
        status: 'idle',
        task: 'Local check failed',
        detail: oneLine(checker.note ?? 'The local checker could not finish.'),
        logId: checker.logId
      })
    } else {
      seats.push({
        ...base,
        status: 'idle',
        task: 'Local check skipped',
        detail: oneLine(checker.note ?? 'Skipped for this run.'),
        logId: checker.logId
      })
    }
  }

  return seats
}

export function seatForParty(party: string, turn: Turn, preferred: AgentId): SeatId | null {
  if (party === 'checker') return 'checker'
  if (party === 'reviewer') return 'reviewer'
  const value = party.trim().toLowerCase()
  const agent = (['codex', 'opencode', 'antigravity', 'freebuff'] as AgentId[]).find(
    (id) => id === value || AGENT_META[id].name.toLowerCase() === value
  )
  if (!agent) return null
  const reviewTask = turn.tasks.find((task) => task.role === 'review' && task.agent === agent)
  if (reviewTask) return 'reviewer'
  return agent
}

function seatLabel(seat: SeatId, turn: Turn, preferred: AgentId): string {
  if (seat === 'reviewer') return `Reviewer · ${AGENT_META[reviewerAgentFor(turn, preferred)].name}`
  if (seat === 'checker') return 'Local checker'
  return AGENT_META[seat].name
}

function workSeat(agent: AgentId, turn: Turn, preferred: AgentId): SeatId {
  const task = turn.tasks.find((item) => item.agent === agent)
  return task?.role === 'review' ? 'reviewer' : agent
}

/**
 * Cards that pass between seats: agent messages first, then fix/verify, task,
 * and local-check handoffs when no message already covers the same step.
 */
export function deriveHandoffs(turn: Turn | null, preferred: AgentId): Handoff[] {
  if (!turn) return []
  const cards: Array<Handoff & { order: number }> = []
  let order = 0
  const push = (card: Omit<Handoff, 'fromName' | 'toName' | 'time'> & { time?: string }): void => {
    if (card.from === card.to) return
    const time = card.time ? new Date(card.time).getTime() : NaN
    cards.push({
      ...card,
      fromName: seatLabel(card.from, turn, preferred),
      toName: seatLabel(card.to, turn, preferred),
      time: Number.isFinite(time) ? time : 0,
      order: order++
    })
  }
  const hasRoute = (from: SeatId, to: SeatId, kind?: HandoffKind): boolean =>
    cards.some((card) => card.from === from && card.to === to && (!kind || card.kind === kind))

  for (const message of turn.messages ?? []) {
    const from = seatForParty(message.from, turn, preferred)
    const to = seatForParty(message.to, turn, preferred)
    if (!from || !to || from === to) continue
    const kind: HandoffKind = /^fix round/i.test(message.text)
      ? 'fix'
      : /^local check/i.test(message.text)
        ? 'check'
        : /^verify/i.test(message.text)
          ? 'verify'
          : 'note'
    push({
      id: `msg-${message.id}`,
      from,
      to,
      text: oneLine(message.text, 180),
      kind,
      time: message.createdAt
    })
  }

  const work = turn.tasks.find((task) => task.role === 'work')
  const reviewTask = turn.tasks.find((task) => task.role === 'review')
  const researchDone = turn.tasks.filter((task) => task.role === 'research' && task.state === 'done')
  const workSeatForTask = (task: TurnTask): SeatId => workSeat(task.agent, turn, preferred)

  for (const research of researchDone) {
    const from = workSeatForTask(research)
    if (work) {
      const to = workSeatForTask(work)
      if (!hasRoute(from, to, 'note') && !hasRoute(from, to, 'work')) {
        push({
          id: `research-${research.agent}`,
          from,
          to,
          text: oneLine(`Research notes ready: ${research.title ?? 'findings for the next step'}`),
          kind: 'note',
          time: research.startedAt ?? turn.createdAt
        })
      }
    } else if (reviewTask) {
      const to = seatForParty(reviewTask.agent, turn, preferred) ?? 'reviewer'
      if (!hasRoute(from, to, 'note') && !hasRoute(from, to, 'work')) {
        push({
          id: `research-review-${research.agent}`,
          from,
          to,
          text: oneLine(`Research notes ready for review: ${research.title ?? 'findings'}`),
          kind: 'note',
          time: research.startedAt ?? turn.createdAt
        })
      }
    }
  }

  if (work && work.state === 'done' && (reviewTask || (turn.fixRounds ?? []).length > 0)) {
    const from = workSeatForTask(work)
    if (!hasRoute(from, 'reviewer', 'work') && !hasRoute(from, 'reviewer', 'note')) {
      push({
        id: `work-${work.agent}`,
        from,
        to: 'reviewer',
        text: oneLine(`Work ready for review: ${work.title ?? 'changes are in the project'}`),
        kind: 'work',
        time: new Date(taskTime(work, turn)).toISOString()
      })
    }
  }

  for (const round of turn.fixRounds ?? []) {
    const workerSeat: SeatId = round.to
    const hasFixCard = cards.some(
      (card) => card.kind === 'fix' && card.text.toLowerCase().startsWith(`fix round ${round.round}`.toLowerCase())
    )
    if (!hasFixCard) {
      push({
        id: `fix-${round.round}`,
        from: 'reviewer',
        to: workerSeat,
        text: oneLine(`Fix round ${round.round}: ${round.instructions}`),
        kind: 'fix',
        time: round.startedAt ?? turn.createdAt
      })
    }
    const verifyStarted =
      round.verifyStartedAt ??
      (round.startedAt && round.fixDurationMs !== undefined
        ? new Date(new Date(round.startedAt).getTime() + round.fixDurationMs).toISOString()
        : undefined)
    if (round.reviewNote || round.reviewLogId || verifyStarted || round.state === 'done') {
      push({
        id: `verify-${round.round}`,
        from: workerSeat,
        to: 'reviewer',
        text: oneLine(
          round.reviewNote
            ? `Verified fix round ${round.round}: ${round.reviewNote}`
            : `Verify fix round ${round.round}`
        ),
        kind: 'verify',
        time: verifyStarted ?? round.startedAt ?? turn.createdAt
      })
    }
  }

  const checker = turn.checker
  if (checker && checker.state !== 'skipped') {
    const worker = work ? workSeatForTask(work) : researchDone.length > 0 ? workSeatForTask(researchDone[researchDone.length - 1]) : null
    if (worker) {
      push({
        id: 'check-start',
        from: worker,
        to: 'checker',
        text: 'Run local checks: typecheck, lint, test and build',
        kind: 'check',
        time: checker.startedAt ?? turn.createdAt
      })
    }
    if (checker.state === 'done' || checker.output) {
      const checkerEnd = checker.startedAt
        ? new Date(new Date(checker.startedAt).getTime() + (checker.durationMs ?? 0)).toISOString()
        : turn.createdAt
      push({
        id: 'check-done',
        from: 'checker',
        to: 'reviewer',
        text: 'Check results and short sanity review ready',
        kind: 'check',
        time: checkerEnd
      })
    }
  }

  cards.sort((a, b) => a.time - b.time || a.order - b.order)
  return cards.slice(-30).map(({ order: _order, ...card }) => card)
}

export function roleText(role: TaskRole | undefined): string {
  return roleLabel(role)
}
