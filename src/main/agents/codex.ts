import { friendlySpawnError } from '../process'
import { buildCodexArgs, CodexStream, shortError } from './parsers'
import { runStreamingCli, formatDuration, failureFromText } from './run'
import { AgentRunError, type AgentAdapter, type RunContext } from './types'

function fail(context: RunContext, message: string, detail = ''): never {
  const full = detail ? `${message} ${shortError(detail, 600)}` : message
  context.log.line('error', full)
  throw failureFromText(full)
}

export const codexAdapter: AgentAdapter = {
  async run(context) {
    const args = buildCodexArgs({
      cwd: context.cwd,
      role: context.role,
      accessMode: context.accessMode,
      model: context.model,
      effort: context.effort
    })
    const stream = new CodexStream()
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
        const text = stream.text()
        if (text !== lastText) {
          lastText = text
          context.onOutput(text)
        }
      }
    })

    if (result.aborted) {
      context.log.line('event', 'Codex run was cancelled.')
      throw new AgentRunError('cancelled', 'Stopped by you.')
    }
    if (result.timedOut) {
      throw new AgentRunError('timeout', `Codex did not finish within ${formatDuration(context.timeoutMs)}.`)
    }
    if (result.spawnError) throw fail(context, friendlySpawnError('Codex', result.spawnError))

    const streamError = stream.error()
    if (streamError) fail(context, `Codex: ${streamError}`, result.stderr)
    if (result.code !== 0) fail(context, `Codex exited with code ${result.code ?? 'unknown'}.`, result.stderr)

    const text = stream.text().trim()
    if (!text) fail(context, 'Codex finished without an answer.', result.stderr || result.stdout)
    if (text !== lastText) context.onOutput(text)
    return { text }
  }
}
