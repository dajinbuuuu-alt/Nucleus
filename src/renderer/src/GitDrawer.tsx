import { useEffect, useState, type FormEvent } from 'react'
import { GitBranch, RefreshCw, X } from 'lucide-react'
import type { GitInfo, Project } from '@shared/types'
import { cleanError, cx } from './format'

interface GitDrawerProps {
  project: Project
  info: GitInfo | null
  loading: boolean
  onClose: () => void
  onRefresh: () => Promise<void>
  onCreateBranch: (name: string) => Promise<boolean>
  onCommitPush: (message: string) => Promise<{ ok: boolean; message?: string }>
}

export function GitDrawer({
  project,
  info,
  loading,
  onClose,
  onRefresh,
  onCreateBranch,
  onCommitPush
}: GitDrawerProps) {
  const [branchName, setBranchName] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<'branch' | 'commit' | 'refresh' | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const protectedBranch = Boolean(info?.isRepo && info.protected)
  const detached = Boolean(info?.isRepo && (info.detached || !info.branch))
  const blockedReason = !info?.isRepo
    ? 'Connect this folder as a Git repository first.'
    : protectedBranch
      ? `Nucleus will not commit and push to ${info.branch}. Create and switch to a branch first.`
      : detached
        ? 'HEAD is detached. Create and switch to a branch first.'
        : !info.hasRemote
          ? 'There is no origin remote to push to.'
          : null

  const submitBranch = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) return
    setError(null)
    setNotice(null)
    setBusy('branch')
    const ok = await onCreateBranch(branchName)
    setBusy(null)
    if (ok) {
      setNotice(`Created and switched to ${branchName.trim()}.`)
      setBranchName('')
    }
  }

  const submitCommit = async (): Promise<void> => {
    if (busy || blockedReason) return
    setError(null)
    setNotice(null)
    if (!message.trim() && (info?.changedFiles ?? 0) > 0) {
      setError('Enter a commit message first.')
      return
    }
    setBusy('commit')
    const result = await onCommitPush(message)
    setBusy(null)
    if (result.ok) {
      setNotice(result.message ?? 'Committed and pushed.')
      setMessage('')
    } else {
      setError(result.message ?? 'The Git operation failed.')
    }
  }

  const refresh = async (): Promise<void> => {
    if (busy) return
    setBusy('refresh')
    await onRefresh()
    setBusy(null)
  }

  return (
    <div className="drawer-layer" role="dialog" aria-modal="true" aria-label="Git branches and changes">
      <button type="button" className="drawer-backdrop" aria-label="Close Git panel" onClick={onClose} />
      <aside className="log-drawer git-drawer">
        <header className="log-head">
          <div className="log-head-main">
            <span className="monogram" aria-hidden="true">
              <GitBranch size={14} strokeWidth={1.8} />
            </span>
            <div className="log-head-text">
              <div className="eyebrow">Git</div>
              <h2>{project.name}</h2>
            </div>
          </div>
          <div className="drawer-head-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={() => void refresh()}
              disabled={busy !== null || loading}
              title="Refresh branch and changed files"
              aria-label="Refresh Git status"
            >
              <RefreshCw size={15} strokeWidth={1.8} className={busy === 'refresh' || loading ? 'spin' : undefined} />
            </button>
            <button type="button" className="icon-btn" onClick={onClose} title="Close" aria-label="Close Git panel">
              <X size={16} strokeWidth={1.8} />
            </button>
          </div>
        </header>

        <div className="git-body">
          <p className="git-remote-line">
            <span className="git-remote-label">Folder</span>
            <span className="mono">{project.path}</span>
          </p>
          {info?.remote || project.remote ? (
            <p className="git-remote-line">
              <span className="git-remote-label">Origin</span>
              <span className="mono">{info?.remote ?? project.remote}</span>
            </p>
          ) : null}

          {loading && !info ? (
            <div className="drawer-state">
              <span className="spinner" aria-hidden="true" /> Reading Git status…
            </div>
          ) : !info?.isRepo ? (
            <div className="git-section">
              <div className="task-note-box is-note">{info?.note ?? 'This folder is not a Git repository.'}</div>
              <p className="git-help">
                Use <strong>Connect GitHub repo</strong> in the sidebar to clone a repo, or link this folder to one in a terminal.
              </p>
            </div>
          ) : (
            <>
              <section className="git-section" aria-label="Current branch">
                <div className="git-branch-row">
                  <span className="git-branch-main">
                    <GitBranch size={15} strokeWidth={1.8} aria-hidden="true" />
                    <span className="git-branch-name">{info.detached ? 'Detached HEAD' : (info.branch ?? 'No branch')}</span>
                    {protectedBranch ? <span className="git-badge is-warn">Protected</span> : null}
                    {info.ahead ? <span className="git-badge">ahead {info.ahead}</span> : null}
                    {info.behind ? <span className="git-badge">behind {info.behind}</span> : null}
                  </span>
                  <span className="git-changed-count">
                    {info.changedFiles === 1 ? '1 file changed' : `${info.changedFiles} files changed`}
                  </span>
                </div>
                {info.note ? <p className="git-help">{info.note}</p> : null}
                {info.files.length > 0 ? (
                  <ul className="git-file-list">
                    {info.files.slice(0, 30).map((file) => (
                      <li key={`${file.status}-${file.path}`}>
                        <span className={cx('git-file-status', file.status === '??' && 'is-new')}>{file.status}</span>
                        <span className="git-file-path">{file.path}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="git-help">Working tree is clean.</p>
                )}
                {info.files.length > 30 ? <p className="git-help">Showing the first 30 changed files.</p> : null}
              </section>

              <section className="git-section" aria-labelledby="git-branch-heading">
                <h3 id="git-branch-heading">Create a branch</h3>
                <p className="git-help">
                  Work stays on a branch. Main and master are blocked for commits and pushes.
                </p>
                <form className="git-form" onSubmit={(event) => void submitBranch(event)}>
                  <label className="sr-only" htmlFor="git-new-branch">
                    New branch name
                  </label>
                  <input
                    id="git-new-branch"
                    className="text-input mono"
                    value={branchName}
                    onChange={(event) => setBranchName(event.target.value)}
                    placeholder="fix/log-drawer"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy !== null}
                  />
                  <button type="submit" className="secondary-btn" disabled={busy !== null || !branchName.trim()}>
                    {busy === 'branch' ? 'Creating…' : 'Create branch'}
                  </button>
                </form>
                <p className="git-help">
                  The new branch starts from the current commit and becomes the active branch right away.
                </p>
              </section>

              <section className="git-section" aria-labelledby="git-commit-heading">
                <h3 id="git-commit-heading">Commit and push</h3>
                {blockedReason ? (
                  <div className="task-note-box is-note" role="status">
                    {blockedReason}
                  </div>
                ) : null}
                <label className="sr-only" htmlFor="git-message">
                  Commit message
                </label>
                <textarea
                  id="git-message"
                  className="text-input git-message"
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder={info.changedFiles > 0 ? 'Describe what changed' : 'No local changes. Enter a message to push existing commits.'}
                  rows={3}
                  disabled={busy !== null || blockedReason !== null}
                />
                <div className="git-commit-row">
                  <span className="git-help">
                    Stages all changes in this folder, commits them, then runs <code>git push -u origin &lt;branch&gt;</code>.
                  </span>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => void submitCommit()}
                    disabled={busy !== null || blockedReason !== null || !info.hasRemote}
                  >
                    {busy === 'commit' ? 'Committing and pushing…' : 'Commit and push'}
                  </button>
                </div>
              </section>
            </>
          )}

          {notice ? (
            <p className="git-notice" role="status">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p className="git-error" role="alert">
              {cleanError(error)}
            </p>
          ) : null}

          <p className="git-credentials-note">
            Uses the <code>git</code> and <code>gh</code> login already on this PC. Nucleus stores no GitHub token.
          </p>
        </div>
      </aside>
    </div>
  )
}
