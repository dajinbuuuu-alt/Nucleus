import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildIntentCodexArgs, fallbackBrief, intentFailureMessage, parseIntentReply, readProjectContext } from './intent'
import { INVALID_SCHEMA_MESSAGE } from './agents/parsers'
import { buildWorkerPrompt } from './turnLogic'
import { buildCheckerPrompt } from './checker'
import { buildRouterPrompt } from './router'
import { briefForPrompt, normalizeBrief } from '@shared/intent'

const temps: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-intent-'))
  temps.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('parseIntentReply', () => {
  it('reads the model JSON and applies the depth rule', () => {
    const reply = JSON.stringify({
      whatYouWant: 'Make the log drawer easier to read.',
      requirements: ['Keep the drawer width.', 'Wrap long lines.'],
      doneLooksLike: 'Long log lines wrap instead of scrolling sideways.',
      assumptions: ['The drawer stays in the same place.'],
      question: null,
      defaultAnswer: ''
    })
    const brief = parseIntentReply(reply, 'normal', 'Make the log drawer better')
    expect(brief.whatYouWant).toBe('Make the log drawer easier to read.')
    expect(brief.requirements).toEqual(['Keep the drawer width.', 'Wrap long lines.'])
    expect(brief.question).toBeUndefined()
    expect(brief.depth).toBe('normal')
  })

  it('reads fenced JSON and keeps only one question from the model', () => {
    const reply =
      '```json\n' +
      JSON.stringify({
        whatYouWant: 'Add login.',
        requirements: ['Add a login screen.'],
        doneLooksLike: 'A user can sign in.',
        assumptions: [],
        question: ['Local only?', 'Which database?'],
        defaultAnswer: 'Local only first.'
      }) +
      '\n```'
    const brief = parseIntentReply(reply, 'normal', 'Add login')
    expect(brief.question).toBe('Local only?')
    expect(brief.defaultAnswer).toBe('Local only first.')
  })

  it('rejects a reply that is not a brief', () => {
    expect(() => parseIntentReply('sorry, I cannot help', 'normal', 'Make it better')).toThrow('did not return a brief')
    expect(() => parseIntentReply('[1,2,3]', 'normal', 'Make it better')).toThrow('did not return a brief')
  })

  it('gives a quick one-line brief even when the model returns more', () => {
    const reply = JSON.stringify({
      whatYouWant: 'Make the app faster.',
      requirements: ['Profile startup.'],
      doneLooksLike: 'Faster starts.',
      assumptions: ['Startup only.'],
      question: 'Where?',
      defaultAnswer: 'Startup.'
    })
    const brief = parseIntentReply(reply, 'quick', 'Make it faster')
    expect(brief.requirements).toEqual([])
    expect(brief.assumptions).toEqual([])
    expect(brief.question).toBeUndefined()
  })
})

describe('intent Codex call and plain-word errors', () => {
  it('uses the same never-approval Codex args as the router', () => {
    const args = buildIntentCodexArgs({
      schemaFile: 'C:\\tmp\\intent-schema.json',
      outputFile: 'C:\\tmp\\intent.json',
      model: 'gpt-5.3-codex',
      effort: 'high'
    })
    expect(args[0]).toBe('exec')
    expect(args).toContain('--output-schema')
    expect(args).toContain('--output-last-message')
    expect(args.join(' ')).toContain('approval_policy="never"')
    expect(args).toContain('-c')
    expect(args.join(' ')).toContain('-s read-only')
    expect(args.join(' ')).toContain('model_reasoning_effort=high')
    expect(args[args.length - 1]).toBe('-')
  })

  it('turns a raw JSON API error into a short plain sentence', () => {
    const json = JSON.stringify({ error: { message: 'Invalid schema for response_format: missing required difficulty' } })
    expect(intentFailureMessage('The intent read returned HTTP 400.', json)).toBe(INVALID_SCHEMA_MESSAGE)
    expect(intentFailureMessage('The intent read returned HTTP 400.', json)).not.toContain('{')
  })

  it('gives a plain usage or sign-in message for rate limits and auth errors', () => {
    expect(intentFailureMessage('The intent read exited with code 1.', 'Error: 429 rate limit exceeded')).toBe(
      'The router model is out of usage. Choose another router in Settings, then try again.'
    )
    expect(intentFailureMessage('The intent read exited with code 1.', 'HTTP 401 unauthorized')).toBe(
      'The router model is not signed in. Sign in again or choose another router in Settings.'
    )
  })
})

describe('fallbackBrief', () => {
  it('uses the message as a one-line brief so a failed read never blocks the run', () => {
    const brief = fallbackBrief('Fix the build\n  and the failing test', 'deep')
    expect(brief.whatYouWant).toBe('Fix the build and the failing test')
    expect(brief.assumptions).toEqual(['The intent read did not finish, so this run uses your message as written.'])
    expect(brief.question).toBeUndefined()
    expect(brief.depth).toBe('deep')
  })

  it('never returns an empty brief for an empty message', () => {
    expect(fallbackBrief('   ', 'quick').whatYouWant).toBe('Help with the request.')
  })
})

describe('readProjectContext', () => {
  it('reads the start of the README and stays short', () => {
    const dir = tempDir()
    fs.writeFileSync(path.join(dir, 'README.md'), `# Nucleus\n${'Line of readme text.\n'.repeat(200)}`, 'utf8')
    const context = readProjectContext(dir)
    return context.then((value) => {
      expect(value.readme.startsWith('# Nucleus')).toBe(true)
      expect(value.readme.length).toBeLessThanOrEqual(1200)
    })
  })

  it('returns empty text for a folder without a README or git repo', async () => {
    const dir = tempDir()
    const context = await readProjectContext(dir)
    expect(context.readme).toBe('')
    expect(typeof context.gitLog).toBe('string')
    expect(context.gitLog.length).toBeLessThanOrEqual(700)
  })
})

describe('the brief reaches every prompt', () => {
  const brief = normalizeBrief(
    {
      whatYouWant: 'Fix the stale test after the router label change.',
      requirements: ['Update the expected label in the test.', 'Run the checks.'],
      doneLooksLike: 'All checks pass.',
      assumptions: ['The router label format is correct.']
    },
    'normal'
  )
  const text = briefForPrompt(brief)

  it('is passed to the worker prompt used by work, fix and review agents', () => {
    const prompt = buildWorkerPrompt({
      agent: 'codex',
      role: 'work',
      title: 'Fix the stale test',
      instructions: 'Update the expected label.',
      message: 'Fix the failing test after the router label change.',
      projectName: 'Nucleus',
      projectPath: 'C:\\Users\\dajin\\Projects\\nucleus',
      accessMode: 'edit',
      planSummary: 'Codex fixes the test; Freebuff reviews.',
      brief: text,
      team: [
        { agent: 'codex', role: 'work', title: 'Fix the stale test' },
        { agent: 'freebuff', role: 'review', title: 'Review the fix' }
      ],
      history: ''
    })
    expect(prompt).toContain('Intent brief (what the user really wants; aim all work at this):')
    expect(prompt).toContain('What the user wants: Fix the stale test after the router label change.')
    expect(prompt).toContain('- Update the expected label in the test.')
    expect(prompt.indexOf('Intent brief')).toBeLessThan(prompt.indexOf('Your task: Fix the stale test'))
  })

  it('is passed to the local checker prompt', () => {
    const prompt = buildCheckerPrompt({
      userMessage: 'Fix the failing test after the router label change.',
      planSummary: 'Codex fixes the test; Freebuff reviews.',
      brief: text,
      findings: [],
      changedFiles: ['src/renderer/src/format.test.ts'],
      checks: []
    })
    expect(prompt).toContain('Intent brief (aim the check at this):')
    expect(prompt).toContain('Done looks like: All checks pass.')
    expect(prompt).toContain('- Run the checks.')
  })

  it('is passed to the router prompt, and routing rules stay the same', () => {
    const prompt = buildRouterPrompt({
      message: 'Fix the failing test after the router label change.',
      projectName: 'Nucleus',
      projectPath: 'C:\\Users\\dajin\\Projects\\nucleus',
      accessMode: 'edit',
      readyAgents: ['codex', 'opencode', 'freebuff'],
      history: '',
      brief: text,
      preferredReviewer: 'freebuff'
    })
    expect(prompt).toContain('Intent brief (what the user really wants; aim the tasks at this):')
    expect(prompt).toContain('What the user wants: Fix the stale test after the router label change.')
    expect(prompt.indexOf('Intent brief')).toBeLessThan(prompt.indexOf('User request:'))
    expect(prompt).toContain('Output shape:')
    expect(prompt).toContain('Preferred reviewer: freebuff')
  })

  it('leaves the prompts unchanged when no brief is given', () => {
    const prompt = buildCheckerPrompt({
      userMessage: 'Fix the build.',
      planSummary: 'Plan.',
      findings: [],
      changedFiles: [],
      checks: []
    })
    expect(prompt).not.toContain('Intent brief')
  })
})
