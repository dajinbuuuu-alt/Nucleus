import type { ProjectNote } from '@shared/types'

export const MAX_NOTE_CHARS = 240

/** Collapse a note to one clean line. Empty when nothing useful is left. */
export function cleanNoteLine(raw: string): string {
  let text = raw
    .replace(/\r?\n[\s\S]*$/, ' ')
    .replace(/^\s*[-*•]\s*/, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length > MAX_NOTE_CHARS) text = `${text.slice(0, MAX_NOTE_CHARS - 1).trimEnd()}…`
  return text
}

/** Key used to stop agents from repeating a note that is already on the project board. */
export function noteKey(text: string): string {
  return cleanNoteLine(text)
    .toLowerCase()
    .replace(/^(fault|note)\s*:\s*/i, '')
    .replace(/[.!?;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function noteAlreadyExists(notes: ProjectNote[], projectId: string, text: string): boolean {
  const key = noteKey(text)
  if (!key) return true
  return notes.some((note) => note.projectId === projectId && noteKey(note.text) === key)
}

/**
 * Newest active notes for the prompt digest. Pinned faults stay visible even
 * when many newer notes exist.
 */
export function notesForDigest(notes: ProjectNote[], projectId: string, limit = 16): ProjectNote[] {
  const active = notes.filter((note) => note.projectId === projectId && !note.archived)
  const newest = [...active].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  if (newest.length <= limit) return newest
  const kept = newest.slice(0, limit)
  for (const note of newest) {
    if (!note.pinned || kept.includes(note)) continue
    if (kept.length >= limit) kept.pop()
    kept.push(note)
  }
  return kept
}

export function notesForProject(notes: ProjectNote[], projectId: string): ProjectNote[] {
  return notes.filter((note) => note.projectId === projectId)
}
