import { useState, type FormEvent } from 'react'
import { ChevronDown, Folder, FolderPlus, GitFork, GitBranch, Plus, Settings } from 'lucide-react'
import type { ChatMeta, GitInfo, Project } from '@shared/types'
import { cx, relativeTime } from './format'

function pathTokens(value: string): string[] {
  return value.match(/[^\\/]+[\\/]+|[^\\/]+/g) ?? [value]
}

interface SidebarProps {
  projects: Project[]
  chats: ChatMeta[]
  gitByProject: Record<string, GitInfo | undefined>
  selectedProjectId: string | null
  selectedChatId: string | null
  activeRunChatIds: string[]
  view: 'workspace' | 'settings'
  addingProject: boolean
  connectingRepo: boolean
  repoFormOpen: boolean
  onSelectProject: (projectId: string) => void
  onSelectChat: (chatId: string) => void
  onNewChat: (projectId: string) => void
  onAddProject: () => void
  onRepointProject: (projectId: string) => void
  onToggleRepoForm: (open: boolean) => void
  onConnectRepo: (repo: string) => Promise<boolean>
  onOpenSettings: () => void
}

export function Sidebar({
  projects,
  chats,
  gitByProject,
  selectedProjectId,
  selectedChatId,
  activeRunChatIds,
  view,
  addingProject,
  connectingRepo,
  repoFormOpen,
  onSelectProject,
  onSelectChat,
  onNewChat,
  onAddProject,
  onRepointProject,
  onToggleRepoForm,
  onConnectRepo,
  onOpenSettings
}: SidebarProps) {
  const [repoValue, setRepoValue] = useState('')
  const byRecent = [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  const submitRepo = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const value = repoValue.trim()
    if (!value || connectingRepo) return
    const ok = await onConnectRepo(value)
    if (ok) setRepoValue('')
  }

  return (
    <aside className="sidebar" aria-label="Projects and chats">
      <div className="sidebar-scroll">
        <div className="side-heading">
          <span>Projects</span>
          <span className="side-heading-actions">
            <button
              type="button"
              className="icon-btn small"
              onClick={() => onToggleRepoForm(!repoFormOpen)}
              title="Connect a GitHub repo"
              aria-label="Connect a GitHub repo"
              aria-expanded={repoFormOpen}
            >
              <GitFork size={14} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="icon-btn small"
              onClick={onAddProject}
              disabled={addingProject}
              title="Connect a folder"
              aria-label="Connect a folder"
            >
              <FolderPlus size={15} strokeWidth={1.8} />
            </button>
          </span>
        </div>

        {repoFormOpen ? (
          <form className="repo-form" onSubmit={(event) => void submitRepo(event)}>
            <label className="repo-form-label" htmlFor="repo-input">
              Connect a GitHub repo
            </label>
            <input
              id="repo-input"
              className="text-input mono repo-input"
              value={repoValue}
              onChange={(event) => setRepoValue(event.target.value)}
              placeholder="owner/repo or full link"
              autoComplete="off"
              spellCheck={false}
              disabled={connectingRepo}
              autoFocus
            />
            <p className="repo-form-help">
              Uses your <code>gh</code> and <code>git</code> login, then opens a folder picker for the clone.
            </p>
            <div className="repo-form-actions">
              <button
                type="button"
                className="secondary-btn small"
                onClick={() => onToggleRepoForm(false)}
                disabled={connectingRepo}
              >
                Cancel
              </button>
              <button type="submit" className="primary-btn small" disabled={connectingRepo || !repoValue.trim()}>
                {connectingRepo ? 'Cloning…' : 'Clone repo'}
              </button>
            </div>
          </form>
        ) : null}

        {projects.length === 0 ? (
          <div className="side-empty">
            <p>No projects yet.</p>
            <button type="button" className="text-btn" onClick={onAddProject} disabled={addingProject}>
              <FolderPlus size={14} strokeWidth={1.7} />
              Connect folder
            </button>
            <button type="button" className="text-btn" onClick={() => onToggleRepoForm(true)}>
              <GitFork size={14} strokeWidth={1.7} />
              Connect GitHub repo
            </button>
          </div>
        ) : (
          <nav className="project-list" aria-label="Projects">
            {projects.map((project) => {
              const selected = project.id === selectedProjectId
              const projectChats = byRecent.filter((chat) => chat.projectId === project.id)
              const git = gitByProject[project.id]
              return (
                <div className="project-group" key={project.id}>
                  <button
                    type="button"
                    className={cx(
                      'project-row',
                      selected && view === 'workspace' && 'is-active',
                      project.missing && 'is-missing'
                    )}
                    onClick={() => onSelectProject(project.id)}
                    title={project.path}
                    aria-expanded={selected}
                  >
                    <span className="project-icon" aria-hidden="true">
                      {project.remote ? <GitFork size={15} strokeWidth={1.7} /> : <Folder size={15} strokeWidth={1.7} />}
                    </span>
                    <span className="project-row-main">
                      <span className="project-name-line">
                        <span className="project-name">{project.name}</span>
                        {project.missing ? <span className="project-warn">Folder missing</span> : null}
                      </span>
                      <span className="project-path">
                        {pathTokens(project.path).map((part, index, all) => (
                          <span key={index}>
                            {part}
                            {index < all.length - 1 ? <wbr /> : null}
                          </span>
                        ))}
                      </span>
                      {project.missing ? (
                        <span className="project-path project-path-warn">Use Locate folder below to point it again.</span>
                      ) : git?.isRepo ? (
                        <span className="project-git-line">
                          <GitBranch size={11} strokeWidth={1.8} aria-hidden="true" />
                          {git.detached ? 'detached HEAD' : (git.branch ?? 'no branch')}
                          <span className="project-git-sep">·</span>
                          {git.changedFiles === 1 ? '1 file changed' : `${git.changedFiles} files changed`}
                          {git.protected ? <span className="project-git-protected">protected</span> : null}
                        </span>
                      ) : null}
                    </span>
                    {selected ? <ChevronDown size={13} strokeWidth={1.8} className="project-chevron" aria-hidden="true" /> : null}
                  </button>

                  {selected && project.missing ? (
                    <div className="project-repoint">
                      <button type="button" className="secondary-btn small" onClick={() => onRepointProject(project.id)}>
                        <FolderPlus size={13} strokeWidth={1.8} aria-hidden="true" />
                        Locate folder
                      </button>
                    </div>
                  ) : null}

                  {selected ? (
                    <div className="project-chats">
                      {projectChats.map((chat) => {
                        const active = chat.id === selectedChatId && view === 'workspace'
                        const running = activeRunChatIds.includes(chat.id)
                        return (
                          <button
                            type="button"
                            key={chat.id}
                            className={cx('chat-row', active && 'is-active', running && 'is-running')}
                            onClick={() => onSelectChat(chat.id)}
                            aria-current={active ? 'page' : undefined}
                            title={chat.title}
                          >
                            <span className="chat-row-main">
                              <span className="chat-row-title">{chat.title}</span>
                              <span className="chat-row-meta">
                                {running ? 'Working now' : relativeTime(chat.updatedAt)}
                              </span>
                            </span>
                            {running ? <span className="live-dot" aria-hidden="true" /> : null}
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        className="new-chat-row"
                        onClick={() => onNewChat(project.id)}
                        disabled={Boolean(project.missing)}
                        title={project.missing ? 'Locate the folder before starting a chat.' : undefined}
                      >
                        <Plus size={13} strokeWidth={1.8} aria-hidden="true" />
                        New chat
                      </button>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </nav>
        )}

        {projects.length > 0 ? (
          <div className="side-connect-row">
            <button type="button" className="text-btn" onClick={onAddProject} disabled={addingProject}>
              <FolderPlus size={14} strokeWidth={1.7} aria-hidden="true" />
              {addingProject ? 'Opening folder picker…' : 'Connect folder'}
            </button>
            <button type="button" className="text-btn" onClick={() => onToggleRepoForm(true)}>
              <GitFork size={14} strokeWidth={1.7} aria-hidden="true" />
              Connect GitHub repo
            </button>
          </div>
        ) : null}
      </div>

      <div className="sidebar-foot">
        <button
          type="button"
          className={cx('settings-link', view === 'settings' && 'is-active')}
          onClick={onOpenSettings}
          aria-current={view === 'settings' ? 'page' : undefined}
        >
          <Settings size={15} strokeWidth={1.7} aria-hidden="true" />
          Settings
        </button>
        <span className="side-version">Nucleus 1.0 · Local</span>
      </div>
    </aside>
  )
}
