import { describe, expect, it } from 'vitest'
import type { ProjectNote } from '@shared/types'
import { cleanNoteLine, noteAlreadyExists, noteKey, notesForDigest } from './notes'

function note(patch: Partial<ProjectNote>): ProjectNote {
  return {
    id: 'n1',
    projectId: 'p1',
    agent: 'codex',
    text: 'A note.',
    createdAt: '2026-12-25T10:00:00.000Z',
    ...patch
  }
}

describe('shared notes helpers', () => {
  it('keeps notes to one clean line with a length limit', () => {
    expect(cleanNoteLine('  - First line' + String.fromCharCode(10) + 'second line  ')).toBe('First line')
    expect(cleanNoteLine('   ')).toBe('')
    expect(cleanNoteLine('x'.repeat(400)).length).toBe(240)
    expect(cleanNoteLine('x'.repeat(400)).endsWith('…')).toBe(true)
  })

  it('treats a note as a repeat when wording and trailing punctuation match, even with a prefix', () => {
    expect(noteKey('Fault: Stale test label.')).toBe(noteKey('stale test label'))
    const notes = [note({ text: 'Fault: Stale test label.' }), note({ id: 'n2', projectId: 'p2', text: 'Other project.' })]
    expect(noteAlreadyExists(notes, 'p1', 'stale test label')).toBe(true)
    expect(noteAlreadyExists(notes, 'p1', 'A different fact.')).toBe(false)
    expect(noteAlreadyExists(notes, 'p2', 'stale test label')).toBe(false)
    expect(noteAlreadyExists(notes, 'p1', '   ')).toBe(true)
  })

  it('digests newest active notes first, skips archived and other projects, and keeps pinned faults', () => {
    const notes = [
      note({ id: 'old', text: 'Old note.', createdAt: '2026-12-25T08:00:00.000Z' }),
      note({ id: 'new', text: 'New note.', createdAt: '2026-12-25T12:00:00.000Z', agent: 'opencode' }),
      note({ id: 'pin', text: 'Fault: bad fixture.', createdAt: '2026-12-25T09:00:00.000Z', pinned: true }),
      note({ id: 'arch', text: 'Archived note.', archived: true, createdAt: '2026-12-25T13:00:00.000Z' }),
      note({ id: 'other', projectId: 'p2', text: 'Other project.', createdAt: '2026-12-25T14:00:00.000Z' }),
      note({ id: 'mid', text: 'Middle note.', createdAt: '2026-12-25T10:00:00.000Z' })
    ]
    expect(notesForDigest(notes, 'p1').map((item) => item.id)).toEqual(['new', 'mid', 'pin', 'old'])
    const capped = notesForDigest(notes, 'p1', 2)
    expect(capped.map((item) => item.id)).toEqual(['new', 'pin'])
  })
})
