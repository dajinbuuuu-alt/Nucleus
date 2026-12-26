import { describe, expect, it } from 'vitest'
import type { AgentCheck, AgentId, Turn, TurnTask } from '@shared/types'
import {
  applyPlan,
  applyReviewerPreference,
  buildHistory,
  buildWorkerPrompt,
  chatTitleFromMessage,
  initialTasks
} from './turnLogic'

function check(agent: AgentId, available: boolean, skipReason?: string): AgentCheck {
  return {
    agent,
    installed: true,
    signedIn: available,
    authNote: available ? 'Logged in.' : 'Not logged in.',
    usage: { readable: false, summary: 'Usage unknown', windows: [], source: 'none' },
    available,
    skipKind: available ? undefined : 'out_of_usage',
    skipReason
  }
}

describe('initialTasks', () => {
  it('marks unready agents as skipped, disabled ones as not needed, and the rest as pending', () => {
    const tasks = initialTasks(
      [check('codex', true), check('opencode', true), check('antigravity', false, 'Quota used up.')],
      ['codex', 'antigravity']
    )
    const byAgent = Object.fromEntries(tasks.map((task) => [task.agent, task]))
    expect(tasks.map((task) => task.agent)).toEqual(['codex', 'opencode', 'antigravity', 'freebuff'])
    expect(byAgent.codex.state).toBe('pending')
    expect(byAgent.codex.usageAtStart).toBeDefined()
    expect(byAgent.antigravity).toMatchObject({ state: 'skipped', stateReason: 'Quota used up.' })
    expect(byAgent.opencode).toMatchObject({ state: 'not_needed', stateReason: 'Turned off in the agent picker.' })
    expect(byAgent.freebuff).toMatchObject({ state: 'skipped', stateReason: 'This agent was not checked.' })
  })
})

describe('applyPlan', () => {
  it('assigns planned work only to pending tasks and leaves others alone', () => {
    const before: TurnTask[] = [
      { agent: 'codex', state: 'pending', output: '' },
      { agent: 'opencode', state: 'pending', output: '' },
      { agent: 'antigravity', state: 'skipped', output: '', stateReason: 'Quota used up.' }
    ]
    const after = applyPlan(before, {
      summary: 'Codex implements, OpenCode researches, Antigravity is not usable.',
      tasks: [
        { agent: 'codex', role: 'work', title: 'Add button', instructions: 'Add it.' },
        { agent: 'antigravity', role: 'review', title: 'Review', instructions: 'Check it.' }
      ]
    })
    expect(after[0]).toMatchObject({
      state: 'waiting',
      role: 'work',
      title: 'Add button',
      instructions: 'Add it.',
      stateReason: 'Waiting for its turn.'
    })
    expect(after[1]).toMatchObject({
      state: 'not_needed',
      stateReason: 'The router did not assign work to this agent.'
    })
    expect(after[2]).toEqual(before[2])
  })
})

describe('applyReviewerPreference', () => {
  function tasksFor() {
    const ready = [check('codex', true), check('opencode', true), check('antigravity', true), check('freebuff', true)]
    const planned = applyPlan(initialTasks(ready, ['codex', 'opencode', 'antigravity', 'freebuff']), {
      summary: 'OpenCode maps, Codex edits, Freebuff reviews.',
      tasks: [
        { agent: 'opencode', role: 'research', title: 'Map the drawer', instructions: 'Read it.' },
        { agent: 'codex', role: 'work', title: 'Add the button', instructions: 'Add it.' },
        { agent: 'freebuff', role: 'review', title: 'Review the drawer', instructions: 'Check it.' }
      ]
    })
    return planned
  }

  it('moves the review task to a ready preferred reviewer that has no other role', () => {
    const after = applyReviewerPreference(tasksFor(), 'antigravity')
    const byAgent = Object.fromEntries(after.map((task) => [task.agent, task]))
    expect(byAgent.antigravity).toMatchObject({
      state: 'waiting',
      role: 'review',
      title: 'Review the drawer',
      instructions: 'Check it.'
    })
    expect(byAgent.freebuff).toMatchObject({
      state: 'not_needed',
      stateReason: 'The preferred reviewer (Antigravity) will do the review.'
    })
    expect(byAgent.freebuff.role).toBeUndefined()
    expect(byAgent.codex).toMatchObject({ role: 'work', state: 'waiting' })
  })

  it('keeps the router review when the preferred reviewer is already busy or unavailable', () => {
    const busy = applyReviewerPreference(tasksFor(), 'codex')
    expect(busy.find((task) => task.agent === 'freebuff')).toMatchObject({ role: 'review', state: 'waiting' })
    expect(busy.find((task) => task.agent === 'codex')).toMatchObject({ role: 'work', state: 'waiting' })

    const unavailable = initialTasks(
      [check('codex', true), check('opencode', true), check('antigravity', false, 'Quota used up.'), check('freebuff', true)],
      ['codex', 'opencode', 'antigravity', 'freebuff']
    )
    const planned = applyPlan(unavailable, {
      summary: 'Plan.',
      tasks: [
        { agent: 'opencode', role: 'research', title: 'Map', instructions: 'Read.' },
        { agent: 'freebuff', role: 'review', title: 'Review', instructions: 'Check.' }
      ]
    })
    const after = applyReviewerPreference(planned, 'antigravity')
    const skippedPreferred = after.find((task) => task.agent === 'antigravity')
    expect(skippedPreferred?.state).toBe('skipped')
    expect(skippedPreferred?.role).toBeUndefined()
    expect(after.find((task) => task.agent === 'freebuff')).toMatchObject({ role: 'review', state: 'waiting' })
  })

  it('does nothing when the preferred reviewer already has the review task', () => {
    const before = tasksFor()
    expect(applyReviewerPreference(before, 'freebuff')).toBe(before)
  })
})

describe('buildWorkerPrompt', () => {
  const base = {
    agent: 'codex' as const,
    role: 'work' as const,
    title: 'Add the copy button',
    instructions: 'Add a copy button to the log drawer.',
    message: 'Add a copy button to the log drawer.',
    projectName: 'Nucleus',
    projectPath: 'C:\\Users\\dajin\\Projects\\nucleus',
    accessMode: 'edit' as const,
    planSummary: 'Codex adds the button; OpenCode reviews it.',
    team: [
      { agent: 'codex' as const, role: 'work' as const, title: 'Add the copy button' },
      { agent: 'opencode' as const, role: 'review' as const, title: 'Review the drawer' }
    ],
    history: ''
  }

  it('includes project, access, team, task and the original request', () => {
    const prompt = buildWorkerPrompt(base)
    expect(prompt).toContain('You are Codex, one coding agent in a team coordinated by Nucleus.')
    expect(prompt).toContain('Folder: C:\\Users\\dajin\\Projects\\nucleus')
    expect(prompt).toContain('Edit mode. Work tasks may change files in the project.')
    expect(prompt).toContain('- OpenCode (review): Review the drawer')
    expect(prompt).toContain('Your role: WORK')
    expect(prompt).toContain('Your task: Add the copy button')
    expect(prompt).toContain('Original user request (word for word):\nAdd a copy button to the log drawer.')
  })

  it('puts the exact user request first, keeps the brief short and lets the agent use its own tools', () => {
    const prompt = buildWorkerPrompt({
      ...base,
      brief: 'What the user wants: Add a copy button.',
      title: 'Router title',
      instructions: 'Do not run commands. Keep it read-only.'
    })
    expect(prompt.indexOf('Original user request (word for word):')).toBeLessThan(prompt.indexOf('Intent brief'))
    expect(prompt.indexOf('Intent brief')).toBeLessThan(prompt.indexOf('Your task:'))
    expect(prompt).toContain('Add a copy button to the log drawer.')
    expect(prompt).toContain('Task instructions from the team plan (a guide; the user request above wins):')
    expect(prompt).toContain('Build, run and check the result in this folder.')
    expect(prompt).not.toContain('Do not touch files outside the project folder.')
    expect(prompt).not.toContain('Work tasks run one at a time in the same folder.')
  })

  it('uses read-only wording and adds review notes and history when supplied', () => {
    const prompt = buildWorkerPrompt({
      ...base,
      agent: 'freebuff',
      role: 'review',
      accessMode: 'read-only',
      reviewNotes: 'Codex added the button in LogDrawer.tsx.',
      history: 'User: Earlier question'
    })
    expect(prompt).toContain('You are Freebuff')
    expect(prompt).toContain('Read-only mode. No agent may change files in this project.')
    expect(prompt).toContain('Your role: REVIEW')
    expect(prompt).toContain('Your role is REVIEW. Do not edit files')
    expect(prompt).toContain('Work already completed by the team')
    expect(prompt).toContain('Codex added the button in LogDrawer.tsx.')
    expect(prompt).toContain('Earlier in this chat:\nUser: Earlier question')
  })

  it('adds the shared digest and asks the reviewer for FIX instructions in edit mode only', () => {
    const digest = 'Task board:\n- T1 [done] Map the drawer (owner: OpenCode) — Found the files.'
    const work = buildWorkerPrompt({ ...base, digest })
    expect(work).toContain('Shared team digest (task board, findings, files and messages):')
    expect(work).toContain(digest)
    expect(work).toContain('<<<NUCLEUS')
    expect(work).not.toContain('FIX: concrete fix instructions')

    const review = buildWorkerPrompt({ ...base, role: 'review', digest })
    expect(review).toContain('FIX: concrete fix instructions for the worker')

    const readOnlyReview = buildWorkerPrompt({ ...base, role: 'review', accessMode: 'read-only', digest })
    expect(readOnlyReview).not.toContain('FIX: concrete fix instructions')
  })
})

describe('buildHistory', () => {
  const turn = (id: string, status: Turn['status'], output: string): Turn => ({
    id,
    chatId: 'c1',
    userMessage: `Request ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    accessMode: 'edit',
    phase: 'finished',
    status,
    checks: [],
    tasks: [{ agent: 'codex', state: 'done', role: 'work', title: 'Task', output }]
  })

  it('uses only completed earlier turns and trims to the character budget', () => {
    const turns = [
      turn('t0', 'done', 'oldest output'),
      turn('t1', 'done', 'first output'),
      turn('t2', 'error', 'bad output'),
      turn('t3', 'done', 'second output'),
      turn('t4', 'done', 'current output')
    ]
    const history = buildHistory(turns, 't4', 10_000)
    expect(history).not.toContain('oldest output')
    expect(history).not.toContain('bad output')
    expect(history).not.toContain('current output')
    expect(history).toContain('Request t3')
    expect(history).toContain('second output')
    expect(history).toContain('Request t1')
    const short = buildHistory(turns, 't4', 20)
    expect(short.startsWith('…')).toBe(true)
    expect(short.length).toBeLessThanOrEqual(21)
  })

  it('returns an empty string when nothing earlier is done', () => {
    expect(buildHistory([turn('t1', 'error', 'x')], 't2', 5000)).toBe('')
  })
})

describe('chatTitleFromMessage', () => {
  it('normalizes whitespace and shortens long messages', () => {
    expect(chatTitleFromMessage('  Add   a copy\nbutton ')).toBe('Add a copy button')
    expect(chatTitleFromMessage('   ')).toBe('New chat')
    const long = 'a'.repeat(80)
    expect(chatTitleFromMessage(long)).toBe(`${'a'.repeat(56)}…`)
  })
})
