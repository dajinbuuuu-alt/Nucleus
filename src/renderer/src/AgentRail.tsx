import { RefreshCw, Terminal } from 'lucide-react'
import {
  AGENT_IDS,
  AGENT_META,
  type AgentCheck,
  type AgentId,
  type Turn,
  type UsageInfo
} from '@shared/types'
import { cx, formatReset, groupShort } from './format'

type Tone = 'ready' | 'working' | 'done' | 'skipped' | 'failed' | 'idle'

interface RailEntry {
  label: string
  tone: Tone
  detail: string
  usage?: UsageInfo
  version?: string
  logId?: string
}

interface AgentRailProps {
  checks: AgentCheck[] | null
  checking: boolean
  turn: Turn | null
  turnLabel: string
  enabledAgents: AgentId[]
  onRefresh: () => void
  onOpenLog: (logId: string, label: string, title: string, agent?: AgentId) => void
}

function entryFromTurn(agent: AgentId, turn: Turn, checks: AgentCheck[] | null): RailEntry {
  const task = turn.tasks.find((item) => item.agent === agent)
  const check = turn.checks.find((item) => item.agent === agent) ?? checks?.find((item) => item.agent === agent)
  const base: RailEntry = {
    label: 'Checking',
    tone: 'idle',
    detail: '',
    usage: task?.usageAtStart ?? check?.usage,
    version: check?.version,
    logId: task?.logId
  }
  if (!task || task.state === 'pending') {
    return {
      ...base,
      label: turn.phase === 'checking' ? 'Checking' : 'Ready',
      tone: turn.phase === 'checking' ? 'idle' : 'ready',
      detail: task?.stateReason ?? ''
    }
  }
  switch (task.state) {
    case 'waiting':
      return { ...base, label: 'Waiting', tone: 'idle', detail: task.stateReason ?? 'Waiting for its turn.' }
    case 'working':
      return { ...base, label: 'Working', tone: 'working', detail: task.title ?? 'Working on the request.' }
    case 'done':
      return { ...base, label: 'Done', tone: 'done', detail: task.title ?? 'Finished.' }
    case 'failed':
      return {
        ...base,
        label: 'Failed',
        tone: 'failed',
        detail: task.stateReason ?? task.error ?? 'The run failed. Open its log for details.'
      }
    case 'skipped':
      return { ...base, label: 'Skipped', tone: 'skipped', detail: task.stateReason ?? 'Skipped for this run.' }
    case 'not_needed':
      return {
        ...base,
        label: 'Not needed',
        tone: 'idle',
        detail: task.stateReason ?? 'The router did not assign work to this agent.'
      }
    default:
      return base
  }
}

function entryFromCheck(agent: AgentId, checks: AgentCheck[] | null, enabledAgents: AgentId[]): RailEntry {
  const check = checks?.find((item) => item.agent === agent)
  if (!check) {
    return { label: checks ? 'Not checked' : 'Checking', tone: 'idle', detail: '' }
  }
  const base: RailEntry = { label: 'Ready', tone: 'ready', detail: check.authNote, usage: check.usage, version: check.version }
  if (!check.installed) {
    return { ...base, label: 'Not installed', tone: 'idle', detail: check.skipReason ?? 'CLI not found.' }
  }
  if (!check.available) {
    const label =
      check.skipKind === 'out_of_usage'
        ? 'Out of usage'
        : check.skipKind === 'not_signed_in'
          ? 'Not signed in'
          : check.skipKind === 'check_failed'
            ? 'Check failed'
            : 'Not installed'
    return { ...base, label, tone: check.skipKind === 'check_failed' ? 'failed' : 'skipped', detail: check.skipReason ?? '' }
  }
  if (!enabledAgents.includes(agent)) {
    return { ...base, label: 'Turned off', tone: 'idle', detail: 'Turned off in the agent picker.' }
  }
  return base
}

function UsageBlock({ usage }: { usage?: UsageInfo }) {
  if (!usage) return null
  if (!usage.readable) {
    return (
      <div className="usage usage-unknown">
        <div className="usage-state">Usage unknown</div>
        <p>{usage.summary}</p>
      </div>
    )
  }
  const shown = usage.windows.filter((window) => window.usedPercent > 0)
  return (
    <div className="usage">
      {shown.length === 0 ? (
        <div className="usage-state">All reported windows are unused.</div>
      ) : (
        <div className="usage-windows">
          {shown.map((window, index) => {
            const reset = formatReset(window.resetsAt)
            return (
              <div className="usage-window" key={`${window.group ?? ''}-${window.label}-${index}`}>
                <div className="usage-window-top">
                  <span className="usage-label">
                    {window.group ? `${groupShort(window.group)} · ` : ''}
                    {window.label}
                  </span>
                  <span className={cx('usage-percent', window.usedPercent >= 100 && 'is-full')}>
                    {window.usedPercent}%
                  </span>
                </div>
                <div className="usage-track" aria-hidden="true">
                  <span style={{ width: `${Math.max(2, window.usedPercent)}%` }} />
                </div>
                {reset ? <span className="usage-reset">{reset}</span> : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function AgentRail({
  checks,
  checking,
  turn,
  turnLabel,
  enabledAgents,
  onRefresh,
  onOpenLog
}: AgentRailProps) {
  const eligible = checks?.filter((check) => check.available && enabledAgents.includes(check.agent)).length
  const total = checks?.length ?? 4

  return (
    <aside className="rail" aria-label="Agent status">
      <header className="rail-head">
        <div className="rail-head-text">
          <h2>Agents</h2>
          <p className="rail-sub">
            {turnLabel}
            {checks ? ` · ${eligible} of ${total} ready` : ''}
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={onRefresh}
          disabled={checking}
          title="Check installs, sign-in and usage again"
          aria-label="Check agents again"
        >
          <RefreshCw size={15} strokeWidth={1.7} className={checking ? 'spin' : undefined} />
        </button>
      </header>

      <div className="rail-cards">
        {AGENT_IDS.map((agent) => {
          const meta = AGENT_META[agent]
          const entry = turn ? entryFromTurn(agent, turn, checks) : entryFromCheck(agent, checks, enabledAgents)
          return (
            <article className={cx('agent-status', `tone-${entry.tone}`)} key={agent}>
              <header className="agent-status-head">
                <span className="avatar" aria-hidden="true">
                  {meta.monogram}
                </span>
                <div className="agent-status-name">
                  <h3>{meta.name}</h3>
                  <span className="agent-status-cmd">{meta.command}</span>
                </div>
                <span className={cx('status', `tone-${entry.tone}`)}>
                  <span className="status-dot" aria-hidden="true" />
                  {entry.label}
                </span>
              </header>

              {entry.detail ? <p className="agent-status-detail">{entry.detail}</p> : null}
              <UsageBlock usage={entry.usage} />

              <footer className="agent-status-foot">
                <span className="agent-status-version">{entry.version ? entry.version : 'Version not reported'}</span>
                {entry.logId ? (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() =>
                      onOpenLog(
                        entry.logId!,
                        `${meta.name} log`,
                        entry.detail || `${meta.name} run`,
                        agent
                      )
                    }
                  >
                    <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
                    Log
                  </button>
                ) : null}
              </footer>
            </article>
          )
        })}
      </div>

      <p className="rail-note">
        Usage comes only from each CLI. Unknown means no reliable number was available.
      </p>
    </aside>
  )
}
