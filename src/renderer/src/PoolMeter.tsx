import { useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  AGENT_META,
  type AgentId,
  type AppSettings,
  type FreebuffPool,
  type TaskRole,
  type Turn
} from '@shared/types'
import {
  AGENT_POOLS,
  capState,
  checkerMeasuredMs,
  fixFixMs,
  fixVerifyMs,
  formatHours,
  formatHoursMs,
  formatRowHours,
  freebuffLiveMs,
  freebuffPoolView,
  freebuffRateLabel,
  routerPool,
  taskMeasuredMs,
  turnTotalMs,
  usageReading,
  type PoolInfo
} from '@shared/pool'
import { cx, roleLabel } from './format'

interface CostRow {
  id: string
  step: string
  kind: string
  party: string
  pool: PoolInfo
  hoursMs?: number
  usage: string
  rate?: string
  state?: string
}

interface PoolMeterProps {
  turn: Turn | null
  settings: AppSettings
  pool: FreebuffPool | null
  live: boolean
  now: number
  onTaskCapChange: (hours: number) => void
  onRefreshPool: () => void
}

export function PoolMeter({
  turn,
  settings,
  pool,
  live,
  now,
  onTaskCapChange,
  onRefreshPool
}: PoolMeterProps) {
  const [capInput, setCapInput] = useState(() => String(settings.taskHourCap ?? 0))
  useEffect(() => {
    setCapInput(String(settings.taskHourCap ?? 0))
  }, [settings.taskHourCap])

  const rows = useMemo<CostRow[]>(() => {
    if (!turn) return []
    const list: CostRow[] = []
    const usageFor = (agent: AgentId, role?: TaskRole): string => {
      const task =
        turn.tasks.find((item) => item.agent === agent && role && item.role === role) ??
        turn.tasks.find((item) => item.agent === agent)
      const usage = task?.usageAtStart ?? turn.checks.find((item) => item.agent === agent)?.usage
      return usageReading(usage)
    }

    if (turn.router) {
      const isCodexRouter = settings.router.kind === 'codex'
      list.push({
        id: 'router',
        step: 'Router call',
        kind: 'Plan',
        party: turn.router.label ?? 'Router',
        pool: routerPool(settings.router),
        hoursMs: turn.router.durationMs,
        usage: isCodexRouter ? usageFor('codex') : 'not measured'
      })
    }

    for (const task of turn.tasks) {
      if (!task.role) continue
      list.push({
        id: `task-${task.agent}`,
        step: task.title ?? roleLabel(task.role),
        kind: roleLabel(task.role),
        party: AGENT_META[task.agent].name,
        pool: AGENT_POOLS[task.agent],
        hoursMs: taskMeasuredMs(task, now),
        usage: usageReading(task.usageAtStart ?? turn.checks.find((item) => item.agent === task.agent)?.usage),
        rate: task.agent === 'freebuff' ? freebuffRateLabel(pool) : undefined,
        state: task.state
      })
    }

    for (const round of turn.fixRounds ?? []) {
      const worker = AGENT_META[round.to].name
      list.push({
        id: `fix-${round.round}`,
        step: `Fix round ${round.round}`,
        kind: 'Fix',
        party: worker,
        pool: AGENT_POOLS[round.to],
        hoursMs: fixFixMs(round, now),
        usage: usageFor(round.to),
        rate: round.to === 'freebuff' ? freebuffRateLabel(pool) : undefined,
        state: round.state
      })
      const verifying =
        round.verifyStartedAt !== undefined ||
        round.verifyDurationMs !== undefined ||
        round.reviewLogId !== undefined ||
        round.reviewNote !== undefined
      if (verifying) {
        list.push({
          id: `verify-${round.round}`,
          step: `Verify fix round ${round.round}`,
          kind: 'Verify',
          party: `${AGENT_META[round.from].name} (Reviewer)`,
          pool: AGENT_POOLS[round.from],
          hoursMs: fixVerifyMs(round, now),
          usage: usageFor(round.from, 'review'),
          rate: round.from === 'freebuff' ? freebuffRateLabel(pool) : undefined,
          state: round.state
        })
      }
    }

    if (turn.checker) {
      list.push({
        id: 'checker',
        step: 'Local check · scripts and short review',
        kind: 'Check',
        party: 'Local checker',
        pool: AGENT_POOLS.checker,
        hoursMs: checkerMeasuredMs(turn.checker, now),
        usage: 'not measured',
        state: turn.checker.state
      })
    }
    return list
  }, [turn, settings.router, pool, now])

  const totalMs = turnTotalMs(turn, now)
  const totalLabel = turn ? formatHoursMs(totalMs) : 'not measured'
  const capInfo = capState(totalMs, settings.taskHourCap)
  const cap = settings.taskHourCap

  const liveMs = live ? freebuffLiveMs(turn, now) : 0
  const poolView = freebuffPoolView(pool, liveMs)
  const freebuffPct = poolView.percent
  const freebuffOver = poolView.measuredHours > poolView.limitHours
  const providerReading =
    pool && pool.reportedHours !== null && pool.reportedHours !== undefined
      ? formatHours(pool.reportedHours)
      : 'not measured'

  const parsedCap = Number(capInput)
  const capValid = capInput.trim() !== '' && Number.isFinite(parsedCap) && parsedCap >= 0 && parsedCap <= 168
  const applyCap = (): void => {
    if (!capValid) return
    const rounded = Math.round(parsedCap * 100) / 100
    setCapInput(String(rounded))
    if (Math.abs(rounded - cap) > 0.0001) onTaskCapChange(rounded)
  }

  return (
    <section className="work-section pool-view" aria-label="Pool meter">
      <header className="work-head work-head-row">
        <div>
          <h2>Pool meter</h2>
          <p className="work-sub">What this task costs, and which pool it draws from.</p>
        </div>
        <button
          type="button"
          className="ghost-btn"
          onClick={onRefreshPool}
          title="Read today's Freebuff meter again"
        >
          <RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
          Refresh
        </button>
      </header>

      <div className={cx('pool-hero', freebuffOver && 'is-over')}>
        <div className="pool-hero-top">
          <div>
            <div className="block-label">Freebuff daily free pool · today</div>
            {pool ? (
              <div className="pool-hero-number">
                {formatHours(poolView.measuredHours)}
                <span className="pool-hero-limit"> of {formatHours(poolView.limitHours)}</span>
              </div>
            ) : (
              <div className="pool-hero-number is-pending">Reading today&apos;s pool…</div>
            )}
            <div className="pool-hero-sub">
              Measured by Nucleus today{pool ? ` · ${pool.date}` : ''}
              {live && liveMs > 0 ? ` · ${formatHoursMs(liveMs)} live` : ''}
            </div>
          </div>
          <div className="pool-hero-rate">
            <span className="block-label">Rate for this model</span>
            <span className="pool-hero-rate-value">{freebuffRateLabel(pool)}</span>
          </div>
        </div>
        <div
          className="meter-track"
          role="meter"
          aria-label="Freebuff daily pool used today"
          aria-valuemin={0}
          aria-valuemax={poolView.limitHours}
          aria-valuenow={Number(poolView.measuredHours.toFixed(3))}
        >
          <span
            className={cx('meter-fill', freebuffOver && 'is-over')}
            style={{ width: `${pool ? Math.max(poolView.measuredHours > 0 ? 2 : 0, freebuffPct) : 0}%` }}
          />
        </div>
        <div className="pool-hero-foot">
          <span>
            {pool ? `${Math.round(poolView.percent)}% of the daily pool measured` : 'Waiting for the pool reading'}
            {freebuffOver ? ' · over the daily limit' : ''}
          </span>
          <span className="pool-hero-reported">
            Reported by Freebuff: <strong>{providerReading}</strong>
          </span>
        </div>
        <p className="pool-note">
          {pool?.note ?? 'Freebuff does not report pool usage. This meter shows task time that Nucleus measured today.'}{' '}
          The meter counts today in your local time. Each Freebuff model spends pool hours at its own rate.
        </p>
      </div>

      <div className="pool-summary">
        <div className="pool-stat">
          <div className="block-label">This task</div>
          <div className="pool-stat-number">{totalLabel}</div>
          <div className="pool-stat-sub">Adds the measured hours of every step: router, agents, fixes and local check.</div>
        </div>
        <div className="pool-cap">
          <label className="block-label" htmlFor="task-hour-cap">
            Soft cap per task
          </label>
          <div className="pool-cap-row">
            <input
              id="task-hour-cap"
              className="text-input pool-cap-input"
              type="number"
              min={0}
              max={168}
              step={0.05}
              value={capInput}
              onChange={(event) => setCapInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  applyCap()
                }
              }}
              aria-describedby="task-hour-cap-note"
            />
            <span className="pool-cap-unit">h</span>
            <button
              type="button"
              className="ghost-btn"
              onClick={applyCap}
              disabled={!capValid || Math.abs((Number.isFinite(parsedCap) ? parsedCap : -1) - cap) < 0.0001}
            >
              Apply
            </button>
          </div>
          <p className="pool-cap-note" id="task-hour-cap-note">
            {cap > 0
              ? 'Warns at 80% and when the task crosses the cap. The run does not stop. Set 0 to turn the warning off.'
              : 'Soft cap is off. Set hours to get a warning before a task gets expensive.'}
          </p>
        </div>
      </div>

      {turn ? (
        capInfo.level === 'near' || capInfo.level === 'over' ? (
          <div className={cx('cap-alert', `is-${capInfo.level}`)} role={capInfo.level === 'over' ? 'alert' : 'status'}>
            <span className="cap-alert-mark" aria-hidden="true">
              !
            </span>
            <span>{capInfo.message}</span>
          </div>
        ) : capInfo.level === 'ok' ? (
          <p className="cap-line">{capInfo.message}</p>
        ) : (
          <p className="cap-line">No soft cap set.</p>
        )
      ) : null}

      {rows.length > 0 ? (
        <div className="pool-table-wrap">
          <div className="pool-table" role="table" aria-label="Cost by step">
            <div className="pool-table-head" role="row">
              <span role="columnheader">Step</span>
              <span role="columnheader">Agent</span>
              <span role="columnheader">Pool</span>
              <span role="columnheader">Hours</span>
              <span role="columnheader">Provider usage</span>
            </div>
            {rows.map((row) => (
              <div className="pool-row" role="row" key={row.id}>
                <span className="pool-cell pool-cell-step" role="cell">
                  <span className="pool-step-kind">{row.kind}</span>
                  <span className="pool-step-name">{row.step}</span>
                </span>
                <span className="pool-cell" role="cell">
                  {row.party}
                </span>
                <span className="pool-cell pool-cell-pool" role="cell">
                  <span className={cx('pool-pill', `pool-${row.pool.kind}`)}>{row.pool.name}</span>
                  {row.rate ? <span className="pool-rate-small">{row.rate}</span> : null}
                </span>
                <span className={cx('pool-cell pool-cell-hours', row.hoursMs === undefined && 'is-empty')} role="cell">
                  {formatRowHours(row.hoursMs)}
                </span>
                <span
                  className={cx('pool-cell pool-cell-usage', row.usage === 'not measured' && 'is-empty')}
                  role="cell"
                  title={row.usage}
                >
                  {row.usage}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="pool-empty">
          Send a task to see the cost of each step and its pool. Local Ollama steps count no pool hours.
        </p>
      )}

      <p className="pool-footnote">
        Hours are task wall time measured by Nucleus. Provider usage comes only from each CLI&apos;s own reading;{' '}
        <strong>not measured</strong> means no number was available, so none is shown. Local Ollama uses no pool.
      </p>
    </section>
  )
}
