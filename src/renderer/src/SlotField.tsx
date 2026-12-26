import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import {
  type AgentCheck,
  type AgentId,
  type ModelListInput,
  type ModelListResult,
  type ModelOption
} from '@shared/types'
import { bridge } from './api'
import { cleanError, cx } from './format'

const CODEX_FALLBACK_EFFORTS = ['low', 'medium', 'high', 'xhigh']
const ANTIGRAVITY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

export type EffortMode = 'codex' | 'antigravity' | 'none'

export interface EffortInfo {
  mode: EffortMode
  note?: string
}

export function checkState(check: AgentCheck | undefined): { label: string; bad: boolean } {
  if (!check) return { label: 'Checking', bad: false }
  if (!check.installed) return { label: 'Not installed', bad: true }
  if (!check.available) {
    if (check.skipKind === 'out_of_usage') return { label: 'Out of usage', bad: true }
    if (check.skipKind === 'not_signed_in') return { label: 'Not signed in', bad: true }
    return { label: 'Check failed', bad: true }
  }
  return { label: 'Ready', bad: false }
}

export function codexEffortsFrom(models: ModelOption[], modelId: string): string[] {
  if (models.length === 0) return CODEX_FALLBACK_EFFORTS
  const chosen =
    models.find((model) => model.id === modelId) ??
    (modelId ? undefined : (models.find((model) => model.defaultEffort) ?? models[0]))
  if (chosen?.efforts && chosen.efforts.length > 0) return chosen.efforts
  return CODEX_FALLBACK_EFFORTS
}

export function agentEffortInfo(agent: AgentId): EffortInfo {
  if (agent === 'codex') {
    return { mode: 'codex', note: 'Passed to Codex as -c model_reasoning_effort=<level>. Levels come from the model list.' }
  }
  if (agent === 'antigravity') {
    return { mode: 'antigravity', note: 'Passed to Antigravity as --effort <level>.' }
  }
  if (agent === 'opencode') {
    return {
      mode: 'none',
      note: 'OpenCode has no separate effort flag here. Add #variant to the model name, for example provider/model#high.'
    }
  }
  return { mode: 'none', note: 'Freebuff chooses its own model and thinking inside its terminal.' }
}

interface SlotFieldProps {
  id: string
  label: string
  kind: ModelListInput['kind']
  baseUrl?: string
  apiKey?: string
  model: string
  effort: string
  placeholder: string
  emptyText: string
  help?: string
  effortInfo: EffortInfo
  onModel: (value: string) => void
  onEffort: (value: string) => void
  disabled?: boolean
  disabledNote?: string
  noList?: boolean
  listNote?: string
  suggested?: string[]
}

export function SlotField({
  id,
  label,
  kind,
  baseUrl,
  apiKey,
  model,
  effort,
  placeholder,
  emptyText,
  help,
  effortInfo,
  onModel,
  onEffort,
  disabled = false,
  disabledNote,
  noList = false,
  listNote,
  suggested = []
}: SlotFieldProps) {
  const [result, setResult] = useState<ModelListResult | null>(null)
  const [loading, setLoading] = useState(false)

  const loadModels = async (): Promise<void> => {
    if (noList) {
      setResult({ models: [], source: '', note: listNote })
      return
    }
    setLoading(true)
    try {
      const next = await bridge.listModels({ kind, baseUrl, apiKey })
      setResult(next)
    } catch (error) {
      setResult({ models: [], source: '', note: cleanError(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (disabled) return
    void loadModels()
    // Load once for this slot. "Load models" runs again with the current URL and key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, disabled])

  const models = result?.models ?? []
  const hasList = models.length > 0
  const inList = hasList && models.some((item) => item.id === model)
  const trimmed = model.trim()

  let options: string[] = []
  if (effortInfo.mode === 'antigravity') options = ANTIGRAVITY_EFFORTS
  else if (effortInfo.mode === 'codex') options = codexEffortsFrom(models, trimmed)
  const canEffort = !disabled && effortInfo.mode !== 'none' && options.length > 0

  const datalistId = `models-${id}`
  const datalist = Array.from(new Set([...suggested, ...models.map((item) => item.id)]))

  return (
    <div className={cx('slot-field', disabled && 'is-disabled')}>
      <div className="slot-head">
        <label className="slot-label" htmlFor={`model-${id}`}>
          {label}
        </label>
        {disabled ? null : (
          <button
            type="button"
            className="ghost-btn"
            onClick={() => void loadModels()}
            disabled={loading}
            title="Ask this CLI or endpoint for its model list"
          >
            <RefreshCw size={12} strokeWidth={1.8} className={loading ? 'spin' : undefined} aria-hidden="true" />
            {loading ? 'Loading…' : 'Load models'}
          </button>
        )}
      </div>

      {disabled ? (
        <div className="task-note-box is-note">{disabledNote ?? 'This slot does not take a model.'}</div>
      ) : (
        <>
          <div className="model-controls">
            <input
              id={`model-${id}`}
              className="text-input mono"
              value={model}
              onChange={(event) => onModel(event.target.value)}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              list={datalist.length > 0 ? datalistId : undefined}
            />
            {hasList ? (
              <>
                <label className="sr-only" htmlFor={`pick-${id}`}>
                  Pick {label} from the reported list
                </label>
                <select
                  id={`pick-${id}`}
                  className="text-input model-pick"
                  value={inList ? model : ''}
                  onChange={(event) => {
                    if (event.target.value) onModel(event.target.value)
                  }}
                >
                  <option value="">Pick from {models.length} reported models…</option>
                  {models.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label && item.label !== item.id ? `${item.id} — ${item.label}` : item.id}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
          </div>

          {datalist.length > 0 ? (
            <datalist id={datalistId}>
              {datalist.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          ) : null}

          {suggested.length > 0 ? (
            <div className="suggest-row">
              <span className="suggest-label">Suggested</span>
              {suggested.map((name) => (
                <button
                  type="button"
                  key={name}
                  className={cx('suggest-chip', trimmed === name && 'is-active')}
                  onClick={() => onModel(name)}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : null}

          <div className="model-status-line">
            {trimmed ? (
              <span className="model-current">
                Using <code>{trimmed}</code>
                {hasList && !inList ? ' (typed — not in the reported list)' : inList ? '' : ' (typed)'}
              </span>
            ) : (
              <span className="model-current is-empty">{emptyText}</span>
            )}
          </div>

          {result?.note ? <p className="field-help slot-note">{result.note}</p> : null}
          {hasList && result?.source ? (
            <p className="field-help slot-note">
              List from {result.source}. You can still type a different name.
            </p>
          ) : null}
          {!hasList && !result?.note && result && !loading ? (
            <p className="field-help slot-note">
              No model list was reported. Type the model name; Nucleus shows exactly what you typed.
            </p>
          ) : null}
        </>
      )}

      <div className="effort-row">
        <label className="slot-label slot-label-small" htmlFor={`effort-${id}`}>
          Thinking level
        </label>
        <select
          id={`effort-${id}`}
          className="text-input effort-select"
          value={effort}
          onChange={(event) => onEffort(event.target.value)}
          disabled={!canEffort}
        >
          <option value="">Model default</option>
          {canEffort
            ? options.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))
            : null}
          {effort && !options.includes(effort) ? <option value={effort}>{effort} (saved)</option> : null}
        </select>
        <span className="field-note">
          {canEffort
            ? (effortInfo.note ?? 'Leave at model default to let the CLI decide.')
            : (effortInfo.note ?? 'This slot does not take a thinking level. Leave it at the model default.')}
        </span>
      </div>

      {help ? <p className="field-help slot-help">{help}</p> : null}
    </div>
  )
}
