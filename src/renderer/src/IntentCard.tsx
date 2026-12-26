import { useEffect, useRef, useState } from 'react'
import { Pencil, Terminal } from 'lucide-react'
import type { BriefResponse, IntentBrief, Turn } from '@shared/types'
import { depthLabel } from '@shared/intent'
import { bridge } from './api'
import { cleanError, cx } from './format'

interface IntentCardProps {
  turn: Turn
  live: boolean
  onTurnUpdated: (turn: Turn) => void
  onOpenLog?: (logId: string, label: string, title: string) => void
}

interface Draft {
  whatYouWant: string
  requirements: string
  doneLooksLike: string
  assumptions: string
}

function draftOf(brief: IntentBrief): Draft {
  return {
    whatYouWant: brief.whatYouWant,
    requirements: brief.requirements.join('\n'),
    doneLooksLike: brief.doneLooksLike,
    assumptions: brief.assumptions.join('\n')
  }
}

function linesOf(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•\d.)]+\s*/, '').trim())
    .filter(Boolean)
}

/**
 * The brief card at the top of a run. It shows what Nucleus understood before
 * any agent got work. Dajin can let it run, edit the brief, or answer the one
 * question when the message was not clear enough.
 */
export function IntentCard({ turn, live, onTurnUpdated, onOpenLog }: IntentCardProps) {
  const brief = turn.intent
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Draft>(() => (brief ? draftOf(brief) : draftOf({ whatYouWant: '', requirements: [], doneLooksLike: '', assumptions: [] })))
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const holding = useRef(false)

  const setHold = (on: boolean): void => {
    holding.current = on
    void bridge.holdBrief(turn.id, on).catch(() => {})
  }

  const startEdit = (): void => {
    setHold(true)
    setEditing(true)
  }

  const cancelEdit = (): void => {
    if (brief) setDraft(draftOf(brief))
    setEditing(false)
    if (holding.current) setHold(false)
  }

  useEffect(() => {
    setEditing(false)
    setAnswer('')
    setError(null)
    if (turn.intent) setDraft(draftOf(turn.intent))
  }, [turn.id, turn.intentState])

  useEffect(
    () => () => {
      if (holding.current) void bridge.holdBrief(turn.id, false).catch(() => {})
      holding.current = false
    },
    [turn.id]
  )

  if (!turn.intent && turn.intentState !== 'planning') return null

  if (!brief) {
    return (
      <section className="intent-card is-planning" aria-label="Intent brief">
        <header className="intent-head">
          <span className="block-label">Intent brief</span>
        </header>
        <div className="working-line">
          <span className="typing-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="working-caption">Thinking about what you want before any agent starts…</span>
        </div>
      </section>
    )
  }

  const quick = brief.depth === 'quick'
  const waiting = turn.intentState === 'needs_answer' && Boolean(brief.question)
  const ready = turn.intentState === 'ready'
  const running = turn.intentState === 'running'

  const resolve = async (response: BriefResponse): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const updated = await bridge.resolveBrief(turn.id, response)
      onTurnUpdated(updated)
      setEditing(false)
      setAnswer('')
      holding.current = false
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  const sendEdited = (): void => {
    void resolve({
      action: 'edit',
      brief: {
        whatYouWant: draft.whatYouWant.trim(),
        requirements: quick ? [] : linesOf(draft.requirements),
        doneLooksLike: quick ? '' : draft.doneLooksLike.trim(),
        assumptions: quick ? [] : linesOf(draft.assumptions)
      }
    })
  }

  return (
    <section className={cx('intent-card', waiting && 'is-question', ready && 'is-ready', running && 'is-running')} aria-label="Intent brief">
      <header className="intent-head">
        <div className="intent-head-main">
          <span className="block-label">Intent brief</span>
          {brief.depth ? (
            <span className={cx('intent-depth', `is-${brief.depth}`)} title="From the overall effort picker. Higher effort gives a deeper read of what you want.">
              {depthLabel(brief.depth)}
            </span>
          ) : null}
          {brief.edited ? <span className="intent-depth is-edited">Edited by you</span> : null}
        </div>
        <div className="intent-head-side">
          {running && live ? <span className="intent-state">Working from this brief</span> : null}
          {ready && !editing ? <span className="intent-state">Starting on its own in a moment</span> : null}
          {turn.intentLogId && onOpenLog ? (
            <button
              type="button"
              className="link-btn"
              onClick={() => onOpenLog(turn.intentLogId!, 'Intent log', brief.whatYouWant)}
            >
              <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
              Intent log
            </button>
          ) : null}
        </div>
      </header>

      {editing ? (
        <div className="intent-edit">
          <label className="intent-field">
            <span className="slot-label">What you want</span>
            <input
              className="text-input"
              value={draft.whatYouWant}
              onChange={(event) => setDraft({ ...draft, whatYouWant: event.target.value })}
              placeholder="One line: what do you really want?"
              autoFocus
            />
          </label>
          {quick ? (
            <p className="field-help">Quick read: one line only. Pick a higher overall effort for a deeper brief with requirements.</p>
          ) : (
            <>
              <label className="intent-field">
                <span className="slot-label">Requirements (one per line)</span>
                <textarea
                  className="text-input intent-textarea"
                  rows={4}
                  value={draft.requirements}
                  onChange={(event) => setDraft({ ...draft, requirements: event.target.value })}
                  placeholder="One concrete requirement per line"
                />
              </label>
              <label className="intent-field">
                <span className="slot-label">Done looks like</span>
                <input
                  className="text-input"
                  value={draft.doneLooksLike}
                  onChange={(event) => setDraft({ ...draft, doneLooksLike: event.target.value })}
                  placeholder="One sentence: how will you know it is done?"
                />
              </label>
              <label className="intent-field">
                <span className="slot-label">Assumptions (one per line)</span>
                <textarea
                  className="text-input intent-textarea"
                  rows={2}
                  value={draft.assumptions}
                  onChange={(event) => setDraft({ ...draft, assumptions: event.target.value })}
                  placeholder="Choices Nucleus made where the message was open"
                />
              </label>
            </>
          )}
          <div className="intent-actions">
            <button type="button" className="primary-btn small" onClick={sendEdited} disabled={busy || !draft.whatYouWant.trim()}>
              {busy ? 'Sending…' : 'Send it'}
            </button>
            <button type="button" className="secondary-btn small" onClick={cancelEdit} disabled={busy}>
              Cancel
            </button>
            <span className="field-help">Nucleus runs from the edited brief, without reading your message again.</span>
          </div>
        </div>
      ) : (
        <>
          <div className="intent-body">
            <div className="intent-block">
              <div className="block-label">What you want</div>
              <p className="intent-want">{brief.whatYouWant}</p>
            </div>
            {brief.requirements.length > 0 ? (
              <div className="intent-block">
                <div className="block-label">Requirements</div>
                <ul className="intent-list">
                  {brief.requirements.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {brief.doneLooksLike ? (
              <div className="intent-block">
                <div className="block-label">Done looks like</div>
                <p className="intent-text">{brief.doneLooksLike}</p>
              </div>
            ) : null}
            {brief.assumptions.length > 0 ? (
              <div className="intent-block">
                <div className="block-label">Assumptions</div>
                <ul className="intent-list is-quiet">
                  {brief.assumptions.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {brief.answer ? (
              <div className="intent-block">
                <div className="block-label">Your answer</div>
                <p className="intent-text">{brief.answer}</p>
              </div>
            ) : null}
          </div>

          {waiting && brief.question ? (
            <div className="intent-question" role="group" aria-label="One question before work starts">
              <div className="block-label">One question</div>
              <p className="intent-question-text">{brief.question}</p>
              {brief.defaultAnswer ? (
                <p className="intent-default">
                  <span>Default:</span> {brief.defaultAnswer}
                </p>
              ) : null}
              <div className="intent-answer-row">
                <input
                  className="text-input"
                  value={answer}
                  onChange={(event) => setAnswer(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void resolve({ action: 'answer', answer: answer.trim() || brief.defaultAnswer || '' })
                    }
                  }}
                  placeholder="Type a short answer, or use the default"
                  aria-label="Your answer to the question"
                  disabled={busy}
                />
                <button
                  type="button"
                  className="primary-btn small"
                  onClick={() => void resolve({ action: 'answer', answer: answer.trim() || brief.defaultAnswer || '' })}
                  disabled={busy}
                >
                  {busy ? 'Sending…' : 'Send answer'}
                </button>
                {brief.defaultAnswer ? (
                  <button
                    type="button"
                    className="secondary-btn small"
                    onClick={() => void resolve({ action: 'answer', answer: brief.defaultAnswer! })}
                    disabled={busy}
                  >
                    Use default
                  </button>
                ) : null}
              </div>
              <div className="intent-actions">
                <button type="button" className="secondary-btn small" onClick={startEdit} disabled={busy}>
                  <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
                  Edit brief instead
                </button>
                <span className="field-help">No agent starts until you answer. Nucleus asks one question at most per message.</span>
              </div>
            </div>
          ) : null}

          {ready && !waiting ? (
            <div className="intent-actions">
              <button type="button" className="primary-btn small" onClick={() => void resolve({ action: 'run' })} disabled={busy}>
                Let it run
              </button>
              <button type="button" className="secondary-btn small" onClick={startEdit} disabled={busy}>
                <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
                Edit brief
              </button>
              <span className="field-help">If you do nothing, the run starts on its own from this brief.</span>
            </div>
          ) : null}

          {running && live ? (
            <div className="intent-actions is-quiet">
              <span className="field-help">The brief is shared with the router, every agent, the reviewer and the local checker.</span>
            </div>
          ) : null}
        </>
      )}

      {error ? (
        <div className="task-note-box is-failed" role="alert">
          {error}
        </div>
      ) : null}
    </section>
  )
}
