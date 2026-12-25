import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  AGENT_IDS,
  AGENT_META,
  type AgentCheck,
  type AgentId,
  type ChatDetail,
  type ChatMeta,
  type FixRound,
  type RunEvent,
  type SendInput,
  type SendResult,
  type Turn,
  type TurnTask,
  type UsageInfo
} from '@shared/types'
import { ADAPTERS } from './agents'
import { AgentRunError } from './agents/types'
import { formatDuration } from './agents/run'
import { shortError } from './agents/parsers'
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
import { gitInfo } from './git'
import { RunLog } from './log'
import { cleanNoteLine } from './notes'
import { modelForTask } from './models'
import { createPlan, RouterError, routerLabel } from './router'
import type { Store } from './store'
import {
  applyPlan,
  applyReviewerPreference,
  buildHistory,
  buildWorkerPrompt,
  chatTitleFromMessage,
  initialTasks
} from './turnLogic'

const RUN_TIMEOUT_MS = 15 * 60_000
const STREAM_EMIT_MS = 70
const MAX_FIX_ROUNDS = 2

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
    const settings = store.getSettings()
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
      const log = new RunLog(
        store.logPath(logId),
        [
          'Nucleus agent log',
          `agent: ${AGENT_META[task.agent].name} (${task.agent})`,
          `role: ${role}`,
          `task: ${logTitle}`,
          `model: ${slot.model || '(CLI default)'}`,
          `effort: ${slot.effort || '(CLI default)'}`,
          `project: ${project.path}`,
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
          cwd: project.path,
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
          task.stateReason = 'Stopped by you.'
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
        const files = await refreshChangedFiles()
        for (const file of files) if (!finding.files.includes(file)) finding.files.push(file)
      }
      turn.findings!.push(finding)
      recordNotes(task, result.parsed)
    }

    const buildMainPrompt = (task: TurnTask): string => {
      const role = task.role ?? 'research'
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
      return buildWorkerPrompt({
        agent: task.agent,
        role,
        title: task.title ?? 'Help with the request',
        instructions: task.instructions ?? 'Complete the user request as well as you can.',
        message: turn.userMessage,
        projectName: project.name,
        projectPath: project.path,
        accessMode: turn.accessMode,
        planSummary: turn.router?.summary ?? 'Complete the user request.',
        team,
        history,
        digest: currentDigest(task.agent),
        reviewNotes: role === 'review' ? reviewNotes : undefined
      })
    }

    const runTask = async (task: TurnTask): Promise<void> => {
      if (controller.signal.aborted) {
        task.state = 'skipped'
        task.stateReason = 'Stopped by you.'
        publishNow()
        return
      }
      const check = turn.checks.find((entry) => entry.agent === task.agent)
      if (!check?.executable) {
        task.state = 'skipped'
        task.stateReason = 'The agent has no executable path.'
        publishNow()
        return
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
        await absorbSuccess(task, result)
        if (task.role === 'review' && result.parsed.fixRequest && turn.accessMode === 'edit') {
          latestFix = { reviewer: task.agent, fix: result.parsed.fixRequest }
        }
        publishNow()
      } else {
        // Set the reason for a missing executable, which runAttempt does not cover.
        if (!check.executable) task.stateReason = 'The agent has no executable path.'
        publishNow()
      }
    }

    const runGroup = async (group: TurnTask[]): Promise<void> => {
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

      await Promise.all(waiting.filter((task) => task.state === 'waiting').map((task) => runTask(task)))
      if (!controller.signal.aborted) checkpoint()
      else publishNow()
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
      const log = new RunLog(
        store.logPath(logId),
        [
          'Nucleus local checker log',
          `model: ${model}`,
          `endpoint: ${settings.checker.baseUrl}`,
          `project: ${project.path}`,
          `started: ${new Date().toISOString()}`,
          ''
        ].join('\n')
      )
      turn.checker = { state: 'working', model, commands: [], logId, startedAt: new Date().toISOString() }
      publishNow()

      const checks = detectProjectChecks(project.path)
      const commands = await runProjectChecks(project.path, checks, log, controller.signal)
      turn.checker.commands = commands
      if (controller.signal.aborted) {
        turn.checker.state = 'skipped'
        turn.checker.note = 'Stopped by you.'
        turn.checker.durationMs = Date.now() - started
        publishNow()
        return
      }
      if (checks.length === 0) {
        log.line('event', 'No typecheck, lint, test or build scripts were found in package.json.')
      }
      const prompt = buildCheckerPrompt({
        userMessage: turn.userMessage,
        planSummary: turn.router?.summary ?? '',
        findings: (turn.findings ?? []).filter((finding) => finding.role === 'work' || finding.role === 'research'),
        changedFiles,
        checks: commands,
        checkerNote:
          checks.length === 0
            ? 'No typecheck, lint, test or build scripts exist in this project. Do a short sanity review from the reports and changed files.'
            : undefined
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
          fixRound.error = `${AGENT_META[worker].name} has no executable path for a fix round.`
          publishNow()
          break
        }
        const fixTask: TurnTask = {
          agent: worker,
          state: 'working',
          role: 'work',
          title: `Fix round ${round}`,
          instructions: fixText,
          output: '',
          startedAt: fixRound.startedAt
        }
        const team = turn.tasks
          .filter((item) => item.role && item.title)
          .map((item) => ({ agent: item.agent, role: item.role!, title: item.title! }))
        const previousReview = turn.findings!.filter((f) => f.agent === reviewer).at(-1)
        const fixPrompt = buildWorkerPrompt({
          agent: worker,
          role: 'work',
          title: `Fix round ${round}: ${lastReview.title ?? 'Review fix'}`,
          instructions: fixText,
          message: turn.userMessage,
          projectName: project.name,
          projectPath: project.path,
          accessMode: turn.accessMode,
          planSummary: turn.router?.summary ?? 'Complete the user request.',
          team,
          history,
          digest: currentDigest(worker),
          reviewNotes: `The reviewer (${AGENT_META[reviewer].name}) asked for this fix after reading your work.\n\nReviewer note: ${previousReview?.summary ?? 'See fix instructions above.'}\n\nFix request:\n${fixText}`
        })
        const fixResult = await runAttempt(fixTask, fixPrompt, `fix${round}`, `Fix round ${round} (${AGENT_META[worker].name})`)
        fixRound.logId = fixResult.logId
        fixRound.fixDurationMs = fixResult.durationMs
        if (!fixResult.ok) {
          fixRound.state = controller.signal.aborted ? 'skipped' : 'failed'
          fixRound.error = fixTask.stateReason ?? fixTask.error ?? 'The fix round failed.'
          turn.board = markBoardTask(turn.board ?? [], worker, 'blocked', fixRound.error)
          publishNow()
          break
        }
        fixRound.state = 'done'
        fixRound.result = fixResult.cleanOutput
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
          team,
          history,
          digest: currentDigest(reviewer),
          reviewNotes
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

      const assigned = turn.tasks.filter((task) => task.state === 'waiting')
      const research = assigned.filter((task) => task.role === 'research')
      const work = assigned.filter((task) => task.role === 'work')
      const review = assigned.filter((task) => task.role === 'review')

      // Read-only research and review run together. Edits run one at a time in this folder.
      await runGroup(research)
      for (const task of work) {
        await runGroup([task])
      }

      if (turn.accessMode === 'edit' && work.some((task) => task.state === 'done') && !controller.signal.aborted) {
        await runChecker()
        checkpoint()
      }

      await runGroup(review)
      await runFixLoop(review)

      turn.phase = 'finished'
      turn.status = 'done'
      if (controller.signal.aborted) {
        turn.error = 'Run stopped by you.'
      } else if (!turn.tasks.some((task) => task.state === 'done')) {
        turn.error = 'No assigned agent completed the request. Open the agent logs for details, then try again.'
      }
    } catch (error) {
      turn.phase = 'finished'
      turn.status = 'error'
      turn.error = `Nucleus could not finish this run: ${shortError(error instanceof Error ? error.message : String(error))}`
    } finally {
      if (emitTimer) {
        clearTimeout(emitTimer)
        emitTimer = null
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
