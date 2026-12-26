import type { Dispatch, SetStateAction } from 'react'
import { Folder, FolderPlus, GitFork, RefreshCw } from 'lucide-react'
import { AGENT_IDS, AGENT_META, type AgentCheck, type AgentId, type GitToolsStatus, type Project } from '@shared/types'
import { cx } from './format'
import { checkState } from './SlotField'

interface SettingsConnectionsProps {
  projects: Project[]
  gitTools: GitToolsStatus | null
  addingProject: boolean
  paths: Partial<Record<AgentId, string>>
  setPaths: Dispatch<SetStateAction<Partial<Record<AgentId, string>>>>
  checks: AgentCheck[] | null
  checking: boolean
  autoGitInit: boolean
  setAutoGitInit: Dispatch<SetStateAction<boolean>>
  onAddProject: () => void
  onRepointProject: (projectId: string) => void
  onRefresh: () => void
}

export function SettingsConnections({
  projects,
  gitTools,
  addingProject,
  paths,
  setPaths,
  checks,
  checking,
  autoGitInit,
  setAutoGitInit,
  onAddProject,
  onRepointProject,
  onRefresh
}: SettingsConnectionsProps) {
  return (
    <>
          <section className="settings-section" id="settings-folders">
            <div className="settings-section-head settings-section-head-row">
              <div>
                <h2>Connected folders</h2>
                <p>
                  Each project is a real folder on this PC. Chats belong to their project and every agent runs
                  with that folder as its working directory. Folders are kept across restarts.
                </p>
              </div>
              <button type="button" className="secondary-btn small" onClick={onAddProject} disabled={addingProject}>
                <FolderPlus size={14} strokeWidth={1.8} aria-hidden="true" />
                {addingProject ? 'Opening folder picker…' : 'Connect folder'}
              </button>
            </div>
            {projects.length === 0 ? (
              <div className="task-note-box is-note">No folders connected yet. Use Connect folder to add one.</div>
            ) : (
              <ul className="settings-paths">
                {projects.map((project) => (
                  <li key={project.id} className={cx('settings-path-item', project.missing && 'is-missing')}>
                    <span className="settings-path-icon" aria-hidden="true">
                      {project.remote ? <GitFork size={15} strokeWidth={1.7} /> : <Folder size={15} strokeWidth={1.7} />}
                    </span>
                    <span className="settings-path-main">
                      <span className="settings-path-name-line">
                        <span className="settings-path-name">{project.name}</span>
                        {project.remote ? <span className="settings-path-remote">{project.remote}</span> : null}
                        {project.missing ? (
                          <span className="status tone-failed">
                            <span className="status-dot" aria-hidden="true" />
                            Folder missing
                          </span>
                        ) : null}
                      </span>
                      <span className="settings-path-value mono">{project.path}</span>
                    </span>
                    {project.missing ? (
                      <button
                        type="button"
                        className="secondary-btn small"
                        onClick={() => onRepointProject(project.id)}
                      >
                        Locate folder
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="settings-section" id="settings-git">
            <div className="settings-section-head">
              <h2>Git and GitHub</h2>
              <p>
                Connect a GitHub repo from the sidebar by pasting <code>owner/repo</code> or a full link. Nucleus
                clones it with the <code>git</code> and <code>gh</code> already on this PC, into a folder you
                pick. Branches, commits and pushes also run through those tools.
              </p>
            </div>
            <label className="check-line check-line-strong">
              <input
                type="checkbox"
                checked={autoGitInit}
                onChange={(event) => setAutoGitInit(event.target.checked)}
              />
              Set up git automatically in new folders
            </label>
            <p className="field-help">
              When you connect a folder that is not a git repo, Nucleus makes it one: it runs <code>git init</code>{' '}
              in that folder, adds a safe <code>.gitignore</code> for junk and local secrets, and saves a first commit. Then
              editing agents can work in parallel. It never pushes and never changes remotes. An existing repo is left
              alone. If Git is missing or a step fails, Nucleus says why in plain words and agents edit the folder one at
              a time. Turn this off to leave new folders unchanged.
            </p>
            {gitTools ? (
              <div className="git-status-list">
                <div className="git-status-row">
                  <span className="git-status-name">git</span>
                  <span className={cx('status', gitTools.git.found ? 'tone-ready' : 'tone-skipped')}>
                    <span className="status-dot" aria-hidden="true" />
                    {gitTools.git.found ? 'Found' : 'Not found'}
                  </span>
                  <span className="git-status-detail mono">{gitTools.git.version ?? gitTools.git.note ?? ''}</span>
                </div>
                <div className="git-status-row">
                  <span className="git-status-name">gh</span>
                  <span className={cx('status', gitTools.gh.found ? 'tone-ready' : 'tone-skipped')}>
                    <span className="status-dot" aria-hidden="true" />
                    {gitTools.gh.found ? (gitTools.gh.signedIn === true ? 'Signed in' : gitTools.gh.signedIn === false ? 'Not signed in' : 'Found') : 'Not found'}
                  </span>
                  <span className="git-status-detail mono">{gitTools.gh.version ?? gitTools.gh.note ?? ''}</span>
                </div>
              </div>
            ) : (
              <p className="field-help">Checking git and gh…</p>
            )}
            <div className="credentials-note">
              <div className="block-label">Where the credentials come from</div>
              <p>
                Nucleus never asks for a GitHub token and never stores one in this repo, its settings, a chat or
                a log. It calls <code>git</code> and <code>gh</code> directly, so they use the login that is
                already on this PC:
              </p>
              <ul>
                <li>
                  <code>gh repo clone</code> and GitHub API calls read the login saved by <code>gh auth login</code>{' '}
                  (on Windows, in GitHub CLI&apos;s own config and Windows Credential Manager).
                </li>
                <li>
                  <code>git push</code> uses the credential helper configured for git on this PC, usually Git
                  Credential Manager for Windows.
                </li>
                <li>
                  If a clone or push asks for a login, run <code>gh auth login</code> once in a terminal, then
                  retry in Nucleus.
                </li>
              </ul>
              <p>
                Nucleus refuses to commit and push to <code>main</code> or <code>master</code>. Create a branch
                first in the Git panel.
              </p>
            </div>
          </section>

          <section className="settings-section" id="settings-paths">
            <div className="settings-section-head settings-section-head-row">
              <div>
                <h2>Agent paths</h2>
                <p>
                  Leave a field empty to detect the CLI from PATH and the usual install folders. Set a full path
                  only when Nucleus cannot find it. On Windows, point to the <code>.cmd</code> or <code>.exe</code>{' '}
                  file.
                </p>
              </div>
              <button type="button" className="secondary-btn small" onClick={onRefresh} disabled={checking}>
                <RefreshCw size={14} strokeWidth={1.8} className={checking ? 'spin' : undefined} aria-hidden="true" />
                {checking ? 'Checking…' : 'Check again'}
              </button>
            </div>

            <div className="path-list">
              {AGENT_IDS.map((agent) => {
                const meta = AGENT_META[agent]
                const check = checks?.find((item) => item.agent === agent)
                const state = checkState(check)
                return (
                  <div className="path-row" key={agent}>
                    <div className="path-head">
                      <span className="avatar small" aria-hidden="true">
                        {meta.monogram}
                      </span>
                      <div className="path-name-block">
                        <span className="path-name">{meta.name}</span>
                        <span className="path-command">{meta.command}</span>
                      </div>
                      <span
                        className={cx(
                          'status',
                          state.bad ? 'tone-skipped' : check ? 'tone-ready' : 'tone-idle'
                        )}
                      >
                        <span className="status-dot" aria-hidden="true" />
                        {state.label}
                      </span>
                    </div>
                    <label className="sr-only" htmlFor={`path-${agent}`}>
                      {meta.name} CLI path
                    </label>
                    <input
                      id={`path-${agent}`}
                      className="text-input mono"
                      value={paths[agent] ?? ''}
                      onChange={(event) => {
                        const value = event.target.value
                        setPaths((previous) => {
                          const next = { ...previous }
                          if (value.trim()) next[agent] = value
                          else delete next[agent]
                          return next
                        })
                      }}
                      placeholder={
                        check?.executable
                          ? `Auto-detected: ${check.executable}`
                          : check
                            ? 'Not found automatically. Paste the full path, or install the CLI.'
                            : 'Leave empty to detect automatically'
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />
                    {check && !check.available && check.skipReason ? (
                      <p className="path-reason">{check.skipReason}</p>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </section>
    </>
  )
}
