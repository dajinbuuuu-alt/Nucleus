import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, Square } from 'lucide-react'
import {
  AGENT_IDS,
  AGENT_META,
  type AccessMode,
  type AgentCheck,
  type AgentId,
  type RouterKind,
  type RouterSettings
} from '@shared/types'
import { cx, hostOf, routerLabel } from './format'

interface ComposerProps {
  disabled: boolean
  activeHere: boolean
  busyReason: string | null
  router: RouterSettings
  hasRouterKey: boolean
  checks: AgentCheck[] | null
  enabledAgents: AgentId[]
  accessMode: AccessMode
  onAccessModeChange: (mode: AccessMode) => void
  onToggleAgent: (agent: AgentId) => void
  onRouterKindChange: (kind: RouterKind) => void
  onOpenSettings: () => void
  onSend: (text: string) => Promise<boolean>
  onStop: () => void
}

function availabilityText(check: AgentCheck | undefined): string {
  if (!check) return 'Checking'
  if (!check.installed) return 'Not installed'
  if (!check.available) {
    if (check.skipKind === 'out_of_usage') return 'Out of usage'
    if (check.skipKind === 'not_signed_in') return 'Not signed in'
    if (check.skipKind === 'check_failed') return 'Check failed'
    return 'Unavailable'
  }
  return 'Ready'
}

export function Composer({
  disabled,
  activeHere,
  busyReason,
  router,
  checks,
  enabledAgents,
  accessMode,
  onAccessModeChange,
  onToggleAgent,
  onRouterKindChange,
  onOpenSettings,
  onSend,
  onStop
}: ComposerProps) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [open, setOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const pickerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 176)}px`
  }, [text])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const canSend = text.trim().length > 0 && !disabled && !sending

  const submit = async (): Promise<void> => {
    if (!canSend) return
    setSending(true)
    const accepted = await onSend(text.trim())
    setSending(false)
    if (accepted) {
      setText('')
      textareaRef.current?.focus()
    }
  }

  const chooseRouter = (kind: RouterKind): void => {
    if ((kind === 'openai-compatible' || kind === 'ollama') && !router.model.trim()) {
      setOpen(false)
      onOpenSettings()
      return
    }
    if (kind !== router.kind) onRouterKindChange(kind)
    setOpen(false)
  }

  const enabledCount = enabledAgents.length
  const placeholder = disabled
    ? activeHere
      ? 'Agents are working on this request. Stop the run to send another message.'
      : (busyReason ?? 'A run is active. Wait for it to finish.')
    : 'Describe the change. Nucleus splits it across your agents.'

  return (
    <div className="composer-wrap">
      <div className={cx('composer', disabled && 'is-disabled')}>
        <textarea
          ref={textareaRef}
          className="composer-input"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
          placeholder={placeholder}
          disabled={disabled}
          rows={2}
          aria-label="Message Nucleus"
          spellCheck
        />

        <div className="composer-bar">
          <div className="composer-controls">
            <div className="picker-anchor" ref={pickerRef}>
              <button
                type="button"
                className={cx('picker-btn', open && 'is-open')}
                onClick={() => setOpen((value) => !value)}
                disabled={disabled}
                aria-haspopup="dialog"
                aria-expanded={open}
                title="Choose the router model and which agents may join"
              >
                <span className="picker-dot" aria-hidden="true" />
                <span className="picker-label">{routerLabel(router)}</span>
                <span className="picker-sep">·</span>
                <span className="picker-agents">
                  {enabledCount} agent{enabledCount === 1 ? '' : 's'}
                </span>
                <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>

              {open ? (
                <div className="picker-pop" role="dialog" aria-label="Router and agents">
                  <div className="picker-section-label">Router model</div>
                  <button
                    type="button"
                    className={cx('picker-option', router.kind === 'codex' && 'is-selected')}
                    onClick={() => chooseRouter('codex')}
                    role="radio"
                    aria-checked={router.kind === 'codex'}
                  >
                    <span className="picker-option-main">
                      <span className="picker-option-title">Codex CLI</span>
                      <span className="picker-option-sub">
                        {router.codexModel ? router.codexModel : 'Default model, using your Codex sign-in'}
                      </span>
                    </span>
                    {router.kind === 'codex' ? <Check size={15} strokeWidth={2} aria-hidden="true" /> : null}
                  </button>
                  <button
                    type="button"
                    className={cx('picker-option', router.kind === 'ollama' && 'is-selected')}
                    onClick={() => chooseRouter('ollama')}
                    role="radio"
                    aria-checked={router.kind === 'ollama'}
                  >
                    <span className="picker-option-main">
                      <span className="picker-option-title">Local Ollama</span>
                      <span className="picker-option-sub">
                        {router.model
                          ? `${router.model} at localhost:11434`
                          : 'Local models on this PC. Pick a model in Settings.'}
                      </span>
                    </span>
                    {router.kind === 'ollama' ? <Check size={15} strokeWidth={2} aria-hidden="true" /> : null}
                  </button>
                  <button
                    type="button"
                    className={cx('picker-option', router.kind === 'openai-compatible' && 'is-selected')}
                    onClick={() => chooseRouter('openai-compatible')}
                    role="radio"
                    aria-checked={router.kind === 'openai-compatible'}
                  >
                    <span className="picker-option-main">
                      <span className="picker-option-title">OpenAI-compatible endpoint</span>
                      <span className="picker-option-sub">
                        {router.model
                          ? `${router.model} at ${hostOf(router.baseUrl)}`
                          : 'LM Studio or another endpoint. Set it up in Settings.'}
                      </span>
                    </span>
                    {router.kind === 'openai-compatible' ? (
                      <Check size={15} strokeWidth={2} aria-hidden="true" />
                    ) : null}
                  </button>

                  <div className="picker-divider" />
                  <div className="picker-section-label">Agents for the next run</div>
                  <div className="picker-agent-list">
                    {AGENT_IDS.map((agent) => {
                      const meta = AGENT_META[agent]
                      const included = enabledAgents.includes(agent)
                      const check = checks?.find((item) => item.agent === agent)
                      const status = availabilityText(check)
                      return (
                        <button
                          type="button"
                          key={agent}
                          className={cx('picker-agent', included && 'is-included')}
                          onClick={() => onToggleAgent(agent)}
                          role="checkbox"
                          aria-checked={included}
                        >
                          <span className={cx('fake-check', included && 'is-checked')} aria-hidden="true">
                            {included ? <Check size={11} strokeWidth={2.4} /> : null}
                          </span>
                          <span className="monogram small" aria-hidden="true">
                            {meta.monogram}
                          </span>
                          <span className="picker-agent-text">
                            <span className="picker-agent-name">{meta.name}</span>
                            <span className={cx('picker-agent-state', check && !check.available && 'is-warn')}>
                              {status}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </div>

                  <button
                    type="button"
                    className="picker-settings-link"
                    onClick={() => {
                      setOpen(false)
                      onOpenSettings()
                    }}
                  >
                    Models, thinking levels and agent paths in Settings
                  </button>
                </div>
              ) : null}
            </div>

            <div className="mode-toggle" role="group" aria-label="Access for this run">
              <button
                type="button"
                className={cx(accessMode === 'read-only' && 'is-active')}
                onClick={() => onAccessModeChange('read-only')}
                disabled={disabled}
                aria-pressed={accessMode === 'read-only'}
                title="Agents inspect and report only. No files are changed."
              >
                Read only
              </button>
              <button
                type="button"
                className={cx(accessMode === 'edit' && 'is-active')}
                onClick={() => onAccessModeChange('edit')}
                disabled={disabled}
                aria-pressed={accessMode === 'edit'}
                title="Work tasks may change files in this project. Research and review stay read-only."
              >
                Edit files
              </button>
            </div>
          </div>

          <div className="composer-actions">
            <span className="composer-hint">Enter to send</span>
            {activeHere ? (
              <button type="button" className="send-btn is-stop" onClick={onStop} title="Stop this run" aria-label="Stop this run">
                <Square size={13} strokeWidth={0} fill="currentColor" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="send-btn"
                onClick={() => void submit()}
                disabled={!canSend}
                title="Send"
                aria-label="Send message"
              >
                <ArrowUp size={17} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
