import { useEffect, useMemo, useState } from 'react'
import { Archive, RotateCcw } from 'lucide-react'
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
    <section className="work-panel notes-board" aria-label="Shared notes board">
      <header className="work-panel-head notes-head">
        <div>
          <div className="eyebrow">Shared notes board</div>
          <h2>One-line notes from the team</h2>
        </div>
        <div className="notes-actions">
          {active.length > 0 ? (
            confirmClear ? (
              <span className="notes-confirm" role="group" aria-label="Confirm clear board">
                <span>Archive all {active.length} active notes?</span>
                <button type="button" className="mini-btn" onClick={archiveAll}>
                  Archive all
                </button>
                <button type="button" className="mini-btn" onClick={() => setConfirmClear(false)}>
                  Keep
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="mini-btn"
                onClick={() => setConfirmClear(true)}
                title="Clear the board by moving all active notes to the archive"
              >
                <Archive size={12} strokeWidth={1.8} aria-hidden="true" />
                Clear board
              </button>
            )
          ) : null}
          <button
            type="button"
            className={cx('mini-btn', showArchived && 'is-active')}
            onClick={() => setShowArchived((value) => !value)}
            aria-pressed={showArchived}
            disabled={archived.length === 0}
          >
            {showArchived ? 'Hide archived' : `Show archived (${archived.length})`}
          </button>
        </div>
      </header>

      <p className="notes-caption">
        Agents read the newest notes before each task and do not repeat a note that is already here. A reviewer can
        pin a fault note. Notes belong to this project and are saved between app runs.
      </p>

      {active.length === 0 ? (
        <div className="notes-empty">
          <strong>The board is clear.</strong>
          <span>Agents add one-line notes at the end of each task. A reviewer pins a fault when it finds one.</span>
        </div>
      ) : (
        <ul className="note-list">
          {active.map((note) => (
            <li key={note.id} className={cx('note-row', note.pinned && 'is-pinned')}>
              <div className="note-main">
                <p className="note-text">{note.text}</p>
                <div className="note-meta">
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
                </div>
              </div>
              <button
                type="button"
                className="note-action"
                onClick={() => onArchive([note.id])}
                title="Archive this note"
                aria-label={`Archive note: ${note.text.slice(0, 60)}`}
              >
                <Archive size={12} strokeWidth={1.8} aria-hidden="true" />
                Archive
              </button>
            </li>
          ))}
        </ul>
      )}

      {archived.length > 0 ? (
        showArchived ? (
          <div className="notes-archive">
            <div className="thread-label">
              Archived notes <span className="thread-cap">{archived.length}</span>
            </div>
            <ul className="note-list">
              {archived.map((note) => (
                <li key={note.id} className="note-row is-archived">
                  <div className="note-main">
                    <p className="note-text">{note.text}</p>
                    <div className="note-meta">
                      <span className="note-agent">{partyName(note.agent)}</span>
                      <span className="note-sep" aria-hidden="true">
                        ·
                      </span>
                      <span className="note-time" title={fullTime(note.createdAt)}>
                        {formatClock(note.createdAt)}
                      </span>
                      {note.pinned ? <span className="note-pin">Pinned fault</span> : null}
                      <span className="note-archived-tag">Archived</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="note-action"
                    onClick={() => onRestore(note.id)}
                    title="Put this note back on the active board"
                    aria-label={`Restore note: ${note.text.slice(0, 60)}`}
                  >
                    <RotateCcw size={12} strokeWidth={1.8} aria-hidden="true" />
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
