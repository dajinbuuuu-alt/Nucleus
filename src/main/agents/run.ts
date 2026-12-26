import readline from 'node:readline'
import type { RunLog } from '../log'
import { classifyFailure, plainAgentError, shortError, type FailureKind } from './parsers'
import { killTree, spawnCli } from '../process'
import { AgentRunError } from './types'

export interface StreamingRunOptions {
  executable: string
  args: string[]
  cwd: string
  input: string
  timeoutMs: number
  signal: AbortSignal
  log: RunLog
  promptLength?: number
  onStdoutLine(line: string): void
  onStderrLine?(line: string): void
}

export interface StreamingRunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
  spawnError?: string
}

/**
 * Run a CLI with piped stdio. Each stdout line goes to the parser immediately,
 * and both streams are copied to the log. The prompt goes through stdin, so it
 * never appears in the process command line.
 */
export function runStreamingCli(options: StreamingRunOptions): Promise<StreamingRunResult> {
  return new Promise((resolve) => {
    const { log } = options
    log.line('event', `command: ${options.executable} ${options.args.join(' ')}`)
    log.line('event', `working folder: ${options.cwd}`)
    log.line('event', `prompt sent on stdin (${options.promptLength ?? options.input.length} chars)`)
    let child: ReturnType<typeof spawnCli>
    try {
      child = spawnCli(options.executable, options.args, {
        cwd: options.cwd,
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
      })
    } catch (error) {
      resolve({
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        spawnError: error instanceof Error ? error.message : String(error)
      })
      return
    }

    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let settled = false
    let timedOut = false
    let aborted = false

    const finish = (code: number | null, spawnError?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal.removeEventListener('abort', onAbort)
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
        aborted,
        spawnError
      })
    }
    const stop = (reason: string): void => {
      log.line('event', reason)
      killTree(child)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop(`timeout after ${Math.round(options.timeoutMs / 1000)}s; stopping the process tree`)
    }, options.timeoutMs)
    timer.unref?.()
    const onAbort = (): void => {
      aborted = true
      stop('run stopped by the user')
    }
    if (options.signal.aborted) onAbort()
    else options.signal.addEventListener('abort', onAbort, { once: true })

    const stdout = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity })
    stdout.on('line', (line) => {
      log.line('stdout', line.length > 6000 ? `${line.slice(0, 6000)}…` : line)
      if (outBytes < 2_000_000) {
        const buf = Buffer.from(`${line}\n`, 'utf8')
        out.push(buf)
        outBytes += buf.length
      }
      try {
        options.onStdoutLine(line)
      } catch (error) {
        log.line('error', `could not read an output line: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    if (child.stderr) {
      const stderr = readline.createInterface({ input: child.stderr, crlfDelay: Infinity })
      stderr.on('line', (line) => {
        log.line('stderr', line)
        if (errBytes < 256_000) {
          const buf = Buffer.from(`${line}\n`, 'utf8')
          err.push(buf)
          errBytes += buf.length
        }
        options.onStderrLine?.(line)
      })
    }
    child.on('error', (error) => {
      log.line('error', 'The program could not be started. Check its path in Settings.')
      finish(-1, error.message)
    })
    child.on('close', (code) => {
      log.line('event', `process exited with code ${code ?? 'unknown'}`)
      finish(code)
    })

    try {
      child.stdin?.on('error', () => {
        // Some CLIs close stdin early. The exit code and stderr explain the failure.
      })
      child.stdin?.end(options.input)
    } catch (error) {
      log.line('error', `could not send the prompt: ${error instanceof Error ? error.message : String(error)}`)
    }

  })
}

export function failureFromText(text: string, kindOverride?: FailureKind): AgentRunError {
  const clean = plainAgentError(text)
  const kind = kindOverride ?? classifyFailure(clean)
  return new AgentRunError(kind, shortError(clean))
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`
}
