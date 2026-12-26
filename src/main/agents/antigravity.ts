import { friendlySpawnError } from '../process'
import { AgyStream, buildAgyArgs, shortError } from './parsers'
import { runStreamingCli, formatDuration, failureFromText } from './run'
import { AgentRunError, type AgentAdapter, type RunContext } from './types'

function fail(context: RunContext, message: string, detail = ''): never {
  const full = detail ? `${message} ${shortError(detail, 600)}` : message
  context.log.line('error', full)
  throw failureFromText(full)
}

export const antigravityAdapter: AgentAdapter = {
  async run(context) {
    const args = buildAgyArgs({
      role: context.role,
      accessMode: context.accessMode,
      model: context.model,
      effort: context.effort
    })
    const stream = new AgyStream()
    let lastText = ''
    // Stream-json input is the stable headless form on current agy versions.
    // It also avoids Windows command-line length limits for long prompts.
    const input = `${JSON.stringify({ event: 'user', message: { content: context.prompt } })}\n`
    const result = await runStreamingCli({
      executable: context.executable,
      args,
      cwd: context.cwd,
      input,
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
      context.log.line('event', 'Antigravity run was cancelled.')
      throw new AgentRunError('cancelled', 'Stopped by you.')
    }
    if (result.timedOut) {
      throw new AgentRunError('timeout', `Antigravity did not finish within ${formatDuration(context.timeoutMs)}.`)
    }
    if (result.spawnError) throw fail(context, friendlySpawnError('Antigravity', result.spawnError))

    const streamError = stream.error()
    if (streamError) fail(context, `Antigravity: ${streamError}`, result.stderr)
    if (result.code !== 0) fail(context, `Antigravity exited with code ${result.code ?? 'unknown'}.`, result.stderr)

    const text = stream.text().trim()
    if (!text) fail(context, 'Antigravity finished without an answer.', result.stderr || result.stdout)
    if (text !== lastText) context.onOutput(text)
    return { text }
  }
}
