import { describe, expect, it } from 'vitest'
import {
  AgyStream,
  CodexStream,
  OpenCodeStream,
  buildAgyArgs,
  buildCodexArgs,
  buildOpenCodeArgs,
  classifyFailure,
  extractFreebuffAnswer,
  flattenPrompt,
  freebuffAlreadyRunning,
  freebuffAsksToConfirm,
  freebuffTerminalIsLimited,
  freebuffTerminalNeedsSignIn,
  plainAgentError,
  shortError,
  INVALID_SCHEMA_MESSAGE
} from './parsers'

describe('argument builders', () => {
  it('allows edits only for a work task in edit mode', () => {
    const codexEdit = buildCodexArgs({ cwd: 'C:\\project', role: 'work', accessMode: 'edit' })
    expect(codexEdit).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C',
      'C:\\project',
      '-s',
      'workspace-write',
      '-c',
      'approval_policy="never"',
      '-c',
      'sandbox_workspace_write.network_access=true',
      '-'
    ])
    expect(buildCodexArgs({ cwd: '/p', role: 'work', accessMode: 'read-only' })).toContain('read-only')
    expect(buildCodexArgs({ cwd: '/p', role: 'work', accessMode: 'read-only' })).not.toContain(
      'sandbox_workspace_write.network_access=true'
    )
    expect(buildCodexArgs({ cwd: '/p', role: 'research', accessMode: 'edit' })).toContain('read-only')
    expect(buildCodexArgs({ cwd: '/p', role: 'review', accessMode: 'edit' })).toContain('read-only')

    expect(buildOpenCodeArgs({ role: 'work', accessMode: 'edit' })).toEqual(['run', '--format', 'json', '--auto'])
    expect(buildOpenCodeArgs({ role: 'work', accessMode: 'read-only' })).toEqual(['run', '--format', 'json'])
    expect(buildOpenCodeArgs({ role: 'research', accessMode: 'edit' })).toEqual(['run', '--format', 'json'])

    expect(buildAgyArgs({ role: 'work', accessMode: 'edit' })).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--mode',
      'auto'
    ])
    expect(buildAgyArgs({ role: 'review', accessMode: 'edit' })).toContain('plan')
  })

  it('passes model and effort only to the CLIs that support them', () => {
    expect(
      buildCodexArgs({ cwd: 'C:\\project', role: 'work', accessMode: 'edit', model: 'gpt-5.3-codex', effort: 'high' })
    ).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C',
      'C:\\project',
      '-s',
      'workspace-write',
      '-c',
      'approval_policy="never"',
      '-c',
      'sandbox_workspace_write.network_access=true',
      '-m',
      'gpt-5.3-codex',
      '-c',
      'model_reasoning_effort=high',
      '-'
    ])
    for (const args of [
      buildCodexArgs({ cwd: '/p', role: 'work', accessMode: 'edit', effort: '' }),
      buildCodexArgs({ cwd: '/p', role: 'work', accessMode: 'edit', model: '' }),
      buildCodexArgs({ cwd: '/p', role: 'review', accessMode: 'read-only' })
    ]) {
      expect(args.join(' ')).toContain('approval_policy="never"')
    }
    expect(
      buildCodexArgs({ cwd: '/p', role: 'work', accessMode: 'edit', effort: '' }).join(' ')
    ).not.toContain('model_reasoning_effort')
    expect(buildCodexArgs({ cwd: '/p', role: 'work', accessMode: 'edit', model: '' })).not.toContain('-m')

    expect(
      buildOpenCodeArgs({ role: 'work', accessMode: 'edit', model: 'anthropic/claude-sonnet-4-5' })
    ).toEqual(['run', '--format', 'json', '--model', 'anthropic/claude-sonnet-4-5', '--auto'])
    expect(buildOpenCodeArgs({ role: 'research', accessMode: 'edit', model: 'opencode/grok-code' })).toEqual([
      'run',
      '--format',
      'json',
      '--model',
      'opencode/grok-code'
    ])

    expect(
      buildAgyArgs({ role: 'work', accessMode: 'edit', model: 'gemini-3-pro', effort: 'high' })
    ).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--mode',
      'auto',
      '--model',
      'gemini-3-pro',
      '--effort',
      'high'
    ])
    expect(buildAgyArgs({ role: 'work', accessMode: 'edit' })).not.toContain('--effort')
  })
})

describe('classifyFailure', () => {
  it('separates usage limits, sign-in problems and other failures', () => {
    expect(classifyFailure('You have reached your usage limit. Try later.')).toBe('rate_limit')
    expect(classifyFailure('HTTP 429 Too Many Requests')).toBe('rate_limit')
    expect(classifyFailure('Error: not logged in. Run codex login.')).toBe('auth')
    expect(classifyFailure('invalid api key')).toBe('auth')
    expect(classifyFailure('The command crashed with a syntax error.')).toBe('failed')
  })

  it('shortens and strips error text without inventing a message', () => {
    expect(shortError('  \u001b[31mboom\u001b[0m\r\n more ')).toBe('boom more')
    expect(shortError('')).toBe('No error message was printed.')
    expect(shortError('x'.repeat(400), 20)).toBe(`${'x'.repeat(20)}…`)
  })
})

describe('plainAgentError', () => {
  it('turns a schema rejection into a clear plain sentence', () => {
    const idMessage =
      "Invalid schema for response_format 'codex_output_schema': In context=('properties', 'tasks', 'items'), 'required' is required to be supplied and to be an array including every key in properties. Missing 'difficulty'."
    expect(plainAgentError(`Codex: ${idMessage}`)).toBe(INVALID_SCHEMA_MESSAGE)
    const jsonError = JSON.stringify({
      type: 'error',
      error: { message: idMessage, type: 'invalid_request_error', param: 'text.format.schema', code: 'invalid_json_schema' },
      status: 400
    })
    expect(plainAgentError(jsonError)).toBe(INVALID_SCHEMA_MESSAGE)
  })

  it('unwraps a JSON error body and keeps other messages as they are', () => {
    expect(plainAgentError(JSON.stringify({ error: { message: 'model not found' } }))).toBe('model not found')
    expect(plainAgentError('Codex exited with code 1. usage limit reached')).toContain('usage limit reached')
  })
})

describe('CodexStream', () => {
  it('collects agent messages, updates them in place and ignores junk lines', () => {
    const stream = new CodexStream()
    stream.push('not json')
    stream.push(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'First' } }))
    stream.push(JSON.stringify({ type: 'item.completed', item: { id: 'm2', type: 'agent_message', text: 'Second' } }))
    stream.push(JSON.stringify({ type: 'item.updated', item: { id: 'm1', type: 'agent_message', text: 'First, expanded' } }))
    stream.push(JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', text: 'ls' } }))
    expect(stream.text()).toBe('First, expanded\n\nSecond')
    expect(stream.error()).toBeNull()
  })

  it('records errors and failures, but not non-fatal error events', () => {
    const nonFatal = new CodexStream()
    nonFatal.push(JSON.stringify({ type: 'error', fatal: false, message: 'reconnecting' }))
    expect(nonFatal.error()).toBeNull()

    const failed = new CodexStream()
    failed.push(JSON.stringify({ type: 'turn.failed', error: { message: 'usage limit reached' } }))
    expect(failed.error()).toBe('usage limit reached')
  })
})

describe('OpenCodeStream', () => {
  it('joins text parts in order, keeps raw lines and extracts error messages', () => {
    const stream = new OpenCodeStream()
    stream.push('plain warning line')
    stream.push(JSON.stringify({ type: 'text', part: { id: 'p1', text: 'Hello' } }))
    stream.push(JSON.stringify({ type: 'text', part: { id: 'p2', text: 'World' } }))
    stream.push(JSON.stringify({ type: 'step_start' }))
    expect(stream.text()).toBe('Hello\n\nWorld')
    expect(stream.rawText()).toBe('plain warning line')
    expect(stream.error()).toBeNull()

    stream.push(JSON.stringify({ type: 'error', error: { data: { message: 'rate limit exceeded' } } }))
    expect(stream.error()).toBe('rate limit exceeded')
  })
})

describe('AgyStream', () => {
  it('uses the final result text when present, otherwise the streamed deltas', () => {
    const streamed = new AgyStream()
    streamed.push(JSON.stringify({ event: 'step_update', step_update: { text_delta: 'Hel' } }))
    streamed.push(JSON.stringify({ event: 'step_update', text_delta: 'lo' }))
    expect(streamed.text()).toBe('Hello')
    expect(streamed.sawResult()).toBe(false)
    expect(streamed.error()).toBeNull()

    streamed.push(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Final answer' } }))
    expect(streamed.text()).toBe('Final answer')
    expect(streamed.sawResult()).toBe(true)
    expect(streamed.error()).toBeNull()
  })

  it('reports a failed result or an error event', () => {
    const failed = new AgyStream()
    failed.push(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: { message: 'quota exceeded' } } }))
    expect(failed.error()).toBe('quota exceeded')

    const noMessage = new AgyStream()
    noMessage.push(JSON.stringify({ event: 'result', result: { status: 'FAILED' } }))
    expect(noMessage.error()).toContain('FAILED')

    const event = new AgyStream()
    event.push(JSON.stringify({ event: 'error', error: { message: 'bad request' } }))
    expect(event.error()).toBe('bad request')
  })
})

describe('Freebuff transcript helpers', () => {
  it('flattens a multi-line prompt into one line', () => {
    expect(flattenPrompt('  line one \n\n line two\r\n')).toBe('line one line two')
  })

  it('finds the last AI text block after the matching user prompt', () => {
    const messages = [
      { variant: 'user', content: 'old prompt' },
      { variant: 'ai', isComplete: true, blocks: [{ type: 'text', content: 'old answer' }] },
      { variant: 'user', blocks: [{ type: 'text', content: 'new prompt\nsecond line' }] },
      {
        variant: 'ai',
        isComplete: true,
        blocks: [
          { type: 'text', content: 'thinking...' },
          { type: 'tool', content: 'ls' },
          { type: 'text', content: 'final answer' }
        ]
      }
    ]
    expect(extractFreebuffAnswer(messages, 'new prompt second line')).toEqual({
      found: true,
      complete: true,
      answer: 'final answer'
    })
  })

  it('does not claim an answer from another prompt or an unfinished message', () => {
    const messages = [
      { variant: 'user', content: 'some other task' },
      { variant: 'ai', isComplete: true, blocks: [{ type: 'text', content: 'other answer' }] },
      { variant: 'user', content: 'my prompt' },
      { variant: 'ai', isComplete: false, blocks: [{ type: 'text', content: 'partial' }] }
    ]
    expect(extractFreebuffAnswer(messages, 'my prompt')).toEqual({ found: true, complete: false, answer: 'partial' })
    expect(extractFreebuffAnswer(messages, 'unknown prompt')).toEqual({ found: false, complete: false, answer: '' })
    expect(extractFreebuffAnswer('not an array', 'my prompt').found).toBe(false)
  })

  it('recognizes sign-in, limit, confirmation and already-running messages', () => {
    expect(freebuffTerminalNeedsSignIn('Please log in to continue')).toBe(true)
    expect(freebuffTerminalNeedsSignIn('run freebuff login first')).toBe(true)
    expect(freebuffTerminalNeedsSignIn('Ready for a task')).toBe(false)

    expect(freebuffTerminalIsLimited("You've reached your daily limit")).toBe(true)
    expect(freebuffTerminalIsLimited('no hours left')).toBe(true)
    expect(freebuffTerminalIsLimited('All good')).toBe(false)

    expect(freebuffAsksToConfirm('Press Enter to confirm and send')).toBe(true)
    expect(freebuffAsksToConfirm('Done')).toBe(false)

    expect(freebuffAlreadyRunning('Another instance holds the session')).toBe(true)
    expect(freebuffAlreadyRunning('Ready')).toBe(false)
  })
})
