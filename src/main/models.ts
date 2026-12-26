import {
  OLLAMA_BASE_URL,
  OLLAMA_SUGGESTED_MODELS,
  type AgentId,
  type AppSettings,
  type ModelListInput,
  type ModelListResult,
  type ModelOption,
  type TaskRole
} from '@shared/types'
import { runCommand, stripAnsi, resolveExecutable } from './process'
import { codexAppServerRequest, type RpcReply } from './codexRpc'
import { plainAgentError, shortError } from './agents/parsers'
import type { RunLog } from './log'

export const ANTIGRAVITY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
export const CODEX_FALLBACK_EFFORTS = ['low', 'medium', 'high', 'xhigh']

/** Add /v1 when the user gave only an origin such as http://localhost:11434. */
export function normalizeOpenAiBase(baseUrl: string): string {
  const trimmed = (baseUrl || OLLAMA_BASE_URL).trim().replace(/\/+$/, '')
  try {
    const url = new URL(trimmed)
    if (url.pathname === '' || url.pathname === '/') return `${url.origin}/v1`
    return trimmed
  } catch {
    return trimmed
  }
}

export function openAiEndpoint(baseUrl: string): string {
  const base = normalizeOpenAiBase(baseUrl)
  return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`
}

export function ollamaOrigin(baseUrl: string): string {
  try {
    return new URL(normalizeOpenAiBase(baseUrl)).origin
  } catch {
    return OLLAMA_BASE_URL
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function uniqueModels(models: ModelOption[]): ModelOption[] {
  const seen = new Set<string>()
  const result: ModelOption[] = []
  for (const model of models) {
    const id = model.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push({ ...model, id })
  }
  return result
}

/** Read the OpenAI-compatible `/v1/models` reply. */
export function parseOpenAiModels(payload: unknown): ModelOption[] {
  const root = asRecord(payload)
  const data = root && Array.isArray(root.data) ? root.data : []
  const models: ModelOption[] = []
  for (const raw of data) {
    const item = asRecord(raw)
    if (!item || typeof item.id !== 'string') continue
    models.push({ id: item.id })
  }
  return uniqueModels(models).sort((a, b) => a.id.localeCompare(b.id))
}

/** Read the Ollama `/api/tags` reply. */
export function parseOllamaModels(payload: unknown): ModelOption[] {
  const root = asRecord(payload)
  const list = root && Array.isArray(root.models) ? root.models : []
  const models: ModelOption[] = []
  for (const raw of list) {
    const item = asRecord(raw)
    if (!item) continue
    const id = typeof item.name === 'string' ? item.name : typeof item.model === 'string' ? item.model : ''
    if (id) models.push({ id })
  }
  return uniqueModels(models).sort((a, b) => a.id.localeCompare(b.id))
}

/** Read `opencode models` (one provider/model ID per line). */
export function parseOpenCodeModelLines(stdout: string): ModelOption[] {
  const models: ModelOption[] = []
  for (const raw of stripAnsi(stdout).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /\s/.test(line) || !line.includes('/')) continue
    if (/^[a-z]+:\/\//i.test(line)) continue
    models.push({ id: line })
  }
  return uniqueModels(models).sort((a, b) => a.id.localeCompare(b.id))
}

/** Read `agy models` (model slug, then a human label). */
export function parseAgyModelLines(stdout: string): ModelOption[] {
  const models: ModelOption[] = []
  for (const raw of stripAnsi(stdout).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s{2,}|\t+)(.+)$/.exec(line)
    if (match) {
      models.push({ id: match[1], label: match[2].trim() })
      continue
    }
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(line) && line.includes('-')) models.push({ id: line })
  }
  return uniqueModels(models)
}

/** Read the Codex app-server `model/list` result, including per-model effort levels. */
export function parseCodexModelList(result: unknown): ModelOption[] {
  const root = asRecord(result)
  const data = root && Array.isArray(root.data) ? root.data : []
  const models: ModelOption[] = []
  for (const raw of data) {
    const item = asRecord(raw)
    if (!item || item.hidden === true) continue
    const id = typeof item.model === 'string' && item.model ? item.model : typeof item.id === 'string' ? item.id : ''
    if (!id) continue
    const efforts: string[] = []
    if (Array.isArray(item.supportedReasoningEfforts)) {
      for (const entry of item.supportedReasoningEfforts) {
        const record = asRecord(entry)
        const value =
          typeof record?.reasoningEffort === 'string'
            ? record.reasoningEffort
            : typeof entry === 'string'
              ? entry
              : ''
        if (value && !efforts.includes(value)) efforts.push(value)
      }
    }
    const option: ModelOption = { id }
    if (typeof item.displayName === 'string' && item.displayName.trim()) option.label = item.displayName.trim()
    if (efforts.length > 0) option.efforts = efforts
    if (typeof item.defaultReasoningEffort === 'string') option.defaultEffort = item.defaultReasoningEffort
    if (item.isDefault === true) option.isDefault = true
    models.push(option)
  }
  return uniqueModels(models)
}

/** Effort levels that apply to one Codex model (or the default model). */
export function codexEffortsForModel(models: ModelOption[], modelId: string): string[] {
  if (models.length === 0) return CODEX_FALLBACK_EFFORTS
  const chosen =
    models.find((model) => model.id === modelId) ??
    (modelId ? undefined : (models.find((model) => model.defaultEffort) ?? models[0]))
  if (chosen?.efforts && chosen.efforts.length > 0) return chosen.efforts
  return CODEX_FALLBACK_EFFORTS
}

export function effortsForSlot(agent: AgentId | 'checker' | 'router-openai', models: ModelOption[], modelId: string): string[] {
  if (agent === 'codex' || agent === 'router-openai') {
    return agent === 'codex' || agent === 'router-openai' ? codexEffortsForModel(models, modelId) : []
  }
  if (agent === 'antigravity') return ANTIGRAVITY_EFFORTS
  return []
}

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 4500): Promise<unknown> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return (await response.json()) as unknown
}

export async function listOllamaModels(baseUrl = OLLAMA_BASE_URL): Promise<ModelListResult> {
  const origin = ollamaOrigin(baseUrl)
  let lastError = ''
  try {
    const models = parseOllamaModels(await fetchJson(`${origin}/api/tags`))
    if (models.length > 0) return { models, source: `Ollama at ${origin}` }
    lastError = 'Ollama answered, but no models are installed.'
  } catch (error) {
    lastError = `Ollama did not answer at ${origin}: ${shortError(error instanceof Error ? error.message : String(error), 120)}`
  }
  try {
    const models = parseOpenAiModels(await fetchJson(`${normalizeOpenAiBase(baseUrl)}/models`))
    if (models.length > 0) return { models, source: `Ollama at ${origin}` }
  } catch {
    // The /api/tags error is the clearer one.
  }
  return {
    models: OLLAMA_SUGGESTED_MODELS.map((id) => ({ id })),
    source: 'Suggested local models',
    note: `${lastError} Suggested names are shown. Start Ollama or run \`ollama pull <name>\` to use them.`
  }
}

export async function listEndpointModels(baseUrl: string, apiKey?: string | null): Promise<ModelListResult> {
  const base = normalizeOpenAiBase(baseUrl)
  const headers: Record<string, string> = {}
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`
  try {
    const models = parseOpenAiModels(await fetchJson(`${base}/models`, { headers }))
    if (models.length > 0) return { models, source: `${base}/models` }
    return { models: [], source: `${base}/models`, note: 'The endpoint returned no models. Type a model name instead.' }
  } catch (error) {
    const message = shortError(error instanceof Error ? error.message : String(error), 140)
    return {
      models: [],
      source: `${base}/models`,
      note: `Could not list models (${message}). Type a model name instead.`
    }
  }
}

/** Model list per executable for this app session, so the router and intent calls read it once. */
const codexModelCache = new Map<string, ModelOption[]>()

/** Clear the per-session Codex model cache (used by tests). */
export function clearCodexModelCache(): void {
  codexModelCache.clear()
}

/** A plain-word reason for a failed Codex model list. Raw JSON is never returned. */
function codexListReason(message: string): string {
  const clean = plainAgentError(message).replace(/\s+/g, ' ').trim()
  if (/did not answer in time|timed? ?out|timeout|ETIMEDOUT/i.test(clean)) return 'timed out'
  const short = shortError(clean, 120)
  if (!short || /[{}]/.test(short)) return 'the list could not be read'
  return short.replace(/[.]+$/, '')
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export interface CodexModelListDeps {
  request?: typeof codexAppServerRequest
  timeoutMs?: number
  retryDelayMs?: number
}

export async function listCodexModels(executable: string, deps: CodexModelListDeps = {}): Promise<ModelListResult> {
  const cached = codexModelCache.get(executable)
  if (cached && cached.length > 0) {
    return { models: cached.map((model) => ({ ...model })), source: 'Codex CLI' }
  }
  const request = deps.request ?? codexAppServerRequest
  const timeoutMs = deps.timeoutMs ?? 12_000
  const ask = (): Promise<RpcReply> => request(executable, 'model/list', { limit: 100, includeHidden: false }, timeoutMs)
  let reply: RpcReply
  try {
    reply = await ask()
    if (reply.error && codexListReason(reply.error) === 'timed out') {
      if (deps.retryDelayMs !== 0) await pause(deps.retryDelayMs ?? 300)
      reply = await ask()
    }
  } catch (error) {
    reply = { error: error instanceof Error ? error.message : String(error) }
  }
  if (reply.error) {
    return {
      models: [],
      source: 'Codex CLI',
      note: `Could not read the Codex model list (${codexListReason(reply.error)}).`
    }
  }
  const models = parseCodexModelList(reply.result)
  if (models.length === 0) {
    return {
      models: [],
      source: 'Codex CLI',
      note: 'Codex reported no models for this account.'
    }
  }
  codexModelCache.set(executable, models)
  return { models, source: 'Codex CLI' }
}

/** Pick a Codex model the signed-in account offers, or the supported default. */
export function pickCodexModel(configuredModel: string, models: ModelOption[]): { model: string; fallback?: string } {
  const wanted = configuredModel.trim()
  if (models.length === 0) return { model: wanted }
  if (!wanted) return { model: '' }
  if (models.some((model) => model.id === wanted)) return { model: wanted }
  const fallback = models.find((model) => model.isDefault) ?? models[0]
  return { model: fallback.id, fallback: fallback.id }
}

export interface CodexModelRunDeps {
  list?: (executable: string) => Promise<ModelListResult>
}

/**
 * Resolve the Codex model for a run. If the list cannot be read, the run keeps
 * the configured model and writes one plain line. A model the account does not
 * offer falls back to the account default with one plain line.
 */
export async function resolveCodexModelForRun(
  executable: string,
  configuredModel: string,
  log: Pick<RunLog, 'line'>,
  deps: CodexModelRunDeps = {}
): Promise<string> {
  const wanted = configuredModel.trim()
  const list = deps.list ?? ((exe: string) => listCodexModels(exe))
  const using = wanted || 'the Codex default'
  let result: ModelListResult
  try {
    result = await list(executable)
  } catch (error) {
    const reason = codexListReason(error instanceof Error ? error.message : String(error))
    result = { models: [], source: 'Codex CLI', note: `Could not read the Codex model list (${reason}).` }
  }
  if (!result || !Array.isArray(result.models) || result.models.length === 0) {
    const note = (result?.note ?? '').replace(/\s+/g, ' ').trim()
    const timedOut = /\btimed out\b/i.test(note) || /^Could not read the Codex model list \(timed out\)/.test(note)
    const noModels = /no models/i.test(note)
    const line = timedOut
      ? `Could not read the Codex model list (timed out); using ${using} as set.`
      : noModels
        ? `Codex reports no models for this account; using ${using} as set.`
        : `Could not read the Codex model list; using ${using} as set.`
    log.line('event', line)
    return wanted
  }
  const pick = pickCodexModel(wanted, result.models)
  if (pick.fallback) {
    log.line('event', `Codex does not offer ${wanted} on this account, using ${pick.fallback}.`)
  }
  return pick.model
}

export async function listOpenCodeModels(executable: string, cwd?: string): Promise<ModelListResult> {
  const result = await runCommand(executable, ['models'], { timeoutMs: 20_000, cwd })
  const models = result.code === 0 ? parseOpenCodeModelLines(result.stdout) : []
  if (models.length > 0) return { models, source: 'opencode models' }
  const detail =
    result.spawnError || result.timedOut
      ? 'the command did not finish'
      : shortError(result.stderr || result.stdout || 'no models were printed', 120)
  return {
    models: [],
    source: 'opencode models',
    note: `OpenCode did not report a model list (${detail}). Type a provider/model name instead.`
  }
}

export async function listAgyModels(executable: string): Promise<ModelListResult> {
  const result = await runCommand(executable, ['models'], { timeoutMs: 20_000 })
  const models = result.code === 0 ? parseAgyModelLines(result.stdout) : []
  if (models.length > 0) return { models, source: 'agy models' }
  const detail =
    result.spawnError || result.timedOut
      ? 'the command did not finish'
      : shortError(result.stderr || result.stdout || 'no models were printed', 120)
  return {
    models: [],
    source: 'agy models',
    note: `Antigravity did not report a model list (${detail}). Type a model slug instead.`
  }
}

/** Resolve the model list for one settings picker. */
export async function listModelsFor(
  input: ModelListInput,
  settings: AppSettings,
  apiKey: string | null
): Promise<ModelListResult> {
  try {
    if (input.kind === 'checker') {
      return await listOllamaModels(input.baseUrl || settings.checker.baseUrl || OLLAMA_BASE_URL)
    }
    if (input.kind === 'ollama') {
      return await listOllamaModels(input.baseUrl || settings.router.baseUrl || OLLAMA_BASE_URL)
    }
    if (input.kind === 'openai-compatible') {
      return await listEndpointModels(input.baseUrl || settings.router.baseUrl, input.apiKey || apiKey)
    }
    if (input.kind === 'router') {
      if (settings.router.kind === 'codex') {
        const executable = resolveExecutable('codex', settings.agentPaths.codex)
        if (!executable) return { models: [], source: 'Codex CLI', note: 'Codex CLI was not found.' }
        return await listCodexModels(executable)
      }
      if (settings.router.kind === 'ollama') {
        return await listOllamaModels(input.baseUrl || settings.router.baseUrl || OLLAMA_BASE_URL)
      }
      return await listEndpointModels(input.baseUrl || settings.router.baseUrl, input.apiKey || apiKey)
    }
    if (input.kind === 'freebuff') {
      return { models: [], source: 'Freebuff CLI', note: 'Freebuff has no model list or model flag in this build.' }
    }
    const executable = resolveExecutable(input.kind, settings.agentPaths[input.kind as AgentId])
    if (!executable) {
      return { models: [], source: `${input.kind}`, note: 'The CLI was not found. Set its path in Settings.' }
    }
    if (input.kind === 'codex') return await listCodexModels(executable)
    if (input.kind === 'opencode') return await listOpenCodeModels(executable)
    return await listAgyModels(executable)
  } catch (error) {
    return {
      models: [],
      source: 'model list',
      note: `Could not read a model list: ${shortError(error instanceof Error ? error.message : String(error), 160)}`
    }
  }
}

/** The model and effort a worker or reviewer should use for one task. */
export function modelForTask(
  settings: AppSettings,
  agent: AgentId,
  role: TaskRole
): { model: string; effort: string } {
  const isReviewer = role === 'review' && settings.reviewer.agent === agent
  const model = isReviewer
    ? settings.reviewer.model.trim() || settings.models[agent]?.trim() || ''
    : settings.models[agent]?.trim() || ''
  const effort = isReviewer ? settings.reviewer.effort.trim() || '' : settings.efforts[agent]?.trim() || ''
  return { model, effort }
}

export function routerModel(settings: AppSettings): string {
  return settings.router.kind === 'codex' ? settings.router.codexModel.trim() : settings.router.model.trim()
}

export function routerEffort(settings: AppSettings): string {
  return settings.router.kind === 'codex' ? settings.router.effort.trim() : ''
}
