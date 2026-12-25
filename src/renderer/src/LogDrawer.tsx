import { useEffect, useState } from 'react'
import { Check, Copy, Terminal, X } from 'lucide-react'
import { AGENT_META, type AgentId, type LogResult } from '@shared/types'
import { bridge } from './api'
import { cleanError, cx, formatBytes } from './format'

interface LogDrawerProps {
  logId: string
  label: string
  title: string
  agent?: AgentId
  onClose: () => void
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      return ok
    } catch {
      return false
    }
  }
}

export function LogDrawer({ logId, label, title, agent, onClose }: LogDrawerProps) {
  const [result, setResult] = useState<LogResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle')

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    setResult(null)
    setCopied('idle')
    bridge
      .getLog(logId)
      .then((value) => {
        if (!alive) return
        setResult(value)
        setLoading(false)
      })
      .catch((reason: unknown) => {
        if (!alive) return
        setError(cleanError(reason))
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [logId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const handleCopy = async (): Promise<void> => {
    if (!result) return
    setCopied((await copyText(result.content)) ? 'done' : 'failed')
    window.setTimeout(() => setCopied('idle'), 2200)
  }

  return (
    <div className="drawer-layer">
      <button type="button" className="drawer-backdrop" aria-label="Close log" onClick={onClose} />
      <aside className="log-drawer" role="dialog" aria-modal="true" aria-label={`${label}: ${title}`}>
        <header className="log-head">
          <div className="log-head-main">
            <span className="monogram" aria-hidden="true">
              {agent ? AGENT_META[agent].monogram : <Terminal size={15} strokeWidth={1.8} />}
            </span>
            <div className="log-head-text">
              <div className="eyebrow">{label}</div>
              <h2>{title}</h2>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close log" title="Close">
            <X size={16} strokeWidth={1.8} />
          </button>
        </header>

        <div className="log-toolbar">
          <span className="log-path" title={result?.path ?? 'Raw log'}>
            {loading ? 'Loading log…' : (result?.path ?? 'Raw log')}
          </span>
          <div className="log-tools">
            {result ? <span className="log-size">{formatBytes(result.content.length)}</span> : null}
            <button
              type="button"
              className={cx('secondary-btn small', copied === 'done' && 'is-done')}
              onClick={() => void handleCopy()}
              disabled={!result}
            >
              {copied === 'done' ? (
                <Check size={13} strokeWidth={2} aria-hidden="true" />
              ) : (
                <Copy size={13} strokeWidth={1.8} aria-hidden="true" />
              )}
              {copied === 'done' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy log'}
            </button>
          </div>
        </div>

        <div className="log-body">
          {loading ? (
            <div className="log-state">
              <span className="spinner" aria-hidden="true" />
              Reading the saved log…
            </div>
          ) : error ? (
            <div className="log-state is-error">
              <strong>No log to show.</strong>
              <span>{error}</span>
            </div>
          ) : (
            <pre className="log-pre">{result?.content}</pre>
          )}
        </div>

        {result?.truncated ? (
          <footer className="log-foot">This log is near the size limit. The end of the saved file may be cut off.</footer>
        ) : null}
      </aside>
    </div>
  )
}
