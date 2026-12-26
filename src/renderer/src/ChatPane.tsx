import { useEffect, useRef } from 'react'
import { ArrowRight, FolderPlus, GitBranch, GitFork } from 'lucide-react'
import {
  type AccessMode,
  type AgentCheck,
  type AgentId,
  type AppSettings,
  type ChatDetail,
  type FreebuffPool,
  type GitInfo,
  type Project,
  type ProjectNote,
  type RouterKind,
  type Turn,
  type TurnOptions
} from '@shared/types'
import { NucleusMark } from './NucleusMark'
import { Composer } from './Composer'
import { TurnView } from './TurnView'
import { WorkTable } from './WorkTable'
import { cx } from './format'
import { noteBadge, type MainViewMode } from './workTabs'

const EXAMPLES = [
  'Map this codebase. Point out the three files most likely to cause bugs, and explain why.',
  'Find why the build fails, fix it, and have another agent review the change.',
  'Add focused tests for the newest module, run them, and report what is still uncovered.'
]

interface ChatPaneProps {
  project: Project | null
  /** null means no chat is selected yet; undefined means the selected chat is still loading. */
  chat: ChatDetail | null | undefined
  activeRun: { chatId: string; turnId: string } | null
  folderBusyRun: { chatId: string; turnId: string } | null
  gitInfo: GitInfo | null
  settings: AppSettings
  hasRouterKey: boolean
  checks: AgentCheck[] | null
  accessMode: AccessMode
  options: TurnOptions
  addingProject: boolean
  viewMode: MainViewMode
  notes: ProjectNote[]
  pool: FreebuffPool | null
  isDemo: boolean
  onViewModeChange: (mode: MainViewMode) => void
  onTaskCapChange: (hours: number) => void
  onRefreshPool: () => void
  onArchiveNotes: (noteIds?: string[]) => void
  onRestoreNote: (noteId: string) => void
  onTurnUpdated: (turn: Turn) => void
  onOptionsChange: (next: TurnOptions) => void
  onAccessModeChange: (mode: AccessMode) => void
  onToggleAgent: (agent: AgentId) => void
  onRouterKindChange: (kind: RouterKind) => void
  onOpenSettings: () => void
  onSend: (text: string, options: TurnOptions) => Promise<boolean>
  onStop: (turnId: string) => void
  onOpenLog: (logId: string, label: string, title: string, agent?: AgentId) => void
  onAddProject: () => void
  onOpenConnectRepo: () => void
  onRepointProject: (projectId: string) => void
  onOpenGit: () => void
}

export function EmptyWorkspace({
  onAddProject,
  onOpenConnectRepo,
  addingProject
}: {
  onAddProject: () => void
  onOpenConnectRepo: () => void
  addingProject: boolean
}) {
  return (
    <main className="main-pane">
      <div className="empty-workspace">
        <div className="empty-mark">
          <NucleusMark size={48} />
        </div>
        <h1>
          One request.
          <br />
          The right agents.
        </h1>
        <p className="empty-lead">
          Connect a project folder or clone a GitHub repo, then type what you want. Nucleus checks each agent,
          routes the work, and shows who did what.
        </p>
        <div className="empty-actions">
          <button type="button" className="primary-btn" onClick={onAddProject} disabled={addingProject}>
            <FolderPlus size={16} strokeWidth={1.8} aria-hidden="true" />
            {addingProject ? 'Opening folder picker…' : 'Connect folder'}
          </button>
          <button type="button" className="secondary-btn" onClick={onOpenConnectRepo}>
            <GitFork size={15} strokeWidth={1.8} aria-hidden="true" />
            Connect GitHub repo
          </button>
        </div>

        <ol className="flow-strip" aria-label="How a run works">
          <li className="flow-step">
            <span className="flow-num">1</span>
            <span className="flow-text">
              <span className="flow-title">Message</span>
              <span className="flow-copy">Describe the result you want.</span>
            </span>
          </li>
          <li className="flow-step">
            <span className="flow-num">2</span>
            <span className="flow-text">
              <span className="flow-title">Route</span>
              <span className="flow-copy">A router model splits the work by difficulty.</span>
            </span>
          </li>
          <li className="flow-step">
            <span className="flow-num">3</span>
            <span className="flow-text">
              <span className="flow-title">Coordinate</span>
              <span className="flow-copy">Agents share notes on one task board.</span>
            </span>
          </li>
          <li className="flow-step">
            <span className="flow-num">4</span>
            <span className="flow-text">
              <span className="flow-title">Check</span>
              <span className="flow-copy">Local checks and review, with fix rounds.</span>
            </span>
          </li>
        </ol>

        <p className="empty-foot">
          Codex, OpenCode, Antigravity and Freebuff use your existing sign-ins. Each agent runs as a local
          command-line process in the project folder.
        </p>
      </div>
    </main>
  )
}

export function ChatPane({
  project,
  chat,
  activeRun,
  folderBusyRun,
  gitInfo,
  settings,
  hasRouterKey,
  checks,
  accessMode,
  options,
  addingProject,
  viewMode,
  notes,
  pool,
  isDemo,
  onViewModeChange,
  onTaskCapChange,
  onRefreshPool,
  onArchiveNotes,
  onRestoreNote,
  onTurnUpdated,
  onOptionsChange,
  onAccessModeChange,
  onToggleAgent,
  onRouterKindChange,
  onOpenSettings,
  onSend,
  onStop,
  onOpenLog,
  onAddProject,
  onOpenConnectRepo,
  onRepointProject,
  onOpenGit
}: ChatPaneProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const turns = chat?.turns ?? []
  const lastTurn = turns[turns.length - 1]
  const activeHere = Boolean(activeRun && chat && activeRun.chatId === chat.id)
  const tableTurn = activeHere && activeRun
    ? (turns.find((turn) => turn.id === activeRun.turnId) ?? null)
    : (lastTurn ?? null)
  const activeNoteCount = notes.filter((note) => !note.archived).length
  const noteCount = noteBadge(activeNoteCount)
  const missing = Boolean(project?.missing)
  const busy = Boolean(activeHere || folderBusyRun || missing)
  const streamKey = `${chat?.id ?? 'none'}:${turns.length}:${lastTurn?.phase ?? ''}:${lastTurn?.status ?? ''}:${lastTurn?.tasks
    .map((task) => `${task.state}:${task.output.length}`)
    .join(',')}:${lastTurn?.board?.map((item) => `${item.id}:${item.status}:${item.note.length}`).join(',') ?? ''}:${
    lastTurn?.messages?.length ?? 0
  }:${lastTurn?.fixRounds?.map((round) => `${round.round}:${round.state}:${round.reviewNote?.length ?? 0}`).join(',') ?? ''}:${
    lastTurn?.checker?.state ?? ''
  }:${lastTurn?.router?.summary ?? ''}:${lastTurn?.error ?? ''}`

  useEffect(() => {
    if (!stickRef.current) return
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [streamKey])

  useEffect(() => {
    stickRef.current = true
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [chat?.id, viewMode])

  // A chat with no runs yet opens in Chat so the prompt box is always in reach.
  useEffect(() => {
    if (viewMode === 'table' && chat && chat.turns.length === 0) onViewModeChange('thread')
  }, [viewMode, chat, onViewModeChange])

  const handleSend = async (text: string, sendOptions: TurnOptions): Promise<boolean> => {
    stickRef.current = true
    const accepted = await onSend(text, sendOptions)
    if (accepted) {
      requestAnimationFrame(() => {
        const element = scrollRef.current
        if (element) element.scrollTop = element.scrollHeight
      })
    }
    return accepted
  }

  if (!project) {
    return (
      <EmptyWorkspace
        onAddProject={onAddProject}
        onOpenConnectRepo={onOpenConnectRepo}
        addingProject={addingProject}
      />
    )
  }

  const hasChat = Boolean(chat)
  const chatTitle = hasChat && turns.length > 0 ? chat!.title : 'New chat'
  const busyReason = activeHere
    ? null
    : folderBusyRun
      ? 'A run is active in this folder in another chat. Open it from the top bar, or wait for it to finish.'
      : null

  const gitLine = gitInfo?.isRepo
    ? `${gitInfo.detached ? 'detached HEAD' : (gitInfo.branch ?? 'no branch')} · ${
        gitInfo.changedFiles === 1 ? '1 file changed' : `${gitInfo.changedFiles} files changed`
      }`
    : null

  return (
    <main className="main-pane">
      <header className="chat-head">
        <div className="chat-head-main">
          <div className="chat-head-title-row">
            <span className="chat-head-project" title={project.name}>
              {project.name}
            </span>
            <span className="chat-head-sep" aria-hidden="true">
              /
            </span>
            <h1 className="chat-head-title" title={chatTitle}>
              {chatTitle}
            </h1>
          </div>
          <div className="chat-head-meta">
            <span className="chat-head-path" title={project.path}>
              {project.path}
            </span>
            {!missing ? (
              <button
                type="button"
                className={cx('git-chip', gitInfo?.isRepo && 'has-repo', gitInfo?.isRepo && gitInfo.protected && 'is-protected')}
                onClick={onOpenGit}
                title="Open branches, changed files, commit and push"
              >
                <GitBranch size={12} strokeWidth={1.8} aria-hidden="true" />
                {gitLine ? (
                  <>
                    <span className="git-chip-text">{gitLine}</span>
                    {gitInfo?.protected ? <span className="git-chip-warn">protected</span> : null}
                    <span className="git-chip-open">Git…</span>
                  </>
                ) : (
                  <span className="git-chip-text">Git</span>
                )}
              </button>
            ) : null}
          </div>
        </div>

        {!missing ? (
          <div className="segmented main-segments" role="group" aria-label="Main view">
            <button
              type="button"
              className={cx('seg-btn', viewMode === 'thread' && 'is-active')}
              onClick={() => onViewModeChange('thread')}
              aria-pressed={viewMode === 'thread'}
              title="Chat: run plan, shared team thread, agent reports and the prompt box"
            >
              Chat
            </button>
            <button
              type="button"
              className={cx('seg-btn', viewMode === 'table' && 'is-active')}
              onClick={() => onViewModeChange('table')}
              aria-pressed={viewMode === 'table'}
              title="Work: work table, pool meter and shared notes board"
            >
              Work
              {noteCount ? (
                <span className="seg-count" title={`${activeNoteCount} active notes`}>
                  {noteCount}
                </span>
              ) : null}
            </button>
          </div>
        ) : null}
      </header>

      {missing ? (
        <div className="chat-scroll">
          <div className="chat-col">
            <div className="folder-missing-panel" role="alert">
              <div className="folder-missing-mark" aria-hidden="true">
                <FolderPlus size={22} strokeWidth={1.7} />
              </div>
              <h2>This project folder is missing.</h2>
              <p>
                Nucleus cannot find <span className="mono">{project.path}</span>. If the folder moved, point this
                project and its chats at the new place. Nothing is deleted.
              </p>
              <button type="button" className="primary-btn" onClick={() => onRepointProject(project.id)}>
                <FolderPlus size={15} strokeWidth={1.8} aria-hidden="true" />
                Locate folder
              </button>
            </div>
          </div>
        </div>
      ) : viewMode === 'table' ? (
        <WorkTable
          projectName={project.name}
          turn={tableTurn}
          live={activeHere}
          settings={settings}
          notes={notes}
          pool={pool}
          isDemo={isDemo}
          onOpenLog={onOpenLog}
          onTaskCapChange={onTaskCapChange}
          onRefreshPool={onRefreshPool}
          onArchiveNotes={onArchiveNotes}
          onRestoreNote={onRestoreNote}
          onTurnUpdated={onTurnUpdated}
        />
      ) : (
        <>
          <div
            className={cx('chat-scroll', turns.length === 0 && 'is-empty')}
            ref={scrollRef}
            onScroll={(event) => {
              const element = event.currentTarget
              stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 140
            }}
          >
            <div className="chat-col">
              {turns.length > 0 && chat ? (
                <div className="thread">
                  {turns.map((turn) => (
                    <TurnView
                      key={turn.id}
                      turn={turn}
                      live={activeHere && activeRun?.turnId === turn.id}
                      onOpenLog={onOpenLog}
                      onTurnUpdated={onTurnUpdated}
                    />
                  ))}
                  {activeRun && activeRun.chatId === chat.id && activeRun.turnId !== lastTurn?.id ? (
                    <div className="thread-tail">
                      <span className="spinner" aria-hidden="true" />
                      Starting the run…
                    </div>
                  ) : null}
                </div>
              ) : chat === undefined ? (
                <div className="chat-loading">
                  <span className="spinner" aria-hidden="true" />
                  Opening chat…
                </div>
              ) : (
                <div className="empty-chat">
                  <div className="empty-chat-mark">
                    <NucleusMark size={36} />
                  </div>
                  <h1>Start with a task.</h1>
                  <p className="empty-lead">
                    Describe the result you want in {project.name}. Nucleus assigns the right agents and shows the
                    shared board, hand-offs and checks.
                  </p>
                  <div className="example-list">
                    {EXAMPLES.map((example) => (
                      <button
                        type="button"
                        key={example}
                        className="example-card"
                        onClick={() => void handleSend(example, options)}
                        disabled={busy}
                      >
                        <span>{example}</span>
                        <ArrowRight size={15} strokeWidth={1.7} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="composer-dock">
            <div className="composer-col">
              <Composer
                disabled={busy}
                activeHere={activeHere}
                busyReason={busyReason}
                router={settings.router}
                hasRouterKey={hasRouterKey}
                checks={checks}
                enabledAgents={settings.enabledAgents}
                accessMode={accessMode}
                options={options}
                onOptionsChange={onOptionsChange}
                onAccessModeChange={onAccessModeChange}
                onToggleAgent={onToggleAgent}
                onRouterKindChange={onRouterKindChange}
                onOpenSettings={onOpenSettings}
                onSend={handleSend}
                onStop={() => {
                  if (activeRun) onStop(activeRun.turnId)
                }}
              />
            </div>
          </div>
        </>
      )}

      {missing ? (
        <div className="composer-dock">
          <div className="composer-col">
            <div className="missing-dock-note">Run a new chat after you locate the folder. Existing chats are kept.</div>
          </div>
        </div>
      ) : null}
    </main>
  )
}
