import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  AGENT_IDS,
  AGENT_META,
  type AgentCheck,
  type AgentId,
  type BriefResponse,
  type ChatDetail,
  type ChatMeta,
  type FixRound,
  type RunEvent,
  type SendInput,
  type SendResult,
  type Turn,
  type TurnTask,
  type TurnWorktree,
  type UsageInfo
} from '@shared/types'
import { budgetFromTurn, budgetStatus } from '@shared/budget'
import { applyTurnOptions, normalizeTurnOptions } from '@shared/runOptions'
import { answerBrief, applyBriefEdit, briefForPrompt, depthForEffort } from '@shared/intent'
import { fallbackReason, fallbackOrder, normalizeDifficulty } from '@shared/routing'
import { ADAPTERS } from './agents'
import { AgentRunError } from './agents/types'
import { formatDuration } from './agents/run'
import { shortError } from './agents/parsers'
import { missingExecutableMessage } from './process'
import { detectProjectChecks, buildCheckerPrompt, runProjectChecks, askLocalModel } from './checker'
import {
  applyBoardNotes,
  buildDigest,
  findingFromReport,
  initialBoard,
  makeMessage,
  markBoardTask,
  parseCoordination,
  type ParsedCoordination
} from './coordination'
import { checkAgent } from './detect'
import { pickFallback } from './fallback'
import { pairOutcome, pickPair, runPairJobs, type PairPlan } from './pairing'
import { listProjectFiles, splitTask } from './split'
import { gitInfo } from './git'
import { planIntent, planIntentSafely } from './intent'
import { RunLog } from './log'
import { cleanNoteLine } from './notes'
import { modelForTask } from './models'
import { createPlan, RouterError, routerLabel } from './router'
import { loadSkillsForAgent, skillsPromptBlock } from './skills'
import type { Store } from './store'
import {
  canUseWorktrees,
  commitWorktree,
  createWorktree,
  MergeConflictError,
  mergeWorktreesForPair
} from './worktrees'
import {
  applyPlan,
  applyReviewerPreference,
  buildHistory,
  buildWorkerPrompt,
  chatTitleFromMessage,
  initialTasks
} from './turnLogic'

const RUN_TIMEOUT_MS = 60 * 60_000
const STREAM_EMIT_MS = 70
const MAX_FIX_ROUNDS = 2
/** How long the brief card waits for an edit before the run starts on its own. */
const BRIEF_GRACE_MS = 3000

interface PendingBrief {
  graceMs: number
  held: boolean
  timer?: NodeJS.Timeout
  arm: () => void
  resolve: (response: BriefResponse) => void
}

interface ActiveRun {
  controller: AbortController
  chat: ChatDetail
  turn: Turn
  folderKey: string
}

function folderKey(folder: string): string {
  return path.resolve(folder).replace(/[\\/]+$/, '').toLowerCase()
}

function failedCheck(agent: AgentId, error: unknown): AgentCheck {
  const message = error instanceof Error ? error.message : String(error)
  const usage: UsageInfo = {
    readable: false,
    summary: 'The check did not finish.',
    windows: [],
    source: AGENT_META[agent].name
  }
  return {
    agent,
    installed: false,
    signedIn: null,
    authNote: 'Check did not finish.',
    usage,
    available: false,
    skipKind: 'check_failed',
    skipReason: `Could not check ${AGENT_META[agent].name}: ${shortError(message, 200)}`
  }
}

export class Runner {
  private readonly active = new Map<string, ActiveRun>()
  private readonly pendingBriefs = new Map<string, PendingBrief>()
  private readonly check: (agent: AgentId, settings: ReturnType<Store['getSettings']>) => Promise<AgentCheck>

  constructor(
    private readonly store: Store,
    private readonly emit: (event: RunEvent) => void,
    check: (agent: AgentId, settings: ReturnType<Store['getSettings']>) => Promise<AgentCheck> = checkAgent
  ) {
    this.check = check
  }

  isBusy(): boolean {
    return this.active.size > 0
  }

  activeTurnFor(chatId: string): Turn | null {
    for (const run of this.active.values()) {
      if (run.chat.id === chatId) return structuredClone(run.turn)
    }
    return null
  }

  activeInfos(): Array<{ chatId: string; turnId: string; projectId: string }> {
    return [...this.active.values()].map((run) => ({
      chatId: run.chat.id,
      turnId: run.turn.id,
      projectId: run.chat.projectId
    }))
  }

  isFolderBusy(folder: string): boolean {
    const key = folderKey(folder)
    for (const run of this.active.values()) if (run.folderKey === key) return true
    return false
  }

  cancel(turnId: string): void {
    this.active.get(turnId)?.controller.abort()
  }

  /** Dajin edited the brief, answered the one question, or told the run to go now. */
  resolveBrief(turnId: string, response: BriefResponse): Turn {
    const run = this.active.get(turnId)
    if (!run) throw new Error('This run is no longer waiting for a brief.')
    const pending = this.pendingBriefs.get(turnId)
    if (!pending) throw new Error('This run is not waiting for the brief right now.')
    pending.resolve(response)
    return structuredClone(run.turn)
  }

  /** Hold the auto-start while Dajin edits the brief. Release restarts the short wait. */
  holdBrief(turnId: string, held: boolean): void {
    const pending = this.pendingBriefs.get(turnId)
    if (!pending) return
    pending.held = held
    if (held) {
      if (pending.timer) {
        clearTimeout(pending.timer)
        pending.timer = undefined
      }
    } else {
      pending.arm()
    }
  }

  /** Wait for Dajin's answer or edit. With graceMs > 0 the run goes on by itself after the wait. */
  private waitBrief(turnId: string, graceMs: number): Promise<BriefResponse> {
    return new Promise((resolve) => {
      const signal = this.active.get(turnId)?.controller.signal
      if (signal?.aborted) {
        resolve({ action: 'run' })
        return
      }
      let settled = false
      const onAbort = (): void => entry.resolve({ action: 'run' })
      const entry: PendingBrief = {
        graceMs,
        held: false,
        arm: () => {
          if (entry.timer) {
            clearTimeout(entry.timer)
            entry.timer = undefined
          }
          if (settled || entry.held || entry.graceMs <= 0) return
          entry.timer = setTimeout(() => {
            if (!settled && this.pendingBriefs.get(turnId) === entry) entry.resolve({ action: 'run' })
          }, entry.graceMs)
          entry.timer.unref?.()
        },
        resolve: (response: BriefResponse) => {
          if (settled) return
          settled = true
          if (entry.timer) {
            clearTimeout(entry.timer)
            entry.timer = undefined
          }
          if (this.pendingBriefs.get(turnId) === entry) this.pendingBriefs.delete(turnId)
          signal?.removeEventListener('abort', onAbort)
          resolve(response)
        }
      }
      this.pendingBriefs.set(turnId, entry)
      entry.arm()
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
    })
  }

  cancelAll(): void {
    for (const run of this.active.values()) run.controller.abort()
  }

  start(input: SendInput): SendResult {
    const message = input.message.trim()
    if (!message) throw new Error('Type a message first.')
    if (message.length > 50_000) throw new Error('This message is too long. Keep it under 50,000 characters.')
    if (input.accessMode !== 'read-only' && input.accessMode !== 'edit') throw new Error('Unknown access mode.')
    const chat = this.store.getChat(input.chatId)
    if (!chat) throw new Error('Chat not found.')
    const project = this.store.getProject(chat.projectId)
    if (!project) throw new Error('Project not found.')
    try {
      if (!fs.statSync(project.path).isDirectory()) throw new Error('not a folder')
    } catch {
      throw new Error(`The project folder is missing: ${project.path}. Use Locate folder to point this project at it again.`)
    }
    const key = folderKey(project.path)
    if (this.isFolderBusy(project.path)) {
      throw new Error('A run is already active in this folder. Wait for it to finish or stop it first. Runs in other folders can continue at the same time.')
    }

    const stamp = new Date().toISOString()
    const turn: Turn = {
      id: crypto.randomUUID(),
      chatId: chat.id,
      userMessage: message,
      createdAt: stamp,
      accessMode: input.accessMode,
      phase: 'checking',
      status: 'running',
      checks: [],
      tasks: [],
      board: [],
      messages: [],
      findings: [],
      fixRounds: []
    }
    chat.turns.push(turn)
    chat.updatedAt = stamp
    if (chat.title === 'New chat') chat.title = chatTitleFromMessage(message)
    this.store.saveChat(chat)

    const options = normalizeTurnOptions(input.options)
    if (options.effort || Object.keys(options.providers).length > 0 || options.budgetMinutes > 0 || options.budgetPoolHours > 0) {
      turn.options = options
    }
    if (options.budgetMinutes > 0 || options.budgetPoolHours > 0) {
      turn.budget = { minutes: options.budgetMinutes, poolHours: options.budgetPoolHours }
    }
    turn.worktrees = []

    const controller = new AbortController()
    this.active.set(turn.id, { controller, chat, turn, folderKey: key })
    // Return the ids first so the window can attach to the event stream.
    setTimeout(() => {
      void this.execute(turn.id)
    }, 0)
    return { turnId: turn.id, chatId: chat.id, projectId: chat.projectId }
  }

  private async execute(turnId: string): Promise<void> {
    const run = this.active.get(turnId)
    if (!run) return
    const { chat, turn, controller } = run
    const store = this.store
    const baseSettings = store.getSettings()
    const settings = applyTurnOptions(baseSettings, turn.options)
    const project = store.getProject(chat.projectId)
    if (!project) {
      this.active.delete(turnId)
      return
    }

    turn.board ??= []
    turn.messages ??= []
    turn.findings ??= []
    turn.fixRounds ??= []

    let emitTimer: NodeJS.Timeout | null = null
    const snapshot = (): Turn => structuredClone(turn)
    const publishNow = (): void => {
      if (emitTimer) {
        clearTimeout(emitTimer)
        emitTimer = null
      }
      this.emit({ type: 'turn', chatId: chat.id, turn: snapshot() })
    }
    const publishSoon = (): void => {
      if (emitTimer) return
      emitTimer = setTimeout(() => {
        emitTimer = null
        this.emit({ type: 'turn', chatId: chat.id, turn: snapshot() })
      }, STREAM_EMIT_MS)
    }
    const checkpoint = (): void => {
      chat.updatedAt = new Date().toISOString()
      store.saveChat(chat)
      publishNow()
    }
    const history = buildHistory(chat.turns, turn.id, 3200)
    const routerHistory = buildHistory(chat.turns, turn.id, 1400)
    let changedFiles: string[] = []
    let latestFix: { reviewer: AgentId; fix: string } | null = null
    let budgetStopReason: string | null = null
    let budgetTimer: NodeJS.Timeout | null = null
    const checkBudget = (): boolean => {
      if (budgetStopReason) return true
      const limits = budgetFromTurn(turn)
      if (limits.minutes <= 0 && limits.poolHours <= 0) return false
      const status = budgetStatus(turn, Date.now())
      if (!status.limited || !status.reason) return false
      budgetStopReason = status.reason
      turn.budget = {
        minutes: limits.minutes,
        poolHours: limits.poolHours,
        stoppedAt: new Date().toISOString(),
        reason: status.reason
      }
      publishNow()
      controller.abort()
      return true
    }

    const skillPromptFor = (agent: AgentId): string =>
      skillsPromptBlock(loadSkillsForAgent(store.dir, store.getSkills(), agent))

    const worktreeFor = (task: Pick<TurnTask, 'agent' | 'worktree'>): TurnWorktree | undefined =>
      task.worktree ? turn.worktrees?.find((tree) => tree.agent === task.agent && tree.branch === task.worktree) : undefined

    /** Commit one agent work task to its own branch and record the changed files. */
    const settleWorktree = async (task: TurnTask, ok: boolean): Promise<TurnWorktree | null> => {
      if (!task.worktree || !task.worktreePath || !turn.worktrees) return null
      const index = turn.worktrees.findIndex((tree) => tree.branch === task.worktree)
      if (index < 0) return null
      const kind = ok ? 'work' : 'partial work'
      const message = `Nucleus: ${AGENT_META[task.agent].name} ${kind} for turn ${turn.id.slice(0, 8)} - ${(task.title ?? 'task').slice(0, 80)}`
      try {
        let updated = await commitWorktree(turn.worktrees[index], message)
        if (!ok && updated.state === 'done') {
          updated = {
            ...updated,
            state: 'failed',
            note: `${task.stateReason ?? 'The agent did not finish.'} Partial edits are saved on the branch.'`
          }
        }
        turn.worktrees[index] = updated
        if (updated.files.length > 0) {
          for (const file of updated.files) if (!changedFiles.includes(file)) changedFiles.push(file)
        }
        return updated
      } catch (error) {
        turn.worktrees[index] = {
          ...turn.worktrees[index],
          state: 'failed',
          note: `Could not save the agent branch: ${shortError(error instanceof Error ? error.message : String(error))}`
        }
        return turn.worktrees[index]
      }
    }

    const safeCheck = async (agent: AgentId): Promise<AgentCheck> => {
      try {
        return await this.check(agent, settings)
      } catch (error) {
        return failedCheck(agent, error)
      }
    }

    const refreshChangedFiles = async (): Promise<string[]> => {
      const info = await gitInfo(project.path)
      changedFiles = info.isRepo ? info.files.map((file) => file.path) : []
      return changedFiles
    }

    const currentDigest = (forAgent: AgentId): string =>
      buildDigest({
        tasks: turn.tasks,
        board: turn.board ?? [],
        findings: turn.findings ?? [],
        messages: turn.messages ?? [],
        changedFiles,
        forAgent,
        projectId: project.id,
        notes: store.getProjectNotes(project.id)
      })

    const recordMessages = (from: AgentId | 'checker', parsed: ParsedCoordination): void => {
      for (const message of parsed.messages) {
        turn.messages!.push(makeMessage(from, message.to, message.text))
      }
    }

    const recordNotes = (task: TurnTask, parsed: ParsedCoordination): void => {
      let changed = false
      for (const text of parsed.notes) {
        if (store.addNote(project.id, { agent: task.agent, text })) changed = true
      }
      if (task.role === 'review') {
        for (const text of parsed.faults) {
          if (store.addNote(project.id, { agent: task.agent, text, pinned: true, pinnedBy: task.agent })) changed = true
        }
        // A fix request is a fault the reviewer found. Pin it when no explicit FAULT line was written.
        if (parsed.fixRequest && parsed.faults.length === 0) {
          const fixLine = cleanNoteLine(parsed.fixRequest)
          if (fixLine) {
            const text = /^fault:/i.test(fixLine) ? fixLine : `Fault: ${fixLine}`
            if (store.addNote(project.id, { agent: task.agent, text, pinned: true, pinnedBy: task.agent })) changed = true
          }
        }
      }
      if (changed) this.emit({ type: 'notes', projectId: project.id, notes: store.getProjectNotes(project.id) })
    }

    interface AttemptResult {
      ok: boolean
      output: string
      cleanOutput: string
      parsed: ParsedCoordination
      logId: string
      durationMs: number
    }

    /**
     * Run one CLI attempt for a task. Logs, streaming, error mapping and the
     * optional model/effort flags are handled in one place. `label` keeps fix
     * and verification attempts from overwriting the main task log.
     */
    const runAttempt = async (
      task: TurnTask,
      prompt: string,
      label: string,
      logTitle: string
    ): Promise<AttemptResult> => {
      const check = turn.checks.find((entry) => entry.agent === task.agent)
      const logId = `${turn.id}__${task.agent}${label ? `__${label}` : ''}`
      task.logId = logId
      const role = task.role ?? 'research'
      const slot = modelForTask(settings, task.agent, role)
      task.model = slot.model || undefined
      task.effort = slot.effort || undefined
      const worktree = worktreeFor(task)
      const cwd = worktree?.path ?? project.path
      const log = new RunLog(
        store.logPath(logId),
        [
          'Nucleus agent log',
          `agent: ${AGENT_META[task.agent].name} (${task.agent})`,
          `role: ${role}`,
          `task: ${logTitle}`,
          `model: ${slot.model || '(CLI default)'}`,
          `effort: ${slot.effort || '(CLI default)'}`,
          `project: ${cwd}`,
          ...(worktree ? [`worktree branch: ${worktree.branch}`] : []),
          `access: ${turn.accessMode}`,
          `started: ${new Date().toISOString()}`,
          ''
        ].join('\n')
      )
      if (!check?.executable) {
        return {
          ok: false,
          output: '',
          cleanOutput: '',
          parsed: parseCoordination(''),
          logId,
          durationMs: 0
        }
      }
      const started = Date.now()
      try {
        const output = await ADAPTERS[task.agent].run({
          agent: task.agent,
          executable: check.executable,
          cwd,
          prompt,
          role,
          accessMode: turn.accessMode,
          model: slot.model || undefined,
          effort: slot.effort || undefined,
          timeoutMs: RUN_TIMEOUT_MS,
          signal: controller.signal,
          log,
          userDataDir: store.dir,
          onOutput: (text) => {
            task.output = text
            publishSoon()
          }
        })
        const durationMs = Date.now() - started
        const parsed = parseCoordination(output.text)
        const cleanOutput = parsed.cleanOutput || output.text.trim()
        task.output = cleanOutput
        task.durationMs = durationMs
        log.line('event', `completed in ${formatDuration(durationMs)}`)
        return { ok: true, output: output.text, cleanOutput, parsed, logId, durationMs }
      } catch (error) {
        const durationMs = Date.now() - started
        task.durationMs = durationMs
        const err =
          error instanceof AgentRunError
            ? error
            : new AgentRunError('failed', shortError(error instanceof Error ? error.message : String(error)))
        task.error = err.message
        log.line('error', `${err.kind}: ${err.message}`)
        log.line('event', `stopped after ${formatDuration(durationMs)}`)
        if (err.kind === 'cancelled') {
          task.state = 'skipped'
          task.stateReason = budgetStopReason ?? 'Stopped by you.'
        } else if (task.agent === 'freebuff' && !label) {
          // Freebuff is the experimental, last-in-line worker. It never blocks the others.
          task.state = 'skipped'
          task.stateReason = `Freebuff could not finish: ${err.message}`
        } else if (err.kind === 'rate_limit') {
          task.state = 'skipped'
          task.stateReason = `Usage limit: ${err.message}`
        } else if (err.kind === 'auth') {
          task.state = 'skipped'
          task.stateReason = `Not signed in: ${err.message}`
        } else if (err.kind === 'timeout') {
          task.state = 'failed'
          task.stateReason = `Timed out: ${err.message}`
        } else {
          task.state = 'failed'
          task.stateReason = err.message
        }
        return { ok: false, output: '', cleanOutput: '', parsed: parseCoordination(''), logId, durationMs }
      }
    }

    const absorbSuccess = async (task: TurnTask, result: AttemptResult): Promise<void> => {
      // Auto-close this agent's task item first, then let explicit board notes win.
      turn.board = applyBoardNotes(
        markBoardTask(turn.board ?? [], task.agent, 'done', result.parsed.summary ?? 'Finished.'),
        result.parsed.boardNotes,
        task.agent
      )
      recordMessages(task.agent, result.parsed)
      const finding = findingFromReport(
        task.agent,
        task.role ?? 'research',
        task.title ?? 'Task',
        result.cleanOutput,
        result.parsed
      )
      if (task.role === 'work') {
        const worktree = worktreeFor(task)
        if (worktree) {
          for (const file of worktree.files) if (!finding.files.includes(file)) finding.files.push(file)
        } else {
          const files = await refreshChangedFiles()
          for (const file of files) if (!finding.files.includes(file)) finding.files.push(file)
        }
      }
      turn.findings!.push(finding)
      recordNotes(task, result.parsed)
    }

    const buildMainPrompt = (task: TurnTask): string => {
      const role = task.role ?? 'research'
      const part = task.part ? turn.split?.parts.find((item) => item.id === task.part) : undefined
      const team = turn.tasks
        .filter((item) => item.role && item.title)
        .map((item) => ({ agent: item.agent, role: item.role!, title: item.title! }))
      const reviewNotes = turn.tasks
        .filter((item) => item.state === 'done' && item.output.trim())
        .map(
          (item) =>
            `- ${AGENT_META[item.agent].name} (${item.role ?? 'task'}): ${item.title ?? 'Task'}\n${item.output.slice(0, 1600)}`
        )
        .join('\n\n')
      const worktree = worktreeFor(task)
      const branches = (turn.worktrees ?? [])
        .filter((tree) => tree.files.length > 0)
        .map(
          (tree) =>
            `- ${AGENT_META[tree.agent].name} branch ${tree.branch} at ${tree.path}: ${tree.files.join(', ')}`
        )
        .join('\n')
      const reviewWithBranches =
        role === 'review' && branches ? `${reviewNotes}\n\nChanged files on agent branches (not merged yet):\n${branches}` : reviewNotes
      return buildWorkerPrompt({
        agent: task.agent,
        role,
        title: part ? part.title : (task.title ?? 'Help with the request'),
        instructions: part ? part.instructions : (task.instructions ?? 'Complete the user request as well as you can.'),
        part: part ? { label: part.id, owns: part.owns } : undefined,
        message: turn.userMessage,
        projectName: project.name,
        projectPath: worktree?.path ?? project.path,
        accessMode: turn.accessMode,
        planSummary: turn.router?.summary ?? 'Complete the user request.',
        brief: briefForPrompt(turn.intent),
        team,
        history,
        digest: currentDigest(task.agent),
        reviewNotes: role === 'review' ? reviewWithBranches : undefined,
        skills: skillPromptFor(task.agent),
        worktreeNote: worktree
          ? `You work in your own Git worktree: ${worktree.path} on branch ${worktree.branch}. Edit files in that folder. The main project folder stays unchanged. Nucleus commits your edits to your branch when you finish.`
          : undefined
      })
    }

    const runTask = async (task: TurnTask): Promise<boolean> => {
      if (controller.signal.aborted || checkBudget()) {
        task.state = 'skipped'
        task.stateReason = budgetStopReason ?? 'Stopped by you.'
        publishNow()
        return false
      }
      const check = turn.checks.find((entry) => entry.agent === task.agent)
      if (!check?.executable) {
        task.state = 'skipped'
        task.stateReason = missingExecutableMessage(AGENT_META[task.agent].name)
        publishNow()
        return false
      }
      task.usageAtStart ??= check.usage
      task.state = 'working'
      task.startedAt = new Date().toISOString()
      task.stateReason = undefined
      task.error = undefined
      publishNow()

      const result = await runAttempt(task, buildMainPrompt(task), '', task.title ?? 'Untitled task')
      if (result.ok) {
        task.output = result.cleanOutput
        task.state = 'done'
        task.stateReason = undefined
        if (task.role === 'work') await settleWorktree(task, true)
        await absorbSuccess(task, result)
        if (task.role === 'review' && result.parsed.fixRequest && turn.accessMode === 'edit') {
          latestFix = { reviewer: task.agent, fix: result.parsed.fixRequest }
        }
        publishNow()
        return true
      }
      // Set the reason for a missing executable, which runAttempt does not cover.
      if (!check.executable) task.stateReason = missingExecutableMessage(AGENT_META[task.agent].name)
      if (task.role === 'work') await settleWorktree(task, false)
      publishNow()
      return false
    }

    /**
     * Run a task, then try the next best free agent when the first agent fails or
     * hits a usage limit. The switch is written on the new row and shown in the
     * work table. A task switches at most once so a broken setup cannot loop.
     */
    const runTaskWithFallback = async (task: TurnTask): Promise<void> => {
      const ok = await runTask(task)
      if (ok || controller.signal.aborted || budgetStopReason) return
      if (!task.role || task.switchedFrom) return
      const reasonText = task.stateReason ?? task.error ?? 'it failed'
      const routed = turn.tasks
        .filter((item) => item.role && item.title)
        .map((item) => ({
          agent: item.agent,
          role: item.role!,
          title: item.title!,
          instructions: item.instructions ?? '',
          difficulty: normalizeDifficulty(item.difficulty, item.role!),
          why: item.routingWhy ?? ''
        }))
      const choice = pickFallback(
        { agent: task.agent, role: task.role, difficulty: task.difficulty },
        turn.tasks,
        turn.checks,
        routed,
        settings.reviewer.agent
      )
      if (!choice) return
      const failedAgent = task.agent
      const nextTask = turn.tasks[choice.rowIndex]
      const fallbackAgent = nextTask.agent
      if (fallbackOrder(task.role, task.difficulty ?? 'deep').length === 0) return
      task.state = 'skipped'
      task.stateReason = `${reasonText} Handed to ${AGENT_META[fallbackAgent].name} by automatic fallback.`
      Object.assign(nextTask, {
        state: 'waiting' as const,
        role: task.role,
        title: task.title,
        instructions: task.instructions,
        difficulty: task.difficulty,
        output: '',
        error: undefined,
        durationMs: undefined,
        startedAt: undefined,
        logId: undefined,
        model: undefined,
        effort: undefined,
        routingWhy: fallbackReason(failedAgent, fallbackAgent, reasonText),
        switchedFrom: failedAgent,
        switchReason: reasonText,
        worktree: undefined,
        worktreePath: undefined
      })
      if (task.worktreePath && turn.accessMode === 'edit' && task.role === 'work') {
        try {
          const tree = await createWorktree(project.path, turn.id, fallbackAgent)
          turn.worktrees = [...(turn.worktrees ?? []), tree]
          nextTask.worktree = tree.branch
          nextTask.worktreePath = tree.path
        } catch {
          // The fallback edits the main folder when a new worktree cannot be made.
        }
      }
      turn.board = (turn.board ?? []).map((item) =>
        item.owner === failedAgent && item.status !== 'done'
          ? {
              ...item,
              owner: fallbackAgent,
              status: 'open',
              note: `Handed to ${AGENT_META[fallbackAgent].name} after ${AGENT_META[failedAgent].name} could not finish.`
            }
          : item
      )
      turn.messages!.push(
        makeMessage(
          failedAgent,
          fallbackAgent,
          `Fallback: ${AGENT_META[failedAgent].name} could not finish (${reasonText.replace(/\s+/g, ' ').slice(0, 180)}). ${AGENT_META[fallbackAgent].name} takes "${task.title ?? 'the task'}".`
        )
      )
      publishNow()
      await runTask(nextTask)
    }

    const runGroup = async (group: TurnTask[], parallel = false): Promise<void> => {
      const waiting = group.filter((task) => task.state === 'waiting')
      if (waiting.length === 0) return

      // Check usage again right before launch when the agent exposed a real reading at preflight.
      await Promise.all(
        waiting.map(async (task) => {
          if (controller.signal.aborted) return
          const previous = turn.checks.find((entry) => entry.agent === task.agent)
          if (!previous?.usage.readable) return
          const fresh = await safeCheck(task.agent)
          const index = turn.checks.findIndex((entry) => entry.agent === task.agent)
          if (index >= 0) turn.checks[index] = fresh
          task.usageAtStart = fresh.usage
          if (!fresh.available) {
            task.state = 'skipped'
            task.stateReason = `Skipped before start: ${fresh.skipReason ?? 'the agent became unavailable.'}`
          }
          publishSoon()
        })
      )

      const runnable = waiting.filter((task) => task.state === 'waiting')
      if (parallel) {
        await Promise.all(runnable.map((task) => runTaskWithFallback(task)))
      } else {
        for (const task of runnable) {
          if (controller.signal.aborted || budgetStopReason) break
          await runTaskWithFallback(task)
        }
      }
      if (!controller.signal.aborted) checkpoint()
      else publishNow()
    }

    /** Merge finished paired branches into the project branch with no click. Stop on a conflict. */
    const autoMergeBranches = async (agents: AgentId[], fallbackReason?: string): Promise<void> => {
      const trees = (turn.worktrees ?? []).filter(
        (tree) => agents.includes(tree.agent) && tree.state === 'done' && !tree.mergedIntoProject
      )
      if (trees.length === 0) return
      try {
        const merged = await mergeWorktreesForPair(project.path, trees)
        turn.worktrees = (turn.worktrees ?? []).map(
          (tree) => merged.find((item) => item.agent === tree.agent && item.branch === tree.branch) ?? tree
        )
        await refreshChangedFiles()
        const branches = merged.map((tree) => tree.branch)
        const note = `Auto-merged ${branches.join(' and ')} into the project branch with no conflict.`
        turn.pair = {
          ...(turn.pair ?? { state: 'none' }),
          state: fallbackReason ? 'fallback' : 'merged',
          reason: fallbackReason,
          mergedBranches: branches,
          mergedNote: note,
          conflictFiles: undefined,
          conflictMessage: undefined
        }
        turn.messages!.push(makeMessage('nucleus', 'all', note))
        checkpoint()
      } catch (error) {
        const files = error instanceof MergeConflictError ? error.files : []
        const message =
          error instanceof MergeConflictError
            ? error.message
            : `Auto-merge stopped: ${shortError(error instanceof Error ? error.message : String(error), 300)} Press Retry or Undo.`
        turn.pair = {
          ...(turn.pair ?? { state: 'none' }),
          state: 'conflict',
          conflictFiles: files,
          conflictMessage: message
        }
        turn.messages!.push(makeMessage('nucleus', 'all', `Auto-merge stopped: ${message}`))
        checkpoint()
      }
    }

    /** Run the main agent and its partner at the same time, then merge or fall back. */
    const runPairedWork = async (
      mainTask: TurnTask,
      partnerTask: TurnTask,
      plan: PairPlan,
      full: { title: string; instructions: string }
    ): Promise<void> => {
      const [mainOk, partnerOk] = await runPairJobs(
        () => runTask(mainTask),
        () => runTask(partnerTask)
      )
      const outcome = pairOutcome({
        mainOk,
        partnerOk,
        mainAgent: plan.mainAgent,
        partnerAgent: plan.partner,
        partnerReason: partnerTask.stateReason ?? partnerTask.error
      })
      if (outcome.state === 'both_done') {
        await autoMergeBranches([plan.mainAgent, plan.partner])
        return
      }
      if (outcome.state === 'fallback') {
        turn.pair = {
          state: 'fallback',
          mainAgent: plan.mainAgent,
          partner: plan.partner,
          partA: plan.partA.title,
          partB: plan.partB.title,
          reason: outcome.reason
        }
        turn.messages!.push(makeMessage('nucleus', 'all', outcome.reason ?? 'The partner failed; the main agent does the whole task alone.'))
        publishNow()
        // The partner did not start or failed. The main agent does the whole task alone.
        mainTask.part = undefined
        mainTask.owns = undefined
        mainTask.title = full.title
        mainTask.instructions = full.instructions
        mainTask.state = 'waiting'
        mainTask.stateReason = `${AGENT_META[plan.partner].name} could not pair. Doing the whole task alone.`
        const wholeOk = await runTask(mainTask)
        if (wholeOk) {
          await autoMergeBranches([plan.mainAgent], outcome.reason)
        } else {
          const error = `Pair run incomplete: ${AGENT_META[plan.mainAgent].name} could not finish the whole task after ${AGENT_META[plan.partner].name} failed. The work is missing.`
          turn.pair = { ...(turn.pair ?? { state: 'incomplete' }), state: 'incomplete', reason: error }
          turn.messages!.push(makeMessage('nucleus', 'all', error))
          publishNow()
        }
        return
      }
      turn.pair = {
        state: 'incomplete',
        mainAgent: plan.mainAgent,
        partner: plan.partner,
        partA: plan.partA.title,
        partB: plan.partB.title,
        reason: outcome.error
      }
      turn.messages!.push(makeMessage('nucleus', 'all', outcome.error ?? 'Pair run incomplete.'))
      publishNow()
    }

    const runChecker = async (): Promise<void> => {
      if (!settings.checker.enabled) return
      if (!settings.checker.model.trim()) {
        turn.checker = {
          state: 'skipped',
          model: '',
          note: 'No local checker model is selected. Pick one in Settings to run build, tests and lint.',
          commands: []
        }
        publishNow()
        return
      }
      await refreshChangedFiles()
      const model = settings.checker.model.trim()
      const started = Date.now()
      const logId = `${turn.id}__checker`
      const worktrees = (turn.worktrees ?? []).filter((tree) => fs.existsSync(tree.path))
      const targets =
        worktrees.length > 0
          ? worktrees.map((tree) => ({
              label: `${AGENT_META[tree.agent].name} branch ${tree.branch}`,
              path: tree.path,
              files: tree.files
            }))
          : [{ label: 'project folder', path: project.path, files: changedFiles }]
      const log = new RunLog(
        store.logPath(logId),
        [
          'Nucleus local checker log',
          `model: ${model}`,
          `endpoint: ${settings.checker.baseUrl}`,
          ...targets.map((target) => `project: ${target.path} (${target.label})`),
          `started: ${new Date().toISOString()}`,
          ''
        ].join('\n')
      )
      turn.checker = { state: 'working', model, commands: [], logId, startedAt: new Date().toISOString() }
      publishNow()

      const allCommands: typeof turn.checker.commands = []
      let scriptCount = 0
      for (const target of targets) {
        if (controller.signal.aborted) break
        if (targets.length > 1) log.line('event', `Running project scripts in ${target.label}: ${target.path}`)
        const checks = detectProjectChecks(target.path)
        scriptCount += checks.length
        const commands = await runProjectChecks(target.path, checks, log, controller.signal)
        for (const command of commands) {
          allCommands.push(targets.length > 1 ? { ...command, name: `${path.basename(target.path)}: ${command.name}` } : command)
        }
      }
      turn.checker.commands = allCommands
      const checkerFiles = Array.from(new Set(targets.flatMap((target) => target.files)))
      if (controller.signal.aborted) {
        turn.checker.state = 'skipped'
        turn.checker.note = budgetStopReason ?? 'Stopped by you.'
        turn.checker.durationMs = Date.now() - started
        publishNow()
        return
      }
      if (scriptCount === 0) {
        log.line('event', 'No typecheck, lint, test or build scripts were found in package.json.')
      }
      const branchNote =
        worktrees.length > 0
          ? `Edits are on separate agent branches that are not merged into the main project folder yet. Changed files: ${checkerFiles.join(', ') || 'none listed'}.`
          : ''
      const baseCheckerNote =
        scriptCount === 0
          ? 'No typecheck, lint, test or build scripts exist in this project. Do a short sanity review from the reports and changed files.'
          : undefined
      const prompt = buildCheckerPrompt({
        userMessage: turn.userMessage,
        planSummary: turn.router?.summary ?? '',
        brief: briefForPrompt(turn.intent),
        findings: (turn.findings ?? []).filter((finding) => finding.role === 'work' || finding.role === 'research'),
        changedFiles: checkerFiles,
        checks: allCommands,
        checkerNote: [baseCheckerNote, branchNote].filter(Boolean).join(' ') || undefined
      })
      log.line('event', 'Sending the check output and work reports to the local model.')
      log.line('event', `checker prompt (${prompt.length} chars): ${prompt.length > 12_000 ? `${prompt.slice(0, 12_000)}…` : prompt}`)
      try {
        const output = await askLocalModel(settings.checker, prompt, controller.signal)
        turn.checker.output = output
        turn.checker.state = 'done'
        log.line('event', 'local checker review complete')
        log.line('stdout', output)
        turn.messages!.push(makeMessage('checker', 'all', `Local check: ${output.replace(/\s+/g, ' ').slice(0, 360)}`))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        turn.checker.state = 'failed'
        turn.checker.note = message
        log.line('error', message)
      } finally {
        turn.checker.durationMs = Date.now() - started
        publishNow()
      }
    }

    const runFixLoop = async (review: TurnTask[]): Promise<void> => {
      const completedWork = turn.tasks.filter((task) => task.role === 'work' && task.state === 'done')
      const lastReview = [...review].reverse().find((task) => task.state === 'done')
      if (!lastReview || completedWork.length === 0 || turn.accessMode !== 'edit') return
      let reviewer: AgentId = latestFix?.reviewer ?? lastReview.agent
      let fixText = latestFix?.fix
      let round = 0
      latestFix = null

      while (fixText && round < MAX_FIX_ROUNDS && !controller.signal.aborted) {
        const worker = [...completedWork].at(-1)!.agent
        round += 1
        const fixRound: FixRound = {
          round,
          from: reviewer,
          to: worker,
          instructions: fixText,
          state: 'working',
          startedAt: new Date().toISOString()
        }
        turn.fixRounds!.push(fixRound)
        turn.messages!.push(
          makeMessage(reviewer, worker, `Fix round ${round}: ${fixText.replace(/\s+/g, ' ').slice(0, 420)}`)
        )
        publishNow()

        const workerCheck = turn.checks.find((entry) => entry.agent === worker)
        if (!workerCheck?.executable) {
          fixRound.state = 'skipped'
          fixRound.error = missingExecutableMessage(AGENT_META[worker].name)
          publishNow()
          break
        }
        const workerRow = turn.tasks.find((item) => item.agent === worker && item.role === 'work')
        const workerTree = workerRow?.worktree
          ? turn.worktrees?.find((tree) => tree.branch === workerRow.worktree)
          : undefined
        const fixTask: TurnTask = {
          agent: worker,
          state: 'working',
          role: 'work',
          title: `Fix round ${round}`,
          instructions: fixText,
          output: '',
          startedAt: fixRound.startedAt,
          difficulty: workerRow?.difficulty,
          worktree: workerTree && workerTree.state !== 'undone' && workerTree.state !== 'merged' ? workerTree.branch : undefined,
          worktreePath: workerTree && workerTree.state !== 'undone' && workerTree.state !== 'merged' ? workerTree.path : undefined
        }
        const team = turn.tasks
          .filter((item) => item.role && item.title)
          .map((item) => ({ agent: item.agent, role: item.role!, title: item.title! }))
        const previousReview = turn.findings!.filter((f) => f.agent === reviewer).at(-1)
        const fixTree = worktreeFor(fixTask)
        const fixPrompt = buildWorkerPrompt({
          agent: worker,
          role: 'work',
          title: `Fix round ${round}: ${lastReview.title ?? 'Review fix'}`,
          instructions: fixText,
          message: turn.userMessage,
          projectName: project.name,
          projectPath: fixTree?.path ?? project.path,
          accessMode: turn.accessMode,
          planSummary: turn.router?.summary ?? 'Complete the user request.',
          brief: briefForPrompt(turn.intent),
          team,
          history,
          digest: currentDigest(worker),
          reviewNotes: `The reviewer (${AGENT_META[reviewer].name}) asked for this fix after reading your work.\n\nReviewer note: ${previousReview?.summary ?? 'See fix instructions above.'}\n\nFix request:\n${fixText}`,
          skills: skillPromptFor(worker),
          worktreeNote: fixTree
            ? `You work in your own Git worktree: ${fixTree.path} on branch ${fixTree.branch}. Edit files in that folder. Nucleus commits your fix to your branch when you finish.`
            : undefined
        })
        const fixResult = await runAttempt(fixTask, fixPrompt, `fix${round}`, `Fix round ${round} (${AGENT_META[worker].name})`)
        fixRound.logId = fixResult.logId
        fixRound.fixDurationMs = fixResult.durationMs
        if (!fixResult.ok) {
          fixRound.state = controller.signal.aborted ? 'skipped' : 'failed'
          fixRound.error = fixTask.stateReason ?? fixTask.error ?? 'The fix round failed.'
          if (fixTask.worktree) await settleWorktree(fixTask, false)
          turn.board = markBoardTask(turn.board ?? [], worker, 'blocked', fixRound.error)
          publishNow()
          break
        }
        fixRound.state = 'done'
        fixRound.result = fixResult.cleanOutput
        if (fixTask.worktree) await settleWorktree(fixTask, true)
        await absorbSuccess(fixTask, fixResult)

        // Re-run the reviewer on the fix. It can ask for one more round, within the cap.
        const verifyTask: TurnTask = {
          agent: reviewer,
          state: 'working',
          role: 'review',
          title: `Verify fix round ${round}`,
          instructions: 'Check the fix against your previous review. Report what is fixed and what still needs work.',
          output: '',
          startedAt: new Date().toISOString()
        }
        fixRound.state = 'working'
        fixRound.verifyStartedAt = verifyTask.startedAt
        publishNow()
        const reviewNotes = [
          `Reviewer's earlier note:\n${previousReview?.summary ?? '(none)'}`,
          `Fix request:\n${fixText}`,
          `Worker (${AGENT_META[worker].name}) fix result:\n${fixResult.cleanOutput.slice(0, 2400)}`
        ].join('\n\n')
        const verifyPrompt = buildWorkerPrompt({
          agent: reviewer,
          role: 'review',
          title: verifyTask.title!,
          instructions: verifyTask.instructions!,
          message: turn.userMessage,
          projectName: project.name,
          projectPath: project.path,
          accessMode: turn.accessMode,
          planSummary: turn.router?.summary ?? 'Complete the user request.',
          brief: briefForPrompt(turn.intent),
          team,
          history,
          digest: currentDigest(reviewer),
          reviewNotes,
          skills: skillPromptFor(reviewer)
        })
        const verifyResult = await runAttempt(
          verifyTask,
          verifyPrompt,
          `review${round}`,
          `Verify fix round ${round} (${AGENT_META[reviewer].name})`
        )
        fixRound.reviewLogId = verifyResult.logId
        fixRound.verifyDurationMs = verifyResult.durationMs
        fixRound.state = 'done'
        if (!verifyResult.ok) {
          fixRound.reviewNote = `Verification did not finish: ${verifyTask.stateReason ?? 'unknown error'}`
          publishNow()
          break
        }
        fixRound.reviewNote = verifyResult.cleanOutput
        await absorbSuccess(verifyTask, verifyResult)
        publishNow()
        fixText = verifyResult.parsed.fixRequest
        if (!fixText) break
        reviewer = verifyTask.agent
      }
    }

    try {
      turn.phase = 'checking'
      if (budgetFromTurn(turn).minutes > 0 || budgetFromTurn(turn).poolHours > 0) {
        budgetTimer = setInterval(() => {
          if (!checkBudget()) return
        }, 1000)
        budgetTimer.unref?.()
      }
      publishNow()
      const checks = await Promise.all(AGENT_IDS.map((agent) => safeCheck(agent)))
      turn.checks = checks
      turn.tasks = initialTasks(checks, settings.enabledAgents)
      const readyAgents = turn.tasks.filter((task) => task.state === 'pending').map((task) => task.agent)

      if (controller.signal.aborted) {
        turn.error = 'Run stopped by you.'
        turn.phase = 'finished'
        turn.status = 'done'
        return
      }
      if (readyAgents.length === 0) {
        turn.phase = 'finished'
        turn.status = 'done'
        turn.error = 'No agent is available for this request. Read the skip reasons below, fix one, then try again.'
        return
      }

      // Intent step: think about what Dajin really wants before any agent gets work.
      const effortForDepth =
        turn.options?.effort ||
        (settings.router.kind === 'codex' ? settings.router.effort : '') ||
        settings.efforts.codex ||
        ''
      const depth = depthForEffort(effortForDepth)
      turn.intentState = 'planning'
      publishNow()
      const intentLogId = `${turn.id}__intent`
      const intentLog = new RunLog(
        store.logPath(intentLogId),
        [
          'Nucleus intent log',
          `router: ${routerLabel(settings.router)}`,
          `depth: ${depth}`,
          `project: ${project.path}`,
          `started: ${new Date().toISOString()}`,
          ''
        ].join('\n')
      )
      turn.intentLogId = intentLogId
      const notesDigest = store
        .getProjectNotes(project.id)
        .filter((note) => !note.archived)
        .slice(-12)
        .map((note) => `- ${note.text}`)
        .join('\n')
        .slice(0, 1200)
      // A failed or hung read never blocks the run. Use the user's message as written.
      const planned = await planIntentSafely(
        () =>
          planIntent(
            {
              message: turn.userMessage,
              history: buildHistory(chat.turns, turn.id, 2400),
              notes: notesDigest,
              projectName: project.name,
              projectPath: project.path,
              accessMode: turn.accessMode,
              effort: effortForDepth,
              settings,
              apiKey: settings.router.kind === 'openai-compatible' ? store.getSecret() : null,
              codexExecutable: checks.find((entry) => entry.agent === 'codex')?.executable,
              userDataDir: store.routerWorkDir,
              log: intentLog,
              signal: controller.signal
            },
            depth
          ),
        turn.userMessage,
        depth,
        intentLog
      )
      turn.intent = planned.brief
      if (controller.signal.aborted) {
        turn.intentState = 'running'
        turn.error = 'Run stopped by you.'
        turn.phase = 'finished'
        turn.status = 'done'
        return
      }
      if (turn.intent.question) {
        // One short question, with a sensible default. The run waits for Dajin.
        turn.intentState = 'needs_answer'
        checkpoint()
        const response = await this.waitBrief(turn.id, 0)
        if (response.action === 'answer' && turn.intent) {
          turn.intent = answerBrief(turn.intent, response.answer ?? '')
        } else if (response.action === 'edit' && response.brief && turn.intent) {
          turn.intent = applyBriefEdit(turn.intent, response.brief)
        } else if (turn.intent) {
          turn.intent = answerBrief(turn.intent, turn.intent.defaultAnswer ?? '')
        }
      } else {
        // Clear enough. Show the brief, wait a moment for an edit, then go on by itself.
        turn.intentState = 'ready'
        checkpoint()
        const response = await this.waitBrief(turn.id, BRIEF_GRACE_MS)
        if (response.action === 'edit' && response.brief && turn.intent) {
          turn.intent = applyBriefEdit(turn.intent, response.brief)
        }
      }
      turn.intentState = 'running'
      checkpoint()
      if (controller.signal.aborted) {
        turn.error = 'Run stopped by you.'
        turn.phase = 'finished'
        turn.status = 'done'
        return
      }

      turn.phase = 'routing'
      const routerLogId = `${turn.id}__router`
      const routerLog = new RunLog(
        store.logPath(routerLogId),
        [
          'Nucleus router log',
          `router: ${routerLabel(settings.router)}`,
          `project: ${project.path}`,
          `access: ${turn.accessMode}`,
          `started: ${new Date().toISOString()}`,
          ''
        ].join('\n')
      )
      turn.router = { label: routerLabel(settings.router), logId: routerLogId }
      checkpoint()

      try {
        const routed = await createPlan({
          message: turn.userMessage,
          projectName: project.name,
          projectPath: project.path,
          accessMode: turn.accessMode,
          readyAgents,
          history: routerHistory,
          brief: briefForPrompt(turn.intent),
          preferredReviewer: settings.reviewer.agent,
          settings,
          apiKey: settings.router.kind === 'openai-compatible' ? store.getSecret() : null,
          codexExecutable: checks.find((entry) => entry.agent === 'codex')?.executable,
          userDataDir: store.routerWorkDir,
          log: routerLog,
          signal: controller.signal
        })
        turn.router = {
          label: routed.label,
          summary: routed.plan.summary,
          durationMs: routed.durationMs,
          logId: routerLogId
        }
        turn.tasks = applyReviewerPreference(applyPlan(turn.tasks, routed.plan), settings.reviewer.agent)
        turn.board = initialBoard(
          turn.tasks
            .filter((task) => task.role)
            .map((task) => ({ agent: task.agent, role: task.role, title: task.title, instructions: task.instructions }))
        )
        turn.phase = 'running'
        checkpoint()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        routerLog.line('error', message)
        turn.router = { ...turn.router, error: message }
        turn.tasks = turn.tasks.map((task) =>
          task.state === 'pending'
            ? { ...task, state: 'not_needed', stateReason: 'The router did not finish.' }
            : task
        )
        turn.phase = 'finished'
        if (controller.signal.aborted) {
          turn.status = 'done'
          turn.error = 'Run stopped by you.'
        } else {
          turn.status = 'error'
          turn.error = error instanceof RouterError ? message : `The router failed: ${shortError(message)}`
        }
        return
      }

      const primary = turn.tasks.find((task) => task.state === 'waiting' && task.role === 'work')
      const fullTask = primary
        ? { title: primary.title ?? 'Task', instructions: primary.instructions ?? 'Complete the user request.' }
        : null
      let pairPlan: PairPlan | null = null
      let pairMain: TurnTask | null = null
      let pairPartner: TurnTask | null = null
      if (turn.accessMode === 'edit' && primary && fullTask) {
        // Split step: after the brief, before any editing starts.
        const split = splitTask({
          title: fullTask.title,
          instructions: fullTask.instructions,
          brief: turn.intent,
          message: turn.userMessage,
          projectFiles: listProjectFiles(project.path)
        }).split
        turn.split = split
        if (split.state !== 'ready') {
          turn.pair = { state: 'none', mainAgent: primary.agent, reason: split.reason }
        } else {
          const picked = pickPair(primary.agent, turn.checks, split)
          const candidate = picked.plan
          const partnerRow = candidate ? turn.tasks.find((task) => task.agent === candidate.partner) : undefined
          const partnerUsable = Boolean(
            partnerRow &&
              (partnerRow.state === 'pending' ||
                partnerRow.state === 'waiting' ||
                (partnerRow.state === 'not_needed' &&
                  partnerRow.stateReason === 'The router did not assign work to this agent.'))
          )
          if (candidate && partnerRow && partnerUsable) {
            pairPlan = candidate
            pairMain = primary
            pairPartner = partnerRow
            if (partnerRow.state === 'waiting' && partnerRow.role && partnerRow.role !== 'work') {
              partnerRow.state = 'not_needed'
              partnerRow.stateReason = `Paired with ${AGENT_META[primary.agent].name} to work on Part B at the same time.`
              partnerRow.role = undefined
              partnerRow.title = undefined
              partnerRow.instructions = undefined
            }
            Object.assign(partnerRow, {
              role: 'work' as const,
              title: candidate.partB.title,
              instructions: candidate.partB.instructions,
              difficulty: primary.difficulty ?? 'deep',
              routingWhy: `Pair run: works on Part B beside ${AGENT_META[primary.agent].name} (Part A).`,
              state: 'waiting' as const,
              stateReason: 'Waiting for its part.',
              output: '',
              error: undefined,
              durationMs: undefined,
              startedAt: undefined,
              logId: undefined,
              model: undefined,
              effort: undefined,
              part: 'B' as const,
              owns: candidate.partB.owns,
              paired: true,
              worktree: undefined,
              worktreePath: undefined,
              switchedFrom: undefined,
              switchReason: undefined
            })
            primary.part = 'A'
            primary.owns = candidate.partA.owns
            primary.paired = true
            primary.title = candidate.partA.title
            primary.instructions = candidate.partA.instructions
            turn.pair = {
              state: 'paired',
              mainAgent: candidate.mainAgent,
              partner: candidate.partner,
              partA: candidate.partA.title,
              partB: candidate.partB.title,
              reason: `Pair run: ${AGENT_META[candidate.mainAgent].name} takes Part A and ${AGENT_META[candidate.partner].name} takes Part B in separate worktrees at the same time.`
            }
            turn.messages!.push(
              makeMessage(
                'nucleus',
                'all',
                `Pair run: ${AGENT_META[candidate.mainAgent].name} (Part A) and ${AGENT_META[candidate.partner].name} (Part B) start together in separate worktrees.`
              )
            )
          } else {
            const reason =
              picked.fallbackReason ??
              (partnerRow
                ? `${AGENT_META[candidate?.partner ?? (primary.agent === 'freebuff' ? 'opencode' : 'freebuff')].name} is not available in this run.`
                : `No partner is ready for ${AGENT_META[primary.agent].name} in this run.`)
            turn.pair = { state: 'none', mainAgent: primary.agent, reason }
          }
        }
        checkpoint()
      }

      const research = turn.tasks.filter((task) => task.state === 'waiting' && task.role === 'research')
      const work = turn.tasks.filter((task) => task.state === 'waiting' && task.role === 'work')
      const review = turn.tasks.filter((task) => task.state === 'waiting' && task.role === 'review')

      // Read-only research and review run together.
      await runGroup(research)

      // Editing agents get their own Git worktree branch only when work runs in
      // parallel (a split or a pair). One editing agent runs in the real project
      // folder, so its own project rules, config and skills apply and the result
      // is there when it finishes.
      let worktreesOk = false
      if (turn.accessMode === 'edit' && (work.length > 1 || pairPlan) && !controller.signal.aborted) {
        const can = await canUseWorktrees(project.path)
        if (can.ok) {
          worktreesOk = true
          const created: TurnWorktree[] = []
          for (const task of work) {
            try {
              const tree = await createWorktree(project.path, turn.id, task.agent)
              created.push(tree)
              task.worktree = tree.branch
              task.worktreePath = tree.path
            } catch (error) {
              worktreesOk = false
              turn.messages!.push(
                makeMessage(
                  'nucleus',
                  'all',
                  `Could not make a worktree for ${AGENT_META[task.agent].name}: ${shortError(error instanceof Error ? error.message : String(error))}`
                )
              )
              break
            }
          }
          if (created.length > 0) turn.worktrees = [...(turn.worktrees ?? []), ...created]
          if (worktreesOk) {
            if (project.gitSetup === 'created' && project.gitSetupNote) {
              turn.messages!.push(makeMessage('nucleus', 'all', project.gitSetupNote))
              store.clearProjectGitSetup(project.id)
            }
            turn.messages!.push(
              makeMessage(
                'nucleus',
                'all',
                `Parallel work: each editing agent has its own Git worktree branch (${created.map((tree) => tree.branch).join(', ')}).`
              )
            )
            checkpoint()
          } else {
            for (const task of work) {
              task.worktree = undefined
              task.worktreePath = undefined
            }
            if (can.note) {
              turn.messages!.push(makeMessage('nucleus', 'all', `Parallel work is off for this run: ${can.note}`))
            }
          }
        } else {
          const setupNote =
            project.gitSetup === 'failed' && project.gitSetupNote ? ` Git setup: ${project.gitSetupNote}` : ''
          turn.messages!.push(
            makeMessage('nucleus', 'all', `Parallel work is off for this run: ${can.note ?? 'Git worktrees are not available.'}${setupNote}`)
          )
          if (project.gitSetup === 'failed' && project.gitSetupNote) store.clearProjectGitSetup(project.id)
        }
      }

      // Pairing needs a worktree for each half. Without worktrees the run goes solo.
      if (pairPlan && (!worktreesOk || !pairMain?.worktree || !pairPartner?.worktree)) {
        if (pairPartner) {
          pairPartner.role = undefined
          pairPartner.title = undefined
          pairPartner.instructions = undefined
          pairPartner.part = undefined
          pairPartner.owns = undefined
          pairPartner.paired = undefined
          pairPartner.state = 'not_needed'
          pairPartner.stateReason = 'The pair did not start because worktrees are not available.'
        }
        if (pairMain) {
          pairMain.part = undefined
          pairMain.owns = undefined
          pairMain.paired = undefined
          pairMain.title = fullTask?.title ?? pairMain.title
          pairMain.instructions = fullTask?.instructions ?? pairMain.instructions
        }
        turn.pair = {
          state: 'none',
          mainAgent: pairPlan.mainAgent,
          partner: pairPlan.partner,
          reason: 'Paired work needs a Git worktree for each half, so the main agent does the whole task alone.'
        }
        pairPlan = null
        pairMain = null
        pairPartner = null
      }

      if (pairPlan && pairMain && pairPartner && fullTask) {
        await runPairedWork(pairMain, pairPartner, pairPlan, fullTask)
        const extras = work.filter((task) => task.state === 'waiting' && task !== pairMain && task !== pairPartner)
        if (extras.length > 0 && !controller.signal.aborted && !budgetStopReason) {
          if (worktreesOk && extras.length > 1) await runGroup(extras, true)
          else {
            for (const task of extras) {
              if (controller.signal.aborted || budgetStopReason) break
              await runGroup([task])
            }
          }
        }
      } else if (worktreesOk && work.length > 1) {
        await runGroup(work, true)
      } else {
        for (const task of work) {
          if (controller.signal.aborted || budgetStopReason) break
          await runGroup([task])
        }
      }
      const workWasDone = work.some((task) => task.state === 'done') || (turn.tasks ?? []).some((task) => task.role === 'work' && task.state === 'done')

      if (turn.accessMode === 'edit' && workWasDone && !controller.signal.aborted && !budgetStopReason) {
        await runChecker()
        checkpoint()
      }

      if (!controller.signal.aborted && !budgetStopReason) await runGroup(review)
      await runFixLoop(review)

      turn.phase = 'finished'
      turn.status = 'done'
      if (budgetStopReason) {
        turn.error = budgetStopReason
      } else if (controller.signal.aborted) {
        turn.error = 'Run stopped by you.'
      } else if (turn.pair?.state === 'incomplete' && turn.pair.reason) {
        turn.error = turn.pair.reason
        turn.status = 'error'
      } else if (!turn.tasks.some((task) => task.state === 'done')) {
        turn.error = 'No assigned agent completed the request. Open the agent logs for details, then try again.'
      }
    } catch (error) {
      turn.phase = 'finished'
      turn.status = 'error'
      turn.error = `Nucleus could not finish this run: ${shortError(error instanceof Error ? error.message : String(error))}`
    } finally {
      if (budgetTimer) {
        clearInterval(budgetTimer)
        budgetTimer = null
      }
      if (emitTimer) {
        clearTimeout(emitTimer)
        emitTimer = null
      }
      const pending = this.pendingBriefs.get(turnId)
      if (pending) {
        if (pending.timer) clearTimeout(pending.timer)
        this.pendingBriefs.delete(turnId)
      }
      chat.updatedAt = new Date().toISOString()
      turn.phase = 'finished'
      if (turn.status === 'running') turn.status = 'done'
      store.saveChat(chat)
      this.active.delete(turnId)
      const meta: ChatMeta | undefined = store.getChatMeta(chat.id)
      if (meta) this.emit({ type: 'done', chatId: chat.id, turn: structuredClone(turn), chat: { ...meta } })
    }
  }
}
