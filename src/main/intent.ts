import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { OLLAMA_BASE_URL, type AppSettings, type BriefDepth, type IntentBrief } from '@shared/types'
import { buildIntentPrompt, normalizeBrief } from '@shared/intent'
import { openAiEndpoint, resolveCodexModelForRun, routerEffort, routerModel } from './models'
import { runStreamingCli, formatDuration } from './agents/run'
import { CodexStream, shortError } from './agents/parsers'
import { buildRouterCodexArgs, routerFailureMessage } from './router'
import type { RunLog } from './log'
import { parseJsonLoose } from './usage'
import { resolveExecutable, oneLine, runCommand } from './process'
import { findGit } from './git'

/**
 * The intent step: one small model call before routing. It reads the message,
 * recent chat, notes board and a little about the project folder, then writes
 * the brief that the whole run works from. It never routes or assigns agents.
 */

export interface IntentInput {
  message: string
  history: string
  notes: string
  projectName: string
  projectPath: string
  accessMode: 'read-only' | 'edit'
  /** Overall effort from the chat picker (or the saved router effort). */
  effort: string
  settings: AppSettings
  apiKey: string | null
  codexExecutable?: string
  userDataDir: string
  log: RunLog
  signal: AbortSignal
}

export const INTENT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['whatYouWant', 'requirements', 'doneLooksLike', 'assumptions', 'question', 'defaultAnswer'],
  properties: {
    whatYouWant: { type: 'string' },
    requirements: { type: 'array', items: { type: 'string' } },
    doneLooksLike: { type: 'string' },
    assumptions: { type: 'array', items: { type: 'string' } },
    question: { type: ['string', 'null'] },
    defaultAnswer: { type: 'string' }
  }
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

/** A little about the project folder: the first part of the README and recent commits. */
export async function readProjectContext(folder: string): Promise<{ readme: string; gitLog: string }> {
  let readme = ''
  for (const name of ['README.md', 'readme.md', 'README.txt', 'Readme.md']) {
    try {
      const text = fs.readFileSync(path.join(folder, name), 'utf8').replace(/\r/g, '').trim()
      if (text) {
        readme = text.slice(0, 1200)
        break
      }
    } catch {
      // Try the next README name.
    }
  }
  let gitLog = ''
  try {
    const git = findGit()
    if (git) {
      const result = await runCommand(git, ['-C', folder, 'log', '-5', '--oneline'], {
        timeoutMs: 5000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' }
      })
      if (result.code === 0) gitLog = result.stdout.trim().slice(0, 700)
    }
  } catch {
    gitLog = ''
  }
  return { readme, gitLog }
}

export function parseIntentReply(text: string, depth: BriefDepth, message: string): IntentBrief {
  const raw = parseJsonLoose(text)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('The intent step did not return a brief.')
  }
  return normalizeBrief(raw, depth, message)
}

/** Plain-word text for an intent failure. JSON error bodies are unwrapped. */
export function intentFailureMessage(message: string, detail = ''): string {
  return routerFailureMessage(message, detail)
}

function intentFailure(message: string, detail = ''): Error {
  return new Error(intentFailureMessage(message, detail))
}

export interface IntentCodexArgsInput {
  schemaFile: string
  outputFile: string
  model?: string
  effort?: string
}

/** Codex arguments for the intent read. It never asks for human approval. */
export function buildIntentCodexArgs(input: IntentCodexArgsInput): string[] {
  return buildRouterCodexArgs(input)
}

/** Unique temp files per intent read, so two chats never overwrite each other's brief. */
export function intentWorkFiles(userDataDir: string): { schemaFile: string; outputFile: string } {
  const suffix = crypto.randomUUID()
  return {
    schemaFile: path.join(userDataDir, 'router-work', `intent-schema-${suffix}.json`),
    outputFile: path.join(userDataDir, 'router-work', `intent-${suffix}.json`)
  }
}

async function intentWithCodex(input: IntentInput, prompt: string, depth: BriefDepth): Promise<IntentBrief> {
  const { schemaFile, outputFile } = intentWorkFiles(input.userDataDir)
  fs.mkdirSync(path.dirname(schemaFile), { recursive: true })
  fs.writeFileSync(schemaFile, JSON.stringify(INTENT_JSON_SCHEMA), 'utf8')
  const effort = input.effort || routerEffort(input.settings)
  const executable = input.codexExecutable ?? resolveExecutable('codex', input.settings.agentPaths.codex) ?? 'codex'
  // Use a model this account offers, so the intent read does not fail on an unknown model.
  const model = await resolveCodexModelForRun(executable, routerModel(input.settings), input.log)
  // Same never-approval Codex call as the router, so the intent read cannot wait on a prompt.
  const args = buildIntentCodexArgs({
    schemaFile,
    outputFile,
    model,
    effort
  })
  const stream = new CodexStream()
  try {
    const result = await runStreamingCli({
      executable,
      args,
      cwd: path.dirname(schemaFile),
      input: prompt,
      timeoutMs: 120_000,
      signal: input.signal,
      log: input.log,
      promptLength: prompt.length,
      onStdoutLine: (line) => stream.push(line)
    })
    if (input.signal.aborted) throw new Error('The run was stopped before the intent read finished.')
    if (result.timedOut) throw new Error('The intent read did not answer within 2 minutes.')
    if (result.spawnError) throw new Error(`Could not start the router model for the intent read: ${result.spawnError}`)
    const streamError = stream.error()
    if (streamError) throw intentFailure('The intent read failed:', result.stderr)
    if (result.code !== 0) {
      throw intentFailure(`The intent read exited with code ${result.code ?? 'unknown'}.`, result.stderr || result.stdout)
    }
    let text = ''
    try {
      text = fs.readFileSync(outputFile, 'utf8')
    } catch {
      text = stream.text()
    }
    if (!text.trim()) throw new Error('The intent read finished without a brief.')
    return parseIntentReply(text, depth, input.message)
  } finally {
    fs.rmSync(schemaFile, { force: true })
    fs.rmSync(outputFile, { force: true })
  }
}

async function intentWithCompatibleEndpoint(input: IntentInput, prompt: string, depth: BriefDepth): Promise<IntentBrief> {
  const router = input.settings.router
  const model = routerModel(input.settings)
  const rawBase = router.kind === 'ollama' ? router.baseUrl.trim() || OLLAMA_BASE_URL : router.baseUrl.trim()
  if (!model) throw new Error('No router model is set for the intent read.')
  let base: URL
  try {
    base = new URL(rawBase)
  } catch {
    throw new Error('The router base URL is not valid.')
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new Error('The router base URL must start with http:// or https://.')
  const endpoint = openAiEndpoint(rawBase)
  const key = input.apiKey
  input.log.line('event', `POST ${endpoint}`)
  input.log.line('event', `model: ${model}`)
  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: 'You are the intent planner inside Nucleus. Reply with one JSON object only. No markdown, no commentary.' },
          { role: 'user', content: prompt }
        ],
        temperature: 0,
        stream: false
      }),
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(90_000)])
    })
  } catch (error) {
    if (input.signal.aborted) throw new Error('The run was stopped before the intent read finished.')
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not reach the router endpoint at ${hostOf(rawBase)} for the intent read: ${shortError(message, 220)}`)
  }
  const bodyText = await response.text()
  input.log.line('event', `HTTP ${response.status}`)
  if (!response.ok) throw intentFailure(`The intent read returned HTTP ${response.status}.`, bodyText.slice(0, 800))
  let payload: unknown
  try {
    payload = JSON.parse(bodyText)
  } catch {
    throw new Error('The intent read returned a reply that is not JSON.')
  }
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content
  const text = typeof content === 'string' ? content : ''
  if (!text.trim()) throw new Error('The intent read returned an empty answer.')
  return parseIntentReply(text, depth, input.message)
}

export async function planIntent(input: IntentInput, depth: BriefDepth): Promise<{ brief: IntentBrief; durationMs: number }> {
  const started = Date.now()
  const context = await readProjectContext(input.projectPath)
  const prompt = buildIntentPrompt({
    message: input.message,
    history: input.history,
    notes: input.notes,
    readme: context.readme,
    gitLog: context.gitLog,
    projectName: input.projectName,
    projectPath: input.projectPath,
    accessMode: input.accessMode,
    depth
  })
  input.log.line('event', `intent read: ${depth}`)
  input.log.line('event', `intent prompt (${prompt.length} chars): ${prompt.length > 12_000 ? `${prompt.slice(0, 12_000)}…` : prompt}`)
  const brief =
    input.settings.router.kind === 'openai-compatible' || input.settings.router.kind === 'ollama'
      ? await intentWithCompatibleEndpoint(input, prompt, depth)
      : await intentWithCodex(input, prompt, depth)
  input.log.line('event', `intent read finished in ${formatDuration(Date.now() - started)}`)
  input.log.line('stdout', JSON.stringify(brief))
  return { brief, durationMs: Date.now() - started }
}

/** Overall guard for the intent read: a hang still gives a one-line brief and a plain log line. */
export const INTENT_TIMEOUT_MS = 130_000

export async function planIntentSafely(
  plan: () => Promise<{ brief: IntentBrief; durationMs: number }>,
  message: string,
  depth: BriefDepth,
  log: Pick<RunLog, 'line'>,
  timeoutMs = INTENT_TIMEOUT_MS
): Promise<{ brief: IntentBrief; durationMs: number; failed: boolean; error?: string }> {
  let timer: NodeJS.Timeout | undefined
  try {
    const result = await Promise.race([
      plan(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('The intent read did not finish in time. The run uses your message as written.')),
          timeoutMs
        )
        timer.unref?.()
      })
    ])
    return { ...result, failed: false }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const plain = intentFailureMessage(raw)
    log.line('error', plain)
    return { brief: fallbackBrief(message, depth), durationMs: 0, failed: true, error: plain }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Simple one-line brief used when the intent read fails. The run still goes on. */
export function fallbackBrief(message: string, depth: BriefDepth): IntentBrief {
  const line = oneLine(message, 160) || 'Help with the request.'
  return normalizeBrief(
    {
      whatYouWant: line,
      requirements: [],
      doneLooksLike: '',
      assumptions: ['The intent read did not finish, so this run uses your message as written.']
    },
    depth,
    message
  )
}
