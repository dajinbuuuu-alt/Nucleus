import { Terminal } from 'lucide-react'
import {
  AGENT_META,
  type AgentId,
  type AgentMessage,
  type BoardItem,
  type CheckerResult,
  type FixRound,
  type TaskState,
  type Turn,
  type TurnTask
} from '@shared/types'
import { boardStatusLabel, cx, formatClock, formatDuration, partyName, roleLabel } from './format'
import { IntentCard } from './IntentCard'
import { Markdown } from './Markdown'

interface TurnViewProps {
  turn: Turn
  live: boolean
  onOpenLog: (logId: string, label: string, title: string, agent?: AgentId) => void
  onTurnUpdated?: (turn: Turn) => void
}

const STATE_LABEL: Record<TaskState, string> = {
  pending: 'Queued',
  waiting: 'Waiting',
  working: 'Working',
  done: 'Done',
  skipped: 'Skipped',
  failed: 'Failed',
  not_needed: 'Not needed'
}

function toneFor(state: TaskState): string {
  if (state === 'done') return 'done'
  if (state === 'working') return 'working'
  if (state === 'failed') return 'failed'
  if (state === 'skipped') return 'skipped'
  return 'idle'
}

function AgentCard({
  task,
  liveTurn,
  onOpenLog
}: {
  task: TurnTask
  liveTurn: boolean
  onOpenLog: TurnViewProps['onOpenLog']
}) {
  const meta = AGENT_META[task.agent]
  const isWorking = task.state === 'working' && liveTurn
  const showNote =
    task.stateReason && (task.state === 'waiting' || task.state === 'skipped' || task.state === 'failed')
  const showLog = Boolean(task.logId) && task.state !== 'waiting' && task.state !== 'pending'
  const duration = formatDuration(task.durationMs)
  const slot = task.model || task.effort ? `${task.model || 'CLI default'}${task.effort ? ` · ${task.effort}` : ''}` : null

  return (
    <article className={cx('agent-card', `state-${task.state}`)}>
      <header className="agent-card-head">
        <span className="avatar" aria-hidden="true">
          {meta.monogram}
        </span>
        <div className="agent-card-title">
          <div className="agent-card-name-row">
            <span className="agent-card-name">{meta.name}</span>
            {task.role ? <span className="agent-card-role">{roleLabel(task.role)}</span> : null}
            {duration ? <span className="agent-card-duration">{duration}</span> : null}
          </div>
          <h4 className="agent-task-title">{task.title}</h4>
          {slot ? <span className="agent-slot">{slot}</span> : null}
        </div>
        <div className="agent-card-side">
          <span className={cx('status', `tone-${toneFor(task.state)}`)}>
            <span className="status-dot" aria-hidden="true" />
            {STATE_LABEL[task.state]}
          </span>
          {showLog ? (
            <button
              type="button"
              className="link-btn"
              onClick={() => onOpenLog(task.logId!, `${meta.name} log`, task.title ?? `${meta.name} task`, task.agent)}
            >
              <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
              Log
            </button>
          ) : null}
        </div>
      </header>

      {isWorking && !task.output ? (
        <div className="working-line" aria-label={`${meta.name} is working`}>
          <span className="typing-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="working-caption">Reading the project and working on the task</span>
        </div>
      ) : null}

      {task.output ? (
        <div className="agent-output">
          <Markdown text={task.output} />
          {isWorking ? <span className="stream-caret" aria-hidden="true" /> : null}
        </div>
      ) : null}

      {showNote && task.state === 'waiting' ? <p className="task-note">{task.stateReason}</p> : null}

      {showNote && (task.state === 'skipped' || task.state === 'failed') ? (
        <div className={cx('task-note-box', task.state === 'failed' ? 'is-failed' : 'is-skipped')}>
          {task.stateReason}
        </div>
      ) : null}

      {task.state === 'failed' && task.error && task.stateReason !== task.error ? (
        <p className="task-error-detail">{task.error}</p>
      ) : null}
    </article>
  )
}

function BoardBlock({ board }: { board: BoardItem[] }) {
  return (
    <div className="shared-block">
      <div className="block-label">Task board</div>
      <ul className="board-list">
        {board.map((item) => (
          <li key={item.id} className="board-row">
            <span className="board-id">{item.id}</span>
            <div className="board-main">
              <div className="board-title-line">
                <span className="board-title">{item.title}</span>
                <span className="board-owner">{partyName(item.owner)}</span>
                <span className={cx('board-status', `is-${item.status}`)}>
                  <span className="status-dot" aria-hidden="true" />
                  {boardStatusLabel(item.status)}
                </span>
              </div>
              {item.note ? <p className="board-note">{item.note}</p> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function MessageBlock({ messages }: { messages: AgentMessage[] }) {
  return (
    <div className="shared-block">
      <div className="block-label">Messages between agents</div>
      <ol className="message-list">
        {messages.map((message) => (
          <li key={message.id} className="message-row">
            <span className="message-route">
              {partyName(message.from)}
              <span className="message-arrow" aria-hidden="true">
                →
              </span>
              {partyName(message.to)}
            </span>
            <span className="message-text">{message.text}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function CheckerBlock({
  checker,
  live,
  turn,
  onOpenLog
}: {
  checker: CheckerResult
  live: boolean
  turn: Turn
  onOpenLog: TurnViewProps['onOpenLog']
}) {
  const label =
    checker.state === 'done'
      ? 'Done'
      : checker.state === 'working'
        ? 'Working'
        : checker.state === 'failed'
          ? 'Failed'
          : 'Skipped'
  const tone =
    checker.state === 'done' ? 'done' : checker.state === 'working' ? 'working' : checker.state === 'failed' ? 'failed' : 'idle'
  return (
    <div className="shared-block checker-block">
      <div className="checker-head">
        <div className="checker-title-block">
          <div className="block-label">Local check</div>
          <div className="checker-model">
            {checker.model || 'No local model selected'}
            <span className="checker-model-sep">·</span>
            build, tests, lint and a short sanity review
          </div>
        </div>
        <div className="checker-actions">
          <span className={cx('status', `tone-${tone}`)}>
            <span className="status-dot" aria-hidden="true" />
            {label}
          </span>
          {checker.logId ? (
            <button
              type="button"
              className="link-btn"
              onClick={() => onOpenLog(checker.logId!, 'Local checker log', turn.userMessage.slice(0, 80))}
            >
              <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
              Log
            </button>
          ) : null}
        </div>
      </div>

      {checker.note ? <p className="checker-note">{checker.note}</p> : null}

      {checker.state === 'working' && checker.commands.length === 0 ? (
        <div className="working-line">
          <span className="typing-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="working-caption">Running project checks</span>
        </div>
      ) : null}

      {checker.commands.length > 0 ? (
        <ul className="checker-commands">
          {checker.commands.map((command) => (
            <li key={command.name}>
              <div className="checker-cmd-row">
                <span className="checker-cmd-name">{command.name}</span>
                <span className="checker-cmd-script">{command.command}</span>
                <span className={cx('checker-cmd-code', command.code === 0 && 'is-pass', command.code !== 0 && 'is-fail')}>
                  {command.code === 0 ? 'pass' : command.code === null ? 'stopped' : `exit ${command.code}`}
                </span>
                <span className="checker-cmd-time">{formatDuration(command.durationMs)}</span>
              </div>
              {command.output ? (
                <details className="checker-details">
                  <summary>Output</summary>
                  <pre className="checker-output">{command.output}</pre>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {checker.output ? (
        <div className="checker-review">
          <div className="block-label">Short sanity review</div>
          <Markdown text={checker.output} />
        </div>
      ) : null}
      {live && checker.state === 'working' && checker.commands.length > 0 && !checker.output ? (
        <p className="checker-waiting">Waiting for the local model to read the check output…</p>
      ) : null}
    </div>
  )
}

function FixRoundBlock({
  round,
  live,
  onOpenLog
}: {
  round: FixRound
  live: boolean
  onOpenLog: TurnViewProps['onOpenLog']
}) {
  const tone =
    round.state === 'done' ? 'done' : round.state === 'working' ? 'working' : round.state === 'failed' ? 'failed' : 'idle'
  const label =
    round.state === 'done'
      ? 'Done'
      : round.state === 'working'
        ? 'Working'
        : round.state === 'failed'
          ? 'Failed'
          : 'Skipped'
  return (
    <article className="fix-round">
      <div className="fix-head">
        <span className="fix-num">Round {round.round}</span>
        <span className="fix-route">
          {partyName(round.from)}
          <span className="message-arrow" aria-hidden="true">
            →
          </span>
          {partyName(round.to)}
          <span className="message-arrow" aria-hidden="true">
            →
          </span>
          {partyName(round.from)}
        </span>
        <span className={cx('status', `tone-${tone}`)}>
          <span className="status-dot" aria-hidden="true" />
          {label}
        </span>
        <span className="fix-links">
          {round.logId ? (
            <button
              type="button"
              className="link-btn"
              onClick={() => onOpenLog(round.logId!, 'Fix log', `Fix round ${round.round}`)}
            >
              <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
              Fix log
            </button>
          ) : null}
          {round.reviewLogId ? (
            <button
              type="button"
              className="link-btn"
              onClick={() => onOpenLog(round.reviewLogId!, 'Review log', `Verify fix round ${round.round}`)}
            >
              <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
              Check log
            </button>
          ) : null}
        </span>
      </div>
      <p className="fix-instructions">{round.instructions}</p>
      {live && round.state === 'working' && !round.reviewNote ? (
        <div className="working-line">
          <span className="typing-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="working-caption">
            {round.result ? `Waiting for ${partyName(round.from)} to verify the fix` : `${partyName(round.to)} is working on the fix`}
          </span>
        </div>
      ) : null}
      {round.error ? <div className="task-note-box is-failed">{round.error}</div> : null}
      {round.result ? (
        <details className="fix-detail">
          <summary>Fix result</summary>
          <Markdown text={round.result} />
        </details>
      ) : null}
      {round.reviewNote ? (
        <details className="fix-detail" open={round.reviewNote.length < 700}>
          <summary>Reviewer check</summary>
          <Markdown text={round.reviewNote} />
        </details>
      ) : null}
    </article>
  )
}

function SharedThread({
  turn,
  live,
  onOpenLog
}: {
  turn: Turn
  live: boolean
  onOpenLog: TurnViewProps['onOpenLog']
}) {
  const board = turn.board ?? []
  const messages = turn.messages ?? []
  const fixRounds = turn.fixRounds ?? []
  const checker = turn.checker
  if (board.length === 0 && messages.length === 0 && fixRounds.length === 0 && !checker) return null
  return (
    <section className="shared-thread" aria-label="Shared team thread">
      <header className="shared-head">
        <span className="shared-title">Team thread</span>
        <span className="shared-caption">Shared board, agent messages and fix rounds</span>
      </header>
      {board.length > 0 ? <BoardBlock board={board} /> : null}
      {messages.length > 0 ? <MessageBlock messages={messages} /> : null}
      {checker ? <CheckerBlock checker={checker} live={live} turn={turn} onOpenLog={onOpenLog} /> : null}
      {fixRounds.length > 0 ? (
        <div className="shared-block">
          <div className="block-label">
            Fix rounds <span className="block-cap">capped at 2</span>
          </div>
          <div className="fix-list">
            {fixRounds.map((round) => (
              <FixRoundBlock key={round.round} round={round} live={live} onOpenLog={onOpenLog} />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  )
}

export function TurnView({ turn, live, onOpenLog, onTurnUpdated }: TurnViewProps) {
  const assigned = turn.tasks.filter((task) => task.role)
  const unused = turn.tasks.filter((task) => !task.role && (task.state === 'skipped' || task.state === 'not_needed'))
  const router = turn.router
  const routerMeta = [
    router?.label ? `Routed by ${router.label}` : null,
    formatDuration(router?.durationMs) ? formatDuration(router?.durationMs) : null
  ]
    .filter(Boolean)
    .join(' · ')

  let placeholder: string | null = null
  if (turn.intentState === 'planning') placeholder = 'Thinking about what you want before any agent starts…'
  else if (turn.phase === 'checking') placeholder = 'Checking installed CLIs, sign-in and usage…'
  else if (turn.phase === 'routing')
    placeholder = `Asking ${router?.label ?? 'the router'} to read the request and choose agents…`

  return (
    <section className="turn" aria-label="Nucleus run">
      <div className="user-row">
        <div className="user-bubble">{turn.userMessage}</div>
        <div className="user-meta">
          <span>You</span>
          <span aria-hidden="true">·</span>
          <span>{formatClock(turn.createdAt)}</span>
        </div>
      </div>

      {onTurnUpdated ? (
        <IntentCard turn={turn} live={live} onTurnUpdated={onTurnUpdated} onOpenLog={onOpenLog} />
      ) : null}

      <div className="run">
        <header className="run-head">
          <div className="run-head-text">
            <div className="block-label">Run plan</div>
            {router?.summary ? (
              <p className="run-summary">{router.summary}</p>
            ) : router?.error ? (
              <p className="run-summary run-summary-error">The router did not return a plan.</p>
            ) : (
              <p className="run-summary run-summary-pending">{placeholder ?? 'Preparing the run…'}</p>
            )}
          </div>
          <div className="run-head-meta">
            {routerMeta ? <span>{routerMeta}</span> : null}
            {router?.logId ? (
              <button
                type="button"
                className="link-btn"
                onClick={() => onOpenLog(router.logId!, 'Router log', router.label)}
              >
                <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
                Router log
              </button>
            ) : null}
          </div>
        </header>

        {placeholder ? (
          <div className="run-pending">
            <span className="spinner" aria-hidden="true" />
            <span>{placeholder}</span>
          </div>
        ) : null}

        <SharedThread turn={turn} live={live} onOpenLog={onOpenLog} />

        {assigned.length > 0 ? (
          <div className="agent-cards">
            {assigned.map((task) => (
              <AgentCard key={task.agent} task={task} liveTurn={live} onOpenLog={onOpenLog} />
            ))}
          </div>
        ) : null}

        {unused.length > 0 ? (
          <div className="unused-block">
            <div className="block-label">Skipped or not used</div>
            <ul className="unused-list">
              {unused.map((task) => (
                <li key={task.agent}>
                  <span
                    className={cx('unused-dot', task.state === 'skipped' ? 'is-skipped' : 'is-idle')}
                    aria-hidden="true"
                  />
                  <span className="unused-name">{AGENT_META[task.agent].name}</span>
                  <span className="unused-sep">·</span>
                  <span className="unused-reason">
                    {task.state === 'skipped' ? 'Skipped' : 'Not used'}
                    {task.stateReason ? ` — ${task.stateReason}` : ''}
                  </span>
                  {task.logId ? (
                    <button
                      type="button"
                      className="link-btn inline"
                      onClick={() =>
                        onOpenLog(
                          task.logId!,
                          `${AGENT_META[task.agent].name} log`,
                          task.title ?? `${AGENT_META[task.agent].name} run`,
                          task.agent
                        )
                      }
                    >
                      Log
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {turn.error && turn.phase === 'finished' ? (
          <div className={cx('run-error', turn.status === 'error' ? 'is-error' : 'is-note')} role="status">
            {turn.error}
          </div>
        ) : null}
      </div>
    </section>
  )
}
