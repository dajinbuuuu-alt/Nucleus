import { friendlySpawnError } from '../process'
import { buildOpenCodeArgs, OpenCodeStream, shortError } from './parsers'
import { runStreamingCli, formatDuration, failureFromText } from './run'
import { AgentRunError, type AgentAdapter, type RunContext } from './types'

function fail(context: RunContext, message: string, detail = ''): never {
  const full = detail ? `${message} ${shortError(detail, 600)}` : message
  context.log.line('error', full)
  throw failureFromText(full)
}

export const opencodeAdapter: AgentAdapter = {
  async run(context) {
    const args = buildOpenCodeArgs({
      role: context.role,
      accessMode: context.accessMode,
      model: context.model
    })
    const stream = new OpenCodeStream()
    let lastText = ''
    const result = await runStreamingCli({
      executable: context.executable,
      args,
      cwd: context.cwd,
      input: context.prompt,
      timeoutMs: context.timeoutMs,
      signal: context.signal,
      log: context.log,
      promptLength: context.prompt.length,
      onStdoutLine: (line) => {
        stream.push(line)
        const text = stream.text() || stream.rawText()
        if (text !== lastText) {
          lastText = text
          context.onOutput(text)
        }
      }
    })

    if (result.aborted) {
      context.log.line('event', 'OpenCode run was cancelled.')
      throw new AgentRunError('cancelled', 'Stopped by you.')
    }
    if (result.timedOut) {
      throw new AgentRunError('timeout', `OpenCode did not finish within ${formatDuration(context.timeoutMs)}.`)
    }
    if (result.spawnError) throw fail(context, friendlySpawnError('OpenCode', result.spawnError))

    const streamError = stream.error()
    if (streamError) fail(context, `OpenCode: ${streamError}`, result.stderr)
    if (result.code !== 0) fail(context, `OpenCode exited with code ${result.code ?? 'unknown'}.`, result.stderr)

    const text = (stream.text() || stream.rawText()).trim()
    if (!text) fail(context, 'OpenCode finished without an answer.', result.stderr || result.stdout)
    if (text !== lastText) context.onOutput(text)
    return { text }
  }
}
