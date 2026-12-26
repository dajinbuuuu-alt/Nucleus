import { useEffect, useMemo, useState } from 'react'
import { Archive, Pin, RotateCcw } from 'lucide-react'
import type { ProjectNote } from '@shared/types'
import { cx, formatClock, partyName } from './format'

interface NotesBoardProps {
  notes: ProjectNote[]
  onArchive: (noteIds?: string[]) => void
  onRestore: (noteId: string) => void
}

function timeValue(iso: string): number {
  const value = new Date(iso).getTime()
  return Number.isFinite(value) ? value : 0
}

function fullTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString()
}

export function NotesBoard({ notes, onArchive, onRestore }: NotesBoardProps) {
  const [showArchived, setShowArchived] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const active = useMemo(
    () =>
      notes
        .filter((note) => !note.archived)
        .sort(
          (a, b) =>
            Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || timeValue(b.createdAt) - timeValue(a.createdAt)
        ),
    [notes]
  )
  const archived = useMemo(
    () =>
      notes
        .filter((note) => note.archived)
        .sort(
          (a, b) =>
            timeValue(b.archivedAt ?? b.createdAt) - timeValue(a.archivedAt ?? a.createdAt)
        ),
    [notes]
  )

  useEffect(() => {
    if (active.length === 0) setConfirmClear(false)
  }, [active.length])

  const archiveAll = (): void => {
    onArchive(undefined)
    setConfirmClear(false)
    setShowArchived(true)
  }

  return (
    <section className="work-section notes-view" aria-label="Shared notes board">
      <header className="work-head work-head-row">
        <div>
          <h2>Shared notes board</h2>
          <p className="work-sub">
            One-line notes from the team. Agents read the newest notes before each task and never repeat one.
          </p>
        </div>
        <div className="notes-actions">
          {active.length > 0 ? (
            confirmClear ? (
              <span className="notes-confirm" role="group" aria-label="Confirm clear board">
                <span>Archive all {active.length} active notes?</span>
                <button type="button" className="ghost-btn" onClick={archiveAll}>
                  Archive all
                </button>
                <button type="button" className="ghost-btn" onClick={() => setConfirmClear(false)}>
                  Keep
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="ghost-btn"
                onClick={() => setConfirmClear(true)}
                title="Clear the board by moving all active notes to the archive"
              >
                <Archive size={13} strokeWidth={1.8} aria-hidden="true" />
                Clear board
              </button>
            )
          ) : null}
          <button
            type="button"
            className={cx('ghost-btn', showArchived && 'is-active')}
            onClick={() => setShowArchived((value) => !value)}
            aria-pressed={showArchived}
            disabled={archived.length === 0}
          >
            {showArchived ? 'Hide archived' : `Show archived (${archived.length})`}
          </button>
        </div>
      </header>

      {active.length === 0 ? (
        <div className="notes-empty">
          <strong>The board is clear.</strong>
          <span>Agents add one-line notes at the end of each task. A reviewer pins a fault when it finds one.</span>
        </div>
      ) : (
        <ul className="note-list">
          {active.map((note) => (
            <li key={note.id} className={cx('note-row', note.pinned && 'is-pinned')}>
              <span className="note-main">
                <span className="note-text">
                  {note.pinned ? (
                    <span className="note-pin-icon" aria-hidden="true">
                      <Pin size={13} strokeWidth={1.9} />
                    </span>
                  ) : null}
                  {note.text}
                </span>
                <span className="note-meta">
                  <span className="note-agent">{partyName(note.agent)}</span>
                  <span className="note-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="note-time" title={fullTime(note.createdAt)}>
                    {formatClock(note.createdAt)}
                  </span>
                  {note.pinned ? (
                    <span className="note-pin">
                      Pinned fault{note.pinnedBy ? ` · ${partyName(note.pinnedBy)}` : ''}
                    </span>
                  ) : null}
                </span>
              </span>
              <button
                type="button"
                className="note-action"
                onClick={() => onArchive([note.id])}
                title="Archive this note"
                aria-label={`Archive note: ${note.text.slice(0, 60)}`}
              >
                <Archive size={13} strokeWidth={1.8} aria-hidden="true" />
                Archive
              </button>
            </li>
          ))}
        </ul>
      )}

      {archived.length > 0 ? (
        showArchived ? (
          <div className="notes-archive">
            <div className="block-label">
              Archived notes <span className="block-cap">{archived.length}</span>
            </div>
            <ul className="note-list">
              {archived.map((note) => (
                <li key={note.id} className="note-row is-archived">
                  <span className="note-main">
                    <span className="note-text">{note.text}</span>
                    <span className="note-meta">
                      <span className="note-agent">{partyName(note.agent)}</span>
                      <span className="note-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="note-time" title={fullTime(note.createdAt)}>
                        {formatClock(note.createdAt)}
                      </span>
                      {note.pinned ? <span className="note-pin">Pinned fault</span> : null}
                      <span className="note-archived-tag">Archived</span>
                    </span>
                  </span>
                  <button
                    type="button"
                    className="note-action"
                    onClick={() => onRestore(note.id)}
                    title="Put this note back on the active board"
                    aria-label={`Restore note: ${note.text.slice(0, 60)}`}
                  >
                    <RotateCcw size={13} strokeWidth={1.8} aria-hidden="true" />
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="notes-archived-hint">{archived.length} archived notes are kept for this project.</p>
        )
      ) : null}
    </section>
  )
}
