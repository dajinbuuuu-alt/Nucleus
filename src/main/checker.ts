import fs from 'node:fs'
import path from 'node:path'
import type { CheckerCommandResult, CheckerSettings, Finding } from '@shared/types'
import { oneLine, runCommand } from './process'
import { openAiEndpoint } from './models'
import { formatDuration } from './agents/run'
import type { RunLog } from './log'

export interface ProjectCheck {
  name: string
  script: string
}

const SCRIPT_ORDER = ['typecheck', 'lint', 'test', 'build']
const CHECK_TIMEOUT_MS = 120_000

/** Find the small mechanical checks a Node project declares in package.json. */
export function detectProjectChecks(projectPath: string): ProjectCheck[] {
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(path.join(projectPath, 'package.json'), 'utf8'))
  } catch {
    return []
  }
  if (!raw || typeof raw !== 'object') return []
  const scripts = (raw as { scripts?: unknown }).scripts
  if (!scripts || typeof scripts !== 'object') return []
  const record = scripts as Record<string, unknown>
  const checks: ProjectCheck[] = []
  for (const name of SCRIPT_ORDER) {
    const value = record[name]
    if (typeof value === 'string' && value.trim()) checks.push({ name, script: value.trim() })
  }
  return checks
}

function tailOutput(text: string, max = 2200): string {
  const clean = text.replace(/\r/g, '').trim()
  if (clean.length <= max) return clean
  return `…${clean.slice(-max)}`
}

export async function runProjectChecks(
  projectPath: string,
  checks: ProjectCheck[],
  log: RunLog,
  signal: AbortSignal
): Promise<CheckerCommandResult[]> {
  const results: CheckerCommandResult[] = []
  for (const check of checks) {
    if (signal.aborted) break
    const started = Date.now()
    const args = ['run', check.name, '--silent']
    const command = `npm ${args.join(' ')}`
    log.line('event', `checker command: ${command} (${check.script})`)
    const result = await runCommand('npm', args, {
      cwd: projectPath,
      timeoutMs: CHECK_TIMEOUT_MS,
      env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' }
    })
    const durationMs = Date.now() - started
    const output = tailOutput(`${result.stdout}\n${result.stderr}`)
    const entry: CheckerCommandResult = {
      name: check.name,
      command,
      code: result.timedOut ? null : result.code,
      durationMs,
      output: result.timedOut ? `${output}\n[timed out after ${formatDuration(CHECK_TIMEOUT_MS)}]`.trim() : output
    }
    results.push(entry)
    log.line('event', `checker result: ${check.name} exited with ${entry.code ?? 'timeout'} in ${formatDuration(durationMs)}`)
    if (output) log.line('stdout', output)
    if (signal.aborted) break
  }
  return results
}

export interface CheckerPromptInput {
  userMessage: string
  planSummary: string
  /** Plain-text brief of what the user really wants, from the intent step. */
  brief?: string
  findings: Finding[]
  changedFiles: string[]
  checks: CheckerCommandResult[]
  checkerNote?: string
}

export function buildCheckerPrompt(input: CheckerPromptInput): string {
  const findings = input.findings
    .map((item) => `- ${item.agent} (${item.role ?? 'task'}): ${item.title}\n${item.summary.slice(0, 900)}`)
    .join('\n\n')
  const checks = input.checks
    .map((item) => `### ${item.name}: ${item.code === 0 ? 'PASS' : item.code === null ? 'TIMEOUT/CANCELLED' : `FAIL (exit ${item.code})`}\n${item.output.slice(-1600) || '(no output)'}`)
    .join('\n\n')
  return [
    'You are the local checker in Nucleus. You run small mechanical checks and give a short sanity review. You are not the full code reviewer.',
    'Be brief and concrete. Do not invent results that are not in the check output.',
    '',
    `User request: ${input.userMessage}`,
    `Plan: ${input.planSummary}`,
    ...(input.brief ? [`Intent brief (aim the check at this):\n${input.brief}`] : []),
    input.checkerNote ? `Note: ${input.checkerNote}` : '',
    '',
    'Changed files:',
    input.changedFiles.length > 0 ? input.changedFiles.map((file) => `- ${file}`).join('\n') : '- None reported.',
    '',
    'Work reports:',
    findings || '- No work report was recorded.',
    '',
    'Command results:',
    checks || '- No build, test, typecheck or lint script ran.',
    '',
    'Return a short sanity review in plain text, at most 160 words:',
    '1. Did the mechanical checks pass? Name any failed command.',
    '2. List at most three concrete problems or risks you can see in the output.',
    '3. State clearly when the checks do not cover the change, and leave deep code review to the reviewer.'
  ]
    .filter((line) => line !== '')
    .join('\n')
}

function extractChatText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return ''
  const message = (choices[0] as { message?: { content?: unknown } }).message
  const content = message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : ''
      )
      .join('')
  }
  return ''
}

/** Ask one local Ollama model for a short review. No CLI, no token, one HTTP call. */
export async function askLocalModel(
  settings: CheckerSettings,
  prompt: string,
  signal: AbortSignal
): Promise<string> {
  if (!settings.model.trim()) throw new Error('No local checker model is set.')
  const endpoint = openAiEndpoint(settings.baseUrl)
  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: settings.model.trim(),
        messages: [
          {
            role: 'system',
            content: 'You are a concise local checker. Use only the evidence in the user message. Reply in plain text.'
          },
          { role: 'user', content: prompt }
        ],
        temperature: 0,
        stream: false
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
    })
  } catch (error) {
    if (signal.aborted) throw new Error('Stopped by you.')
    throw new Error(`Ollama did not answer at ${endpoint}: ${oneLine(error instanceof Error ? error.message : String(error), 200)}`)
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`Ollama returned HTTP ${response.status} for model ${settings.model.trim()}: ${oneLine(body, 240)}`)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new Error('Ollama returned a reply that is not JSON.')
  }
  const text = extractChatText(payload).trim()
  if (!text) throw new Error('Ollama returned an empty review.')
  return text
}
