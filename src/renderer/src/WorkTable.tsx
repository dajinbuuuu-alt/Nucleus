import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { ReactNode } from 'react'
import type {
  AgentId,
  AppSettings,
  FreebuffPool,
  ProjectNote,
  Turn
} from '@shared/types'
import { formatHoursMs, type SeatId } from '@shared/pool'
import './worktable.css'
import { cx } from './format'
import { NotesBoard } from './NotesBoard'
import { PoolMeter } from './PoolMeter'
import { PairPanel, SkillsPanel, WorktreePanel } from './V2Panels'
import { WORK_TABS, noteBadge, workTabLabel, type WorkTab } from './workTabs'
import {
  buildSeats,
  deriveHandoffs,
  type Handoff,
  type HandoffKind,
  type SeatStatus
} from './worktableModel'

const CARD_W = 228
const CARD_H = 64

const KIND_LABEL: Record<HandoffKind, string> = {
  note: 'Note',
  work: 'Work',
  check: 'Local check',
  fix: 'Fix',
  verify: 'Verify'
}

const STATUS_LABEL: Record<SeatStatus, string> = {
  idle: 'Idle',
  working: 'Working',
  waiting: 'Waiting'
}

interface HandoffLayerProps {
  cards: Handoff[]
  loop: boolean
  getSeatRect: (seat: SeatId) => DOMRect | null
}

type LayerPhase = 'dormant' | 'idle' | 'place' | 'move' | 'hold' | 'out'

/**
 * Moves one handoff card from its source seat to its target seat. Demo data
 * cycles through the cards; a live or finished real run shows each new card
 * once. Reduced motion hides the moving layer and keeps the feed below.
 */
function HandoffLayer({ cards, loop, getSeatRect }: HandoffLayerProps) {
  const [reduce, setReduce] = useState(false)
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!query) return
    setReduce(query.matches)
    const on = (): void => setReduce(query.matches)
    query.addEventListener?.('change', on)
    return () => query.removeEventListener?.('change', on)
  }, [])

  const cardsRef = useRef(cards)
  cardsRef.current = cards
  const loopRef = useRef(loop)
  loopRef.current = loop
  const cardsKey = cards.map((card) => card.id).join('|')

  const initialCursor = cards.length > 0 ? (loop ? 0 : cards.length - 1) : 0
  const [cursor, setCursor] = useState(initialCursor)
  const seenRef = useRef<Set<string>>(new Set(cards.map((card) => card.id)))
  const [phase, setPhase] = useState<LayerPhase>(cards.length > 0 ? 'idle' : 'dormant')
  const [pos, setPos] = useState<{ x: number; y: number; tx: number; ty: number } | null>(null)

  const safeCursor = cards.length > 0 ? (cursor < cards.length ? cursor : 0) : 0
  const active = cards.length > 0 ? cards[safeCursor] : null

  // Notice new cards when a live run adds one. Old cards stay seen.
  useEffect(() => {
    const list = cardsRef.current
    if (list.length === 0) {
      seenRef.current = new Set()
      setPos(null)
      setPhase('dormant')
      return
    }
    const ids = new Set(list.map((card) => card.id))
    for (const id of [...seenRef.current]) {
      if (!ids.has(id)) seenRef.current.delete(id)
    }
    const fresh = list
      .map((card, index) => ({ card, index }))
      .filter(({ card }) => !seenRef.current.has(card.id))
    if (fresh.length === 0) return
    for (const { card } of fresh) seenRef.current.add(card.id)
    setPos(null)
    setCursor(fresh[0].index)
    setPhase('idle')
  }, [cardsKey])

  // Measure the two seats when a card becomes ready to move.
  useEffect(() => {
    if (reduce) {
      if (phase !== 'dormant') setPhase('dormant')
      return
    }
    if (phase !== 'idle' || !active) return
    const from = getSeatRect(active.from)
    const to = getSeatRect(active.to)
    if (!from || !to) return
    setPos({
      x: from.left + from.width / 2 - CARD_W / 2,
      y: from.top + from.height / 2 - CARD_H / 2,
      tx: to.left + to.width / 2 - CARD_W / 2,
      ty: to.top + to.height / 2 - CARD_H / 2
    })
    setPhase('place')
  }, [phase, active, reduce, getSeatRect])

  // Keep the moving card on its seats when the window changes size.
  useEffect(() => {
    if (!active || reduce || (phase !== 'place' && phase !== 'move' && phase !== 'hold')) return
    const onResize = (): void => {
      const from = getSeatRect(active.from)
      const to = getSeatRect(active.to)
      if (!from || !to) return
      setPos({
        x: from.left + from.width / 2 - CARD_W / 2,
        y: from.top + from.height / 2 - CARD_H / 2,
        tx: to.left + to.width / 2 - CARD_W / 2,
        ty: to.top + to.height / 2 - CARD_H / 2
      })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [active, phase, reduce, getSeatRect])

  // Calm timing: appear at the source seat, move, hold, fade, then next card.
  useEffect(() => {
    if (reduce || !active) return
    if (phase === 'place') {
      let raf2 = 0
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setPhase('move'))
      })
      return () => {
        cancelAnimationFrame(raf1)
        cancelAnimationFrame(raf2)
      }
    }
    if (phase === 'move') {
      const timer = window.setTimeout(() => setPhase('hold'), 1180)
      return () => window.clearTimeout(timer)
    }
    if (phase === 'hold') {
      const timer = window.setTimeout(() => setPhase('out'), 1000)
      return () => window.clearTimeout(timer)
    }
    if (phase === 'out') {
      const timer = window.setTimeout(() => {
        const list = cardsRef.current
        if (!loopRef.current || list.length === 0) {
          setPhase('dormant')
          return
        }
        setCursor((safeCursor + 1) % list.length)
        setPhase('idle')
      }, 260)
      return () => window.clearTimeout(timer)
    }
  }, [phase, active, reduce, safeCursor])

  if (reduce || !active || !pos) return null
  if (phase !== 'place' && phase !== 'move' && phase !== 'hold' && phase !== 'out') return null

  const style: CSSProperties = {
    width: CARD_W,
    minHeight: CARD_H,
    transform:
      phase === 'place'
        ? `translate(${pos.x}px, ${pos.y}px)`
        : `translate(${pos.tx}px, ${pos.ty}px)`,
    opacity: phase === 'out' ? 0 : 1,
    transition: phase === 'place' ? 'none' : undefined
  }

  return (
    <div className="handoff-layer" aria-hidden="true">
      <div className={cx('handoff-card', `is-${phase}`, `kind-${active.kind}`)} style={style}>
        <div className="handoff-card-head">
          <span className="handoff-kind">{KIND_LABEL[active.kind]}</span>
          <span className="handoff-route">
            {active.fromName}
            <span className="handoff-arrow"> → </span>
            {active.toName}
          </span>
        </div>
        <p className="handoff-card-text">{active.text}</p>
      </div>
    </div>
  )
}

function HandoffFeed({ cards }: { cards: Handoff[] }): ReactNode {
  const recent = cards.slice(-4).reverse()
  if (recent.length === 0) {
    return (
      <div className="handoff-feed is-empty">
        Cards appear here when work or a note passes from one seat to another. Sample data animates them in the preview.
      </div>
    )
  }
  return (
    <div className="handoff-feed" aria-label="Recent handoffs">
      <div className="handoff-feed-head">
        <span className="block-label">Cards passed between seats</span>
        <span className="block-cap">latest {recent.length}</span>
      </div>
      <ul className="handoff-feed-list">
        {recent.map((card) => (
          <li key={card.id} className={cx('handoff-feed-row', `kind-${card.kind}`)}>
            <span className="handoff-feed-kind">{KIND_LABEL[card.kind]}</span>
            <span className="handoff-feed-route">
              {card.fromName} → {card.toName}
            </span>
            <span className="handoff-feed-text">{card.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

interface WorkTableProps {
  projectName: string
  turn: Turn | null
  live: boolean
  settings: AppSettings
  notes: ProjectNote[]
  pool: FreebuffPool | null
  isDemo: boolean
  onOpenLog: (logId: string, label: string, title: string, agent?: AgentId) => void
  onTaskCapChange: (hours: number) => void
  onRefreshPool: () => void
  onArchiveNotes: (noteIds?: string[]) => void
  onRestoreNote: (noteId: string) => void
  onTurnUpdated: (turn: Turn) => void
}

/**
 * The Work view. Three tabs keep the secondary things apart and easy to find:
 * the work table, the pool meter and the shared notes board.
 */
export function WorkTable({
  projectName,
  turn,
  live,
  settings,
  notes,
  pool,
  isDemo,
  onOpenLog,
  onTaskCapChange,
  onRefreshPool,
  onArchiveNotes,
  onRestoreNote,
  onTurnUpdated
}: WorkTableProps) {
  const [tab, setTab] = useState<WorkTab>('table')
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (!live) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live, turn?.id])

  const preferred = settings.reviewer.agent
  const seats = useMemo(() => buildSeats(turn, settings, now), [turn, settings, now])
  const cards = useMemo(() => deriveHandoffs(turn, preferred), [turn, preferred])
  const activeNoteCount = notes.filter((note) => !note.archived).length
  const noteCount = noteBadge(activeNoteCount)

  const stageRef = useRef<HTMLDivElement>(null)
  const seatRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const getSeatRect = useCallback((seat: SeatId): DOMRect | null => {
    const stage = stageRef.current
    const element = seatRefs.current[seat]
    if (!stage || !element) return null
    const stageRect = stage.getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    return new DOMRect(rect.left - stageRect.left, rect.top - stageRect.top, rect.width, rect.height)
  }, [])

  const selectTab = (next: WorkTab): void => {
    setTab(next)
    if (next === 'pool') onRefreshPool()
  }

  return (
    <div className="work-scroll">
      <div className="work-col">
        <div className="work-tabs">
          <div className="segmented" role="group" aria-label="Work views">
            {WORK_TABS.map((item) => (
              <button
                key={item}
                type="button"
                className={cx('seg-btn', tab === item && 'is-active')}
                onClick={() => selectTab(item)}
                aria-pressed={tab === item}
              >
                {workTabLabel(item)}
                {item === 'notes' && noteCount ? (
                  <span className="seg-count" title={`${activeNoteCount} active notes`}>
                    {noteCount}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <span className={cx('run-state', live && 'is-live')} role="status">
            <span className="status-dot" aria-hidden="true" />
            {live ? 'Live run' : turn ? 'Last run' : 'No run yet'}
          </span>
        </div>

        {tab === 'table' ? (
          <section className="work-section" aria-label={`Work table for ${projectName}`}>
            <header className="work-head">
              <h2>{live ? 'The team is at work' : turn ? 'Where the last task sat' : 'Seats around the table'}</h2>
              <p className="work-sub">
                Each agent has a seat at the table. Click a seat to open its log. Hours are measured task time.
                {isDemo ? ' Sample data.' : ''}
              </p>
            </header>

            <div className="worktable-stage" ref={stageRef}>
              <div className="seat-grid">
                {seats.map((seat) => {
                  const hours = seat.hoursMs === undefined ? 'not measured' : formatHoursMs(seat.hoursMs)
                  return (
                    <button
                      key={seat.seat}
                      type="button"
                      ref={(element) => {
                        seatRefs.current[seat.seat] = element
                      }}
                      className={cx('seat', `seat-${seat.seat}`, `is-${seat.status}`)}
                      onClick={() => {
                        if (seat.logId) onOpenLog(seat.logId, seat.logLabel, seat.logTitle, seat.agent)
                      }}
                      disabled={!seat.logId}
                      title={seat.logId ? `Open ${seat.name} log` : 'No log for this seat yet'}
                      aria-label={`${seat.name} seat, ${STATUS_LABEL[seat.status]}. ${seat.task}. Hours used: ${hours}.${
                        seat.logId ? ' Open log.' : ' No log yet.'
                      }`}
                    >
                      <span className="seat-top">
                        <span className="avatar" aria-hidden="true">
                          {seat.monogram}
                        </span>
                        <span className="seat-name-block">
                          <span className="seat-name">{seat.name}</span>
                          <span className="seat-sub">{seat.sub}</span>
                        </span>
                        <span className={cx('status', `tone-${seat.status}`)}>
                          <span className="status-dot" aria-hidden="true" />
                          {STATUS_LABEL[seat.status]}
                        </span>
                      </span>
                      <span className="seat-task">
                        {seat.task}
                        {seat.detail ? <span className="seat-detail"> · {seat.detail}</span> : null}
                      </span>
                      {seat.switchNote ? <span className="seat-why is-switch">{seat.switchNote}</span> : null}
                      {seat.why ? <span className="seat-why">Why: {seat.why}</span> : null}
                      {seat.part ? (
                        <span className="seat-branch">
                          Part {seat.part}{seat.owns && seat.owns.length > 0 ? ` · owns ${seat.owns.join(', ')}` : ''}
                        </span>
                      ) : null}
                      {seat.branch ? <span className="seat-branch">Branch: {seat.branch}</span> : null}
                      <span className="seat-foot">
                        <span className="seat-hours">
                          Hours used <strong>{hours}</strong>
                        </span>
                        <span className="seat-log-hint">
                          {seat.logId ? 'Open log' : seat.status === 'idle' ? 'No log' : 'Waiting'}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
              <HandoffLayer key={turn?.id ?? 'no-turn'} cards={cards} loop={isDemo} getSeatRect={getSeatRect} />
            </div>

            <HandoffFeed cards={cards} />
            <PairPanel turn={turn} onTurnUpdated={onTurnUpdated} />
            <WorktreePanel turn={turn} onTurnUpdated={onTurnUpdated} />
          </section>
        ) : null}

        {tab === 'pool' ? (
          <PoolMeter
            turn={turn}
            settings={settings}
            pool={pool}
            live={live}
            now={now}
            onTaskCapChange={onTaskCapChange}
            onRefreshPool={onRefreshPool}
          />
        ) : null}

        {tab === 'notes' ? (
          <>
            <NotesBoard notes={notes} onArchive={onArchiveNotes} onRestore={onRestoreNote} />
            <SkillsPanel />
          </>
        ) : null}
      </div>
    </div>
  )
}
