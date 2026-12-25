import { describe, expect, it } from 'vitest'
import {
  applyBoardNotes,
  buildDigest,
  coordinationProtocol,
  findingFromReport,
  initialBoard,
  makeMessage,
  markBoardTask,
  parseCoordination
} from './coordination'
import type { BoardItem, Finding } from '@shared/types'

describe('parseCoordination', () => {
  it('strips the Nucleus block and reads summary, files, questions, messages, board notes and a fix request', () => {
    const text = [
      'Found the drawer.',
      '',
      '<<<NUCLEUS',
      'SUMMARY: Drawer is ready for a copy action.',
      'FILES: src/LogDrawer.tsx, src/styles.css',
      "QUESTION: Should focus return to the opener?",
      'MESSAGE codex: Put the button beside Close.',
      'MESSAGE all: Keep the change small.',
      'NOTE: Drawer focus falls back to the page body.',
      'NOTE: Drawer focus falls back to the page body.',
      'BOARD: T1 | done | Mapped the states',
      'BOARD NEW: Update docs | open | Add a short note',
      'FIX: Update the fixture in format.test.ts.',
      'NUCLEUS>>>',
      ''
    ].join('\n')
    const parsed = parseCoordination(text)
    expect(parsed.cleanOutput).toBe('Found the drawer.')
    expect(parsed.summary).toBe('Drawer is ready for a copy action.')
    expect(parsed.files).toEqual(['src/LogDrawer.tsx', 'src/styles.css'])
    expect(parsed.questions).toEqual(['Should focus return to the opener?'])
    expect(parsed.messages).toEqual([
      { to: 'codex', text: 'Put the button beside Close.' },
      { to: 'all', text: 'Keep the change small.' }
    ])
    expect(parsed.boardNotes).toEqual([
      { id: 'T1', status: 'done', note: 'Mapped the states' },
      { title: 'Update docs', status: 'open', note: 'Add a short note' }
    ])
    expect(parsed.fixRequest).toBe('Update the fixture in format.test.ts.')
    expect(parsed.notes).toEqual(['Drawer focus falls back to the page body.'])
    expect(parsed.faults).toEqual([])
  })

  it('reads NOTE and pinned FAULT lines and keeps one line per note', () => {
    const parsed = parseCoordination(
      [
        'Review report.',
        '<<<NUCLEUS',
        'NOTE: First line only\nsecond line is dropped.',
        'FAULT: The fixture still expects the old label.',
        'FAULT: The fixture still expects the old label.',
        'NUCLEUS>>>'
      ].join('\n')
    )
    expect(parsed.notes).toEqual(['First line only'])
    expect(parsed.faults).toEqual(['The fixture still expects the old label.'])
  })

  it('supports BOARD NOTE lines, repeated FIX lines and does not change output without a block', () => {
    const parsed = parseCoordination(
      [
        'Report.',
        '<<<NUCLEUS',
        'BOARD NOTE T2: working | Editing the drawer now',
        'MESSAGE Codex: Start with the header.',
        'FIX: First fix.',
        'FIX: Second fix.',
        'NUCLEUS>>>'
      ].join('\n')
    )
    expect(parsed.cleanOutput).toBe('Report.')
    expect(parsed.boardNotes).toEqual([{ id: 'T2', status: 'working', note: 'Editing the drawer now' }])
    expect(parsed.messages).toEqual([{ to: 'codex', text: 'Start with the header.' }])
    expect(parsed.fixRequest).toBe('First fix.\nSecond fix.')

    const plain = parseCoordination('No block here. Just a report.')
    expect(plain.cleanOutput).toBe('No block here. Just a report.')
    expect(plain.messages).toEqual([])
    expect(plain.boardNotes).toEqual([])
    expect(plain.fixRequest).toBeUndefined()
  })
})

describe('shared task board', () => {
  it('builds one item per assigned task and skips agents without a role', () => {
    const board = initialBoard([
      { agent: 'opencode', role: 'research', title: 'Map the drawer', instructions: 'Read the drawer.' },
      { agent: 'codex', role: 'work', title: 'Add the button' },
      { agent: 'antigravity' }
    ])
    expect(board).toHaveLength(2)
    expect(board[0]).toMatchObject({ id: 'T1', title: 'Map the drawer', owner: 'opencode', status: 'open' })
    expect(board[1]).toMatchObject({ id: 'T2', title: 'Add the button', owner: 'codex', status: 'open' })
  })

  it('updates existing items, adds new items with fresh ids, and keeps the input board unchanged', () => {
    const board: BoardItem[] = [
      { id: 'T1', title: 'Map the drawer', owner: 'opencode', status: 'open', note: '' },
      { id: 'T2', title: 'Add the button', owner: 'codex', status: 'open', note: '' }
    ]
    const next = applyBoardNotes(
      board,
      [
        { id: 'T1', status: 'done', note: 'Found the files.' },
        { title: 'Follow-up check', status: 'blocked', note: 'Wait for Codex.' },
        { title: 'Another item', note: 'No status given.' },
        { id: 'T9', note: 'Unknown id with no title is ignored.' }
      ],
      'opencode'
    )
    expect(board[0]).toMatchObject({ status: 'open', note: '' })
    expect(next).toHaveLength(4)
    expect(next[0]).toMatchObject({ id: 'T1', status: 'done', note: 'Found the files.' })
    expect(next[2]).toMatchObject({ id: 'N1', title: 'Follow-up check', owner: 'opencode', status: 'blocked' })
    expect(next[3]).toMatchObject({ id: 'N2', title: 'Another item', status: 'open', note: 'No status given.' })
  })

  it('marks only the open task items owned by this agent done', () => {
    const board: BoardItem[] = [
      { id: 'T1', title: 'Research', owner: 'opencode', status: 'open', note: '' },
      { id: 'T2', title: 'Research done', owner: 'opencode', status: 'done', note: 'Earlier note' },
      { id: 'T3', title: 'Work', owner: 'codex', status: 'open', note: '' },
      { id: 'N1', title: 'Added by an agent', owner: 'opencode', status: 'open', note: '' }
    ]
    const next = markBoardTask(board, 'opencode', 'done', 'Finished the map.')
    expect(next[0]).toMatchObject({ status: 'done', note: 'Finished the map.' })
    expect(next[1]).toMatchObject({ status: 'done', note: 'Earlier note' })
    expect(next[2]).toMatchObject({ status: 'open', note: '' })
    expect(next[3]).toMatchObject({ status: 'open', note: '' })
  })
})

describe('digest and protocol', () => {
  const finding = (id: string, agent: 'codex' | 'opencode', summary: string, files: string[] = []): Finding => ({
    id,
    agent,
    role: agent === 'opencode' ? 'research' : 'work',
    title: agent === 'opencode' ? 'OpenCode task' : 'Codex task',
    summary,
    files,
    questions: []
  })

  it('gives an agent the board, other findings, changed files and messages, then caps the size', () => {
    const digest = buildDigest({
      tasks: [{ agent: 'codex', role: 'work', title: 'Add the button', state: 'working' }],
      board: [{ id: 'T1', title: 'Map the drawer', owner: 'opencode', status: 'done', note: 'Found the files.' }],
      findings: [
        finding('f1', 'opencode', 'Copy button belongs beside Close.', ['src/LogDrawer.tsx']),
        finding('f2', 'codex', 'My earlier note.')
      ],
      messages: [
        makeMessage('opencode', 'codex', 'Start in LogDrawer.tsx.'),
        makeMessage('freebuff', 'all', 'Keep it small.')
      ],
      changedFiles: ['src/LogDrawer.tsx'],
      forAgent: 'codex',
      projectId: 'p1',
      notes: [
        {
          id: 'n1',
          projectId: 'p1',
          agent: 'opencode',
          text: 'Drawer focus falls back to the page body.',
          createdAt: '2026-12-25T10:00:00.000Z'
        },
        {
          id: 'n2',
          projectId: 'p1',
          agent: 'freebuff',
          text: 'Old archived note.',
          createdAt: '2026-12-24T10:00:00.000Z',
          archived: true
        },
        {
          id: 'n3',
          projectId: 'p1',
          agent: 'freebuff',
          text: 'Fault: stale test expectation.',
          createdAt: '2026-12-25T11:00:00.000Z',
          pinned: true,
          pinnedBy: 'freebuff'
        },
        { id: 'n4', projectId: 'other', agent: 'codex', text: 'Other project note.', createdAt: '2026-12-25T12:00:00.000Z' }
      ]
    })
    expect(digest).toContain('Task board:')
    expect(digest).toContain('- T1 [done] Map the drawer (owner: OpenCode) — Found the files.')
    expect(digest).toContain('Shared notes board (newest first):')
    expect(digest).toContain('- Freebuff [pinned fault] (2026-12-25 11:00 UTC): Fault: stale test expectation.')
    expect(digest).toContain('- OpenCode (2026-12-25 10:00 UTC): Drawer focus falls back to the page body.')
    expect(digest).not.toContain('Old archived note.')
    expect(digest).not.toContain('Other project note.')
    expect(digest).toContain('Do not repeat a note that is already on the board.')
    expect(digest.indexOf('Shared notes board')).toBeLessThan(digest.indexOf('What other agents found and changed:'))

    const many = Array.from({ length: 20 }, (_, index) => ({
      id: `m${index}`,
      projectId: 'p1',
      agent: 'codex',
      text: `Note ${index}.`,
      createdAt: `2026-12-25T${String(index).padStart(2, '0')}:00:00.000Z`
    }))
    const withPinned = [
      ...many,
      {
        id: 'old-pin',
        projectId: 'p1',
        agent: 'freebuff',
        text: 'Fault: old pinned fault.',
        createdAt: '2026-12-20T00:00:00.000Z',
        pinned: true,
        pinnedBy: 'freebuff'
      }
    ]
    const trimmedDigest = buildDigest({
      tasks: [],
      board: [],
      findings: [],
      messages: [],
      changedFiles: [],
      forAgent: 'codex',
      projectId: 'p1',
      notes: withPinned
    })
    expect(trimmedDigest).toContain('Fault: old pinned fault.')
    expect(trimmedDigest).toContain('Note 19.')
    expect(trimmedDigest).not.toContain('Note 3.')
    expect(digest).toContain('What other agents found and changed:')
    expect(digest).toContain('OpenCode (research) OpenCode task: Copy button belongs beside Close. Files: src/LogDrawer.tsx.')
    expect(digest).toContain('Your earlier reports in this run:')
    expect(digest).toContain('- Codex (work) Codex task: My earlier note.')
    expect(digest).toContain('Files changed in the project so far (from Git): src/LogDrawer.tsx')
    expect(digest).toContain('OpenCode → Codex: Start in LogDrawer.tsx.')
    expect(digest).toContain('Freebuff → All agents: Keep it small.')
    expect(digest).toContain('Messages for you are listed above. Act on them.')

    const huge = buildDigest({
      tasks: [],
      board: [],
      findings: [finding('f1', 'opencode', 'x'.repeat(5000)), finding('f2', 'codex', 'y'.repeat(5000))],
      messages: [],
      changedFiles: [],
      forAgent: 'antigravity'
    })
    expect(huge.length).toBeLessThanOrEqual(6001)
    expect(huge.endsWith('…')).toBe(true)
  })

  it('tells agents the block shape and only asks reviewers in edit mode for FIX instructions', () => {
    const worker = coordinationProtocol('codex', 'work', 'edit')
    expect(worker).toContain('<<<NUCLEUS')
    expect(worker).toContain('SUMMARY:')
    expect(worker).toContain('MESSAGE codex:')
    expect(worker).toContain('BOARD: <item id> | <open|working|blocked|done> | short note')
    expect(worker).toContain('NOTE: one new short line for the shared notes board')
    expect(worker).not.toContain('FIX: concrete fix instructions')
    expect(worker).not.toContain('FAULT: short pinned fault note')

    const reviewer = coordinationProtocol('freebuff', 'review', 'edit')
    expect(reviewer).toContain('FIX: concrete fix instructions for the worker')
    expect(reviewer).toContain('FAULT: short pinned fault note')
    expect(coordinationProtocol('freebuff', 'review', 'read-only')).not.toContain('FIX: concrete fix instructions')
    expect(coordinationProtocol('freebuff', 'review', 'read-only')).not.toContain('FAULT: short pinned fault note')
  })

  it('falls back to the report text when no summary is supplied', () => {
    const found = findingFromReport('codex', 'work', 'Add the button', '## Done\n\nAdded **Copy log** to the drawer.', {
      cleanOutput: '',
      files: [],
      questions: [],
      messages: [],
      boardNotes: [],
      notes: [],
      faults: []
    })
    expect(found.summary).toBe('Done Added Copy log to the drawer.')
    expect(found.questions).toEqual([])
  })
})
