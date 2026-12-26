import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  AGENT_IDS,
  AGENT_META,
  OLLAMA_BASE_URL,
  type AccessMode,
  type AgentId,
  type AppSettings,
  type RouterSettings,
  type TaskDifficulty,
  type TaskRole
} from '@shared/types'
import { normalizeDifficulty, rebalancePlan } from '@shared/routing'
import { openAiEndpoint, resolveCodexModelForRun, routerEffort, routerModel } from './models'
import { runStreamingCli, formatDuration } from './agents/run'
import { CODEX_APPROVAL_ARGS, CodexStream, classifyFailure, plainAgentError, shortError } from './agents/parsers'
import type { RunLog } from './log'
import { parseJsonLoose } from './usage'
import { friendlySpawnError, removeTempFile, resolveExecutable, writeTempFile } from './process'

export interface PlanTask {
  agent: AgentId
  role: TaskRole
  title: string
  instructions: string
  difficulty?: TaskDifficulty
  /** Plain words for why this agent got this task. */
  why?: string
}

export interface RoutePlan {
  summary: string
  tasks: PlanTask[]
}

export interface RouteInput {
  message: string
  projectName: string
  projectPath: string
  accessMode: AccessMode
  readyAgents: AgentId[]
  history: string
  /** Plain-text brief of what the user really wants, from the intent step. */
  brief?: string
  preferredReviewer?: AgentId
  settings: AppSettings
  /** Decrypted key for the OpenAI-compatible router. Never logged or persisted here. */
  apiKey: string | null
  codexExecutable?: string
  userDataDir: string
  log: RunLog
  signal: AbortSignal
}

export class RouterError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RouterError'
  }
}

export const ROUTER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'tasks'],
  properties: {
    summary: { type: 'string' },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['agent', 'role', 'difficulty', 'title', 'instructions'],
        properties: {
          agent: { type: 'string', enum: [...AGENT_IDS] },
          role: { type: 'string', enum: ['research', 'work', 'review'] },
          difficulty: { type: 'string', enum: ['deep', 'light'] },
          title: { type: 'string' },
          instructions: { type: 'string' }
        }
      }
    }
  }
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

export function routerLabel(router: RouterSettings): string {
  const effort = router.kind === 'codex' && router.effort ? ` · ${router.effort}` : ''
  if (router.kind === 'codex') return `Codex · ${router.codexModel || 'default model'}${effort}`
  if (router.kind === 'ollama') return `Ollama · ${router.model || 'no model set'}`
  return `${router.model || 'No model set'} · ${hostOf(router.baseUrl)}`
}

export function buildRouterPrompt(
  input: Pick<
    RouteInput,
    'message' | 'projectName' | 'projectPath' | 'accessMode' | 'readyAgents' | 'history' | 'brief' | 'preferredReviewer'
  >
): string {
  const access = input.accessMode === 'edit' ? 'EDIT FILES' : 'READ ONLY'
  const agents = input.readyAgents
    .map((id) => {
      const meta = AGENT_META[id]
      const note =
        id === 'freebuff'
          ? 'Freebuff (DeepSeek), interactive CLI driven by the app. Strong for hard reasoning and heavy code; least reliable in automation, so use it after Codex for heavy work and never make the plan depend on it alone'
          : id === 'codex'
            ? 'OpenAI Codex (ChatGPT). Strongest for hard reasoning, architecture, tricky debugging, risky edits and deep review'
            : id === 'opencode'
              ? 'OpenCode CLI; fast and flexible. Best for light, quick, mechanical work, file lookups, summaries and small edits'
              : 'Antigravity CLI; fast for light, quick work, broad reads and short checks. Good for heavy work only when the hard agents cannot run'
      return `- ${id} (${meta.name}): ${note}.`
    })
    .join('\n')
  const reviewer = input.preferredReviewer
    ? `Preferred reviewer: ${input.preferredReviewer} (${AGENT_META[input.preferredReviewer].name}). When a review task is needed and this agent can run, assign the review to it.`
    : ''

  return [
    'You are the router model inside Nucleus, a desktop coding cockpit.',
    'Read the request and split it among the available coding agents. Return only one JSON object. No markdown and no commentary.',
    '',
    'Output shape:',
    '{"summary":"one short sentence describing the plan","tasks":[{"agent":"opencode","role":"research|work|review","difficulty":"deep|light","title":"short task title","instructions":"self-contained instructions for the agent"}]}',
    '',
    `Project: ${input.projectName} (${input.projectPath})`,
    `Access for this run: ${access}`,
    input.accessMode === 'read-only'
      ? 'No agent may change files in this run. Use only role "research" or "review". Do not use role "work".'
      : 'Role "work" may change files in the project. Use it only when the request needs changes. Research and review tasks are read-only.',
    `Agents that can run now:\n${agents}`,
    ...(reviewer ? [reviewer] : []),
    'A separate local checker slot runs build, tests and lint after edits, when it is enabled. Do not assign a full review task just to run build or tests; use a full review task for code quality, bugs and missing cases.',
    '',
    'Rules:',
    '- Route by task difficulty. Heavy reasoning, architecture, hard debugging, risky edits and deep review go to Freebuff (DeepSeek) or Codex (ChatGPT). Light, quick, mechanical work goes to OpenCode or Antigravity, which are faster.',
    '- Use only the listed agent ids. At most one task per agent.',
    '- Use the agents that fit the work. Do not send every task to Codex. When the request has separate steps, split it into 2 to 4 tasks (for example research, work and review) and give each task the agent that fits it best.',
    '- One creative deliverable such as a motion video, animation, image, logo, poster or song is one work task for one agent. Do not split it between agents or break it into separate work tasks.',
    '- Task instructions are a short guide. Keep the user\'s full request and detail. Do not add limits, tools bans or extra assumptions the user did not state. Do not tell a work task to stay read-only.',
    '- Mark each task with difficulty: "deep" for hard reasoning, risky edits and deep review; "light" for quick lookups, summaries, mechanical edits and short checks.',
    '- A small, single-step request gets one task. A multi-step request should give work to more than one ready agent when the agents have fitting roles.',
    '- Roles run in this order: research tasks in parallel (read-only), then work tasks one at a time (they may edit the project), then review tasks in parallel (read-only).',
    '- A review task reads the project and the work result after the work tasks finish. It can send a fix task back to the worker, so name the files and checks it should verify.',
    '- Research tasks leave notes on a shared task board and in shared findings. Work and review tasks see those notes, so research should state findings, files and open questions clearly.',
    '- Give each agent a clear, self-contained task. State what to inspect, change or verify, and what to report. Do not include secrets.',
    '- The work tasks edit the same project folder one after another. Do not ask two agents to change the same area in conflicting ways.',
    '- If the request is only a question, use research or review only.',
    '',
    input.history ? `Earlier in this chat (for context only):\n${input.history}\n` : '',
    ...(input.brief
      ? ['Intent brief (what the user really wants; aim the tasks at this):', input.brief, '']
      : []),
    'User request:',
    input.message
  ]
    .filter((line) => line !== '')
    .join('\n')
}

/** Validate and clean the router's JSON. It never accepts an agent that is not ready. */
export function validatePlan(
  raw: unknown,
  readyAgents: AgentId[],
  accessMode: AccessMode
): RoutePlan {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RouterError('The router returned something that is not a JSON plan.')
  }
  const data = raw as { summary?: unknown; tasks?: unknown }
  if (!Array.isArray(data.tasks)) {
    throw new RouterError('The router plan has no task list.')
  }
  const ready = new Set(readyAgents)
  const used = new Set<AgentId>()
  const tasks: PlanTask[] = []
  for (const item of data.tasks) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    const agent = value.agent as AgentId
    if (!AGENT_IDS.includes(agent) || !ready.has(agent) || used.has(agent)) continue
    const roleInput = value.role
    if (roleInput !== 'research' && roleInput !== 'work' && roleInput !== 'review') continue
    const title = typeof value.title === 'string' ? value.title.trim().slice(0, 120) : ''
    let instructions = typeof value.instructions === 'string' ? value.instructions.trim().slice(0, 6000) : ''
    if (!title || !instructions) continue
    let role: TaskRole = roleInput
    // Defence in depth: read-only mode can never turn a work assignment into an edit.
    if (role === 'work' && accessMode === 'read-only') {
      role = 'research'
      instructions = `Do not change any files. Investigate and report only.\n\n${instructions}`
    }
    used.add(agent)
    const difficulty = normalizeDifficulty(value.difficulty, role)
    tasks.push({ agent, role, title, instructions, difficulty })
  }
  if (tasks.length === 0) {
    throw new RouterError('The router did not give a valid task to any ready agent.')
  }
  const summaryInput = typeof data.summary === 'string' ? data.summary.trim() : ''
  const summary =
    summaryInput.slice(0, 500) ||
    `Assigned ${tasks.map((task) => AGENT_META[task.agent].name).join(', ')}.`
  return { summary, tasks }
}

export function parsePlanText(
  text: string,
  readyAgents: AgentId[],
  accessMode: AccessMode
): RoutePlan {
  const raw = parseJsonLoose(text)
  if (raw === null) throw new RouterError('The router reply was not valid JSON.')
  return validatePlan(raw, readyAgents, accessMode)
}

/**
 * Read the router JSON as task descriptions, then hand each task to a fitting
 * ready agent. The model's agent field is only a hint, so one model cannot send
 * all work to Codex. Every task gets a plain-words reason.
 */
export function rebalanceRoutePlan(
  plan: RoutePlan,
  readyAgents: AgentId[],
  preferredReviewer?: AgentId
): RoutePlan {
  const routed = rebalancePlan(plan.tasks, { readyAgents, preferredReviewer })
  if (routed.length === 0) {
    throw new RouterError('The router did not give a valid task to any ready agent.')
  }
  return {
    summary:
      plan.summary ||
      `Assigned ${routed.map((task) => AGENT_META[task.agent].name).join(', ')}.`,
    tasks: routed.map((task) => ({
      agent: task.agent,
      role: task.role,
      title: task.title,
      instructions: task.instructions,
      difficulty: task.difficulty,
      why: task.why
    }))
  }
}

/**
 * Parse a router reply for a real run. Unlike validatePlan, it keeps every valid
 * task even when the model named the same agent twice, then the routing policy
 * spreads the tasks across the ready agents.
 */
export function parsePlanForRoute(
  text: string,
  readyAgents: AgentId[],
  accessMode: AccessMode,
  preferredReviewer?: AgentId
): RoutePlan {
  const raw = parseJsonLoose(text)
  if (raw === null) throw new RouterError('The router reply was not valid JSON.')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RouterError('The router returned something that is not a JSON plan.')
  }
  const data = raw as { summary?: unknown; tasks?: unknown }
  if (!Array.isArray(data.tasks)) {
    throw new RouterError('The router plan has no task list.')
  }
  const tasks: PlanTask[] = []
  for (const item of data.tasks) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    const roleInput = value.role
    if (roleInput !== 'research' && roleInput !== 'work' && roleInput !== 'review') continue
    const title = typeof value.title === 'string' ? value.title.trim().slice(0, 120) : ''
    let instructions = typeof value.instructions === 'string' ? value.instructions.trim().slice(0, 6000) : ''
    if (!title || !instructions) continue
    let role: TaskRole = roleInput
    if (role === 'work' && accessMode === 'read-only') {
      role = 'research'
      instructions = `Do not change any files. Investigate and report only.\n\n${instructions}`
    }
    tasks.push({
      agent: AGENT_IDS.includes(value.agent as AgentId) ? (value.agent as AgentId) : 'codex',
      role,
      title,
      instructions,
      difficulty: normalizeDifficulty(value.difficulty, role)
    })
  }
  if (tasks.length === 0) {
    throw new RouterError('The router did not give a valid task to any ready agent.')
  }
  const summaryInput = typeof data.summary === 'string' ? data.summary.trim() : ''
  return rebalanceRoutePlan(
    {
      summary: summaryInput.slice(0, 500),
      tasks
    },
    readyAgents,
    preferredReviewer
  )
}

/** Plain-word text for a router failure. JSON error bodies are unwrapped. */
export function routerFailureMessage(message: string, detail = ''): string {
  const raw = detail ? `${message} ${detail}` : message
  const clean = plainAgentError(raw)
  const kind = classifyFailure(clean)
  if (kind === 'rate_limit') {
    return 'The router model is out of usage. Choose another router in Settings, then try again.'
  }
  if (kind === 'auth') {
    return 'The router model is not signed in. Sign in again or choose another router in Settings.'
  }
  return shortError(clean, 700)
}

function routerFailure(message: string, detail = ''): RouterError {
  return new RouterError(routerFailureMessage(message, detail))
}

export interface RouterCodexArgsInput {
  schemaFile: string
  outputFile: string
  model?: string
  effort?: string
}

/** Codex arguments for the router step. It never asks for human approval. */
export function buildRouterCodexArgs(input: RouterCodexArgsInput): string[] {
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '-s',
    'read-only',
    ...CODEX_APPROVAL_ARGS,
    '--output-schema',
    input.schemaFile,
    '--output-last-message',
    input.outputFile,
    ...(input.model ? ['-m', input.model] : []),
    ...(input.effort ? ['-c', `model_reasoning_effort=${input.effort}`] : []),
    '-'
  ]
}

async function routeWithCodex(input: RouteInput): Promise<RoutePlan> {
  const prompt = buildRouterPrompt(input)
  const suffix = crypto.randomUUID()
  const workDir = path.join(input.userDataDir, 'router-work')
  const schemaFile = writeTempFile(workDir, `schema-${suffix}.json`, JSON.stringify(ROUTER_JSON_SCHEMA))
  const outputFile = path.join(workDir, `plan-${suffix}.json`)
  const executable = input.codexExecutable ?? resolveExecutable('codex', input.settings.agentPaths.codex) ?? 'codex'
  const model = await resolveCodexModelForRun(executable, routerModel(input.settings), input.log)
  const args = buildRouterCodexArgs({
    schemaFile,
    outputFile,
    model,
    effort: routerEffort(input.settings)
  })
  const stream = new CodexStream()
  try {
    const result = await runStreamingCli({
      executable,
      args,
      cwd: path.dirname(schemaFile),
      input: prompt,
      timeoutMs: 180_000,
      signal: input.signal,
      log: input.log,
      promptLength: prompt.length,
      onStdoutLine: (line) => stream.push(line)
    })
    if (input.signal.aborted) throw new RouterError('The run was stopped before the router finished.')
    if (result.timedOut) throw new RouterError('The router model did not answer within 3 minutes.')
    if (result.spawnError) throw new RouterError(friendlySpawnError('Codex', result.spawnError))
    const streamError = stream.error()
    if (streamError) throw routerFailure(`Codex router failed: ${streamError}`, result.stderr)
    if (result.code !== 0) {
      throw routerFailure(`Codex router exited with code ${result.code ?? 'unknown'}.`, result.stderr || result.stdout)
    }
    let text = ''
    try {
      text = fs.readFileSync(outputFile, 'utf8')
    } catch {
      text = stream.text()
    }
    if (!text.trim()) throw new RouterError('The router finished without returning a plan.')
    return parsePlanForRoute(text, input.readyAgents, input.accessMode, input.preferredReviewer)
  } finally {
    removeTempFile(schemaFile)
    removeTempFile(outputFile)
  }
}

async function routeWithCompatibleEndpoint(input: RouteInput): Promise<RoutePlan> {
  const router = input.settings.router
  const model = routerModel(input.settings)
  const rawBase = router.kind === 'ollama' ? router.baseUrl.trim() || OLLAMA_BASE_URL : router.baseUrl.trim()
  if (!model) {
    throw new RouterError(
      router.kind === 'ollama'
        ? 'No Ollama router model is set. Open Settings, load the local models and pick one.'
        : 'No router model is set. Open Settings and enter the model name for your OpenAI-compatible endpoint.'
    )
  }
  let base: URL
  try {
    base = new URL(rawBase)
  } catch {
    throw new RouterError('The router base URL is not valid. Open Settings and check it.')
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new RouterError('The router base URL must start with http:// or https://.')
  }
  const endpoint = openAiEndpoint(rawBase)
  const key = input.apiKey
  const prompt = buildRouterPrompt(input)
  input.log.line('event', `POST ${endpoint}`)
  input.log.line('event', `model: ${model}`)
  input.log.line('event', `thinking level: not sent (OpenAI-compatible endpoints have no effort field here)`)
  input.log.line('event', `auth header: ${key ? 'bearer key from local credential storage' : 'none'}`)

  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {})
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content:
              'You are the router model inside Nucleus. Reply with one JSON object only. No markdown, no commentary.'
          },
          { role: 'user', content: prompt }
        ],
        temperature: 0,
        stream: false
      }),
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(90_000)])
    })
  } catch (error) {
    if (input.signal.aborted) throw new RouterError('The run was stopped before the router finished.')
    const message = error instanceof Error ? error.message : String(error)
    throw new RouterError(`Could not reach the router endpoint at ${hostOf(rawBase)}: ${shortError(message, 220)}`)
  }
  const bodyText = await response.text()
  input.log.line('event', `HTTP ${response.status}`)
  input.log.line('stdout', bodyText.slice(0, 6000))
  if (!response.ok) {
    throw routerFailure(`The router endpoint returned HTTP ${response.status}.`, bodyText.slice(0, 1200))
  }
  let payload: unknown
  try {
    payload = JSON.parse(bodyText)
  } catch {
    throw new RouterError('The router endpoint returned a reply that is not JSON.')
  }
  const record = payload as { choices?: Array<{ message?: { content?: unknown } }> }
  const content = record.choices?.[0]?.message?.content
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    text = content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('')
  }
  if (!text.trim()) throw new RouterError('The router endpoint returned an empty answer.')
  return parsePlanForRoute(text, input.readyAgents, input.accessMode, input.preferredReviewer)
}

export interface RouteResult {
  plan: RoutePlan
  label: string
  durationMs: number
}

export async function createPlan(input: RouteInput): Promise<RouteResult> {
  const started = Date.now()
  const label = routerLabel(input.settings.router)
  input.log.line('event', `router: ${label}`)
  let plan: RoutePlan
  if (input.settings.router.kind === 'openai-compatible' || input.settings.router.kind === 'ollama') {
    plan = await routeWithCompatibleEndpoint(input)
  } else {
    plan = await routeWithCodex(input)
  }
  input.log.line('event', `router finished in ${formatDuration(Date.now() - started)}; ${plan.tasks.length} task(s) assigned.`)
  return { plan, label, durationMs: Date.now() - started }
}
