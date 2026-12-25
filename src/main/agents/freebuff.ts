import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { delay, stripAnsi } from '../process'
import {
  extractFreebuffAnswer,
  flattenPrompt,
  freebuffAlreadyRunning,
  freebuffAsksToConfirm,
  freebuffTerminalIsLimited,
  freebuffTerminalNeedsSignIn,
  shortError
} from './parsers'
import { AgentRunError, type AgentAdapter } from './types'

interface PtyExit {
  exitCode: number
  signal?: number
}

interface PtyProcess {
  pid: number
  onData(callback: (data: string) => void): void
  onExit(callback: (event: PtyExit) => void): void
  write(data: string): void
  kill(): void
}

interface PtyModule {
  spawn(file: string, args: string[], options: Record<string, unknown>): PtyProcess
}

const READY_MARKERS = ['enter a coding task or', 'for commands', 'hours remaining']
const READY_TIMEOUT_MS = 60_000

function configDirectory(): string {
  const fromEnv = process.env.FREEBUFF_CONFIG_DIR?.trim()
  return fromEnv || path.join(os.homedir(), '.config', 'manicode')
}

function transcriptFiles(configDir: string): string[] {
  const files: string[] = []
  const projectsDir = path.join(configDir, 'projects')
  let projects: fs.Dirent[]
  try {
    projects = fs.readdirSync(projectsDir, { withFileTypes: true })
  } catch {
    return files
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const chatsDir = path.join(projectsDir, project.name, 'chats')
    let chats: fs.Dirent[]
    try {
      chats = fs.readdirSync(chatsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const chat of chats) {
      if (!chat.isDirectory()) continue
      const file = path.join(chatsDir, chat.name, 'chat-messages.json')
      try {
        if (fs.statSync(file).isFile()) files.push(file)
      } catch {
        // The chat may be written at the same moment we look.
      }
    }
  }
  return files
}

function snapshotTranscripts(configDir: string): Map<string, string> {
  const snapshot = new Map<string, string>()
  for (const file of transcriptFiles(configDir)) {
    try {
      const stat = fs.statSync(file)
      snapshot.set(file, `${stat.mtimeMs}:${stat.size}`)
    } catch {
      // Ignore files that disappear between listing and stat.
    }
  }
  return snapshot
}

interface TranscriptMatch {
  file: string
  found: boolean
  complete: boolean
  answer: string
  mtimeMs: number
}

function findTranscriptMatch(
  configDir: string,
  baseline: Map<string, string>,
  expectedPrompt: string
): TranscriptMatch | null {
  let best: TranscriptMatch | null = null
  for (const file of transcriptFiles(configDir)) {
    let stat: fs.Stats
    try {
      stat = fs.statSync(file)
      if (baseline.get(file) === `${stat.mtimeMs}:${stat.size}`) continue
    } catch {
      continue
    }
    let messages: unknown
    try {
      messages = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    const parsed = extractFreebuffAnswer(messages, expectedPrompt)
    if (!parsed.found) continue
    const candidate: TranscriptMatch = { file, ...parsed, mtimeMs: stat.mtimeMs }
    if (!best) best = candidate
    else if (candidate.complete && !best.complete) best = candidate
    else if (candidate.complete === best.complete && candidate.mtimeMs > best.mtimeMs) best = candidate
  }
  return best
}

async function loadPty(): Promise<PtyModule> {
  try {
    const loaded = (await import('node-pty')) as unknown as { default?: PtyModule } & PtyModule
    const module = loaded.default ?? loaded
    if (typeof module.spawn !== 'function') throw new Error('spawn is missing')
    return module
  } catch (error) {
    throw new AgentRunError(
      'failed',
      `Freebuff needs the interactive terminal module, and it could not load: ${shortError(error instanceof Error ? error.message : String(error))}`
    )
  }
}

/**
 * Freebuff's official CLI is interactive only. Nucleus opens it in a pseudo-terminal
 * (a terminal the app controls), types the prompt, and reads the clean answer from
 * Freebuff's own saved chat file. If any step does not match, this adapter fails
 * and the run continues without Freebuff.
 */
export const freebuffAdapter: AgentAdapter = {
  async run(context) {
    const pty = await loadPty()
    const configDir = configDirectory()
    const prompt = flattenPrompt(context.prompt)
    if (!prompt) throw new AgentRunError('failed', 'Freebuff was given an empty prompt.')

    const baseline = snapshotTranscripts(configDir)
    context.log.line('event', 'Freebuff is interactive only; driving its CLI in a pseudo-terminal.')
    context.log.line('event', `Freebuff config folder: ${configDir}`)
    context.log.line('event', `Existing Freebuff transcript files: ${baseline.size}`)
    context.log.line('event', `Prompt typed as ${prompt.length} characters; terminal output follows.`)

    let process_: PtyProcess
    try {
      const options = {
        name: 'xterm-256color',
        cols: 160,
        rows: 44,
        cwd: context.cwd,
        env: { ...process.env, TERM: 'xterm-256color' }
      }
      if (process.platform === 'win32') {
        // Start cmd.exe, then type the full command into it. This avoids nested
        // quoting problems with .cmd shims and folders that contain spaces.
        process_ = pty.spawn(process.env.ComSpec || 'cmd.exe', [], options)
      } else {
        process_ = pty.spawn(context.executable, ['--cwd', context.cwd], options)
      }
    } catch (error) {
      const message = `Could not open a terminal for Freebuff: ${shortError(error instanceof Error ? error.message : String(error))}`
      context.log.line('error', message)
      throw new AgentRunError('failed', message)
    }

    context.log.line('event', `Freebuff terminal process id: ${process_.pid}`)
    let screen = ''
    let exited = false
    let exitCode: number | null = null
    let closed = false
    let aborted = false

    process_.onData((data) => {
      if (closed) return
      screen = `${screen}${stripAnsi(data)}`.slice(-40_000)
      context.log.raw(data)
    })
    process_.onExit((event) => {
      exited = true
      exitCode = event.exitCode
      context.log.line('event', `Freebuff terminal exited with code ${event.exitCode}.`)
    })
    const onAbort = (): void => {
      aborted = true
      try {
        process_.write('\x03')
      } catch {
        // The terminal may already be closed.
      }
    }
    context.signal.addEventListener('abort', onAbort, { once: true })
    if (context.signal.aborted) onAbort()

    const lowScreen = (): string => screen.toLowerCase()
    const fail = (message: string, kind: 'failed' | 'auth' | 'rate_limit' | 'cancelled' | 'timeout' = 'failed'): never => {
      context.log.line('error', message)
      context.log.line('event', `Last Freebuff screen text: ${shortError(screen.slice(-2500), 2500)}`)
      throw new AgentRunError(kind, message)
    }

    try {
      if (process.platform === 'win32') {
        await delay(350)
        // Quote the executable and folder so spaces and cmd.exe metacharacters stay inert.
        process_.write(`"${context.executable}" --cwd "${context.cwd}"\r`)
        context.log.line('event', `Started in cmd.exe: "${context.executable}" --cwd "${context.cwd}"`)
      }

      const readyDeadline = Date.now() + READY_TIMEOUT_MS
      let ready = false
      while (Date.now() < readyDeadline) {
        if (aborted) throw new AgentRunError('cancelled', 'Stopped by you.')
        const low = lowScreen()
        if (freebuffAlreadyRunning(screen)) {
          fail('Freebuff says another window already holds its live session. Close other Freebuff windows and try again.')
        }
        if (freebuffTerminalNeedsSignIn(screen)) {
          fail('Freebuff needs you to sign in. Run `freebuff login` in a terminal, then refresh agents.', 'auth')
        }
        if (READY_MARKERS.some((marker) => low.includes(marker))) {
          ready = true
          break
        }
        if (exited) {
          fail(`Freebuff exited before its prompt became ready (code ${exitCode ?? 'unknown'}).`)
        }
        await delay(350)
      }
      if (!ready) {
        fail('Freebuff did not show its prompt within 60 seconds. It may have changed its screen or need `freebuff login`.')
      }
      context.log.line('event', 'Freebuff prompt is ready.')
      await delay(1500)

      // Type slowly. The Freebuff TUI drops long prompts written in one fast chunk.
      const chunkSize = prompt.length > 800 ? 14 : 24
      const pause = prompt.length > 800 ? 22 : 10
      for (let offset = 0; offset < prompt.length; offset += chunkSize) {
        if (aborted) throw new AgentRunError('cancelled', 'Stopped by you.')
        if (exited) fail(`Freebuff exited while the prompt was being typed (code ${exitCode ?? 'unknown'}).`)
        try {
          process_.write(prompt.slice(offset, offset + chunkSize))
        } catch (error) {
          fail(`Freebuff terminal closed while typing: ${shortError(error instanceof Error ? error.message : String(error))}`)
        }
        await delay(pause)
      }
      await delay(700)
      if (aborted) throw new AgentRunError('cancelled', 'Stopped by you.')
      process_.write('\r')
      context.log.line('event', 'Prompt submitted to Freebuff. Waiting for its saved answer.')

      const deadline = Date.now() + context.timeoutMs
      let lastOutput = ''
      let transcriptLogged: string | null = null
      let signInSince: number | null = null
      let limitSince: number | null = null
      let confirmSince: number | null = null

      while (true) {
        if (aborted) throw new AgentRunError('cancelled', 'Stopped by you.')
        if (Date.now() > deadline) {
          fail(`Freebuff did not finish within ${Math.round(context.timeoutMs / 60_000)} minutes.`, 'timeout')
        }

        const match = findTranscriptMatch(configDir, baseline, prompt)
        if (match) {
          if (!transcriptLogged) {
            transcriptLogged = match.file
            context.log.line('event', `Reading Freebuff transcript: ${match.file}`)
          }
          if (match.answer && match.answer !== lastOutput) {
            lastOutput = match.answer
            context.onOutput(match.answer)
          }
          if (match.complete && match.answer.trim()) {
            context.log.line('event', 'Freebuff marked its answer complete.')
            return { text: match.answer.trim() }
          }
        }

        const now = Date.now()
        if (freebuffAlreadyRunning(screen)) {
          fail('Freebuff says another window already holds its live session. Close other Freebuff windows and try again.')
        }
        if (freebuffAsksToConfirm(screen)) {
          confirmSince ??= now
          if (now - confirmSince > 2000) {
            fail('Freebuff asked to confirm a paid session. Nucleus does not confirm spending for you.')
          }
        } else {
          confirmSince = null
        }
        if (!match?.found && freebuffTerminalNeedsSignIn(screen)) {
          signInSince ??= now
          if (now - signInSince > 2500) {
            fail('Freebuff needs you to sign in. Run `freebuff login` in a terminal, then refresh agents.', 'auth')
          }
        } else {
          signInSince = null
        }
        if (!match?.found && freebuffTerminalIsLimited(screen)) {
          limitSince ??= now
          if (now - limitSince > 2500) {
            fail('Freebuff reports that it is out of usage for this session.', 'rate_limit')
          }
        } else {
          limitSince = null
        }

        if (exited) {
          // Give the CLI a moment to flush its last transcript write, then look once more.
          await delay(1200)
          const late = findTranscriptMatch(configDir, baseline, prompt)
          if (late?.complete && late.answer.trim()) {
            context.onOutput(late.answer.trim())
            return { text: late.answer.trim() }
          }
          fail(`Freebuff exited before saving a complete answer (code ${exitCode ?? 'unknown'}).`)
        }
        await delay(600)
      }
    } finally {
      context.signal.removeEventListener('abort', onAbort)
      closed = true
      try {
        process_.write('\x03')
      } catch {
        // Ignore.
      }
      await delay(150)
      try {
        process_.write('\x03')
      } catch {
        // Ignore.
      }
      await delay(200)
      try {
        process_.kill()
      } catch {
        // Ignore.
      }
      if (process.platform === 'win32') {
        try {
          nodeSpawn('taskkill', ['/F', '/T', '/PID', String(process_.pid)], {
            stdio: 'ignore',
            windowsHide: true
          })
        } catch {
          // The process tree may already be gone.
        }
      }
    }
  }
}
