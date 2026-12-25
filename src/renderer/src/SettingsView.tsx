import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, Folder, FolderPlus, GitFork, RefreshCw } from 'lucide-react'
import {
  AGENT_IDS,
  AGENT_META,
  OLLAMA_BASE_URL,
  OLLAMA_SUGGESTED_MODELS,
  type AgentCheck,
  type AgentId,
  type AppSettings,
  type GitToolsStatus,
  type ModelListInput,
  type ModelListResult,
  type ModelOption,
  type Project,
  type RouterKind,
  type SettingsInput
} from '@shared/types'
import { bridge } from './api'
import { cleanError, cx } from './format'

interface SettingsViewProps {
  settings: AppSettings
  hasRouterKey: boolean
  checks: AgentCheck[] | null
  checking: boolean
  userDataPath: string
  saving: boolean
  error: string | null
  projects: Project[]
  gitTools: GitToolsStatus | null
  addingProject: boolean
  onBack: () => void
  onSave: (input: SettingsInput) => Promise<boolean>
  onRefresh: () => void
  onAddProject: () => void
  onRepointProject: (projectId: string) => void
}

const CODEX_FALLBACK_EFFORTS = ['low', 'medium', 'high', 'xhigh']
const ANTIGRAVITY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

type EffortMode = 'codex' | 'antigravity' | 'none'

interface EffortInfo {
  mode: EffortMode
  note?: string
}

function checkState(check: AgentCheck | undefined): { label: string; bad: boolean } {
  if (!check) return { label: 'Checking', bad: false }
  if (!check.installed) return { label: 'Not installed', bad: true }
  if (!check.available) {
    if (check.skipKind === 'out_of_usage') return { label: 'Out of usage', bad: true }
    if (check.skipKind === 'not_signed_in') return { label: 'Not signed in', bad: true }
    return { label: 'Check failed', bad: true }
  }
  return { label: 'Ready', bad: false }
}

function codexEffortsFrom(models: ModelOption[], modelId: string): string[] {
  if (models.length === 0) return CODEX_FALLBACK_EFFORTS
  const chosen =
    models.find((model) => model.id === modelId) ??
    (modelId ? undefined : (models.find((model) => model.defaultEffort) ?? models[0]))
  if (chosen?.efforts && chosen.efforts.length > 0) return chosen.efforts
  return CODEX_FALLBACK_EFFORTS
}

function agentEffortInfo(agent: AgentId): EffortInfo {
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

function SlotField({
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
            className="mini-btn"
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

export function SettingsView({
  settings,
  hasRouterKey,
  checks,
  checking,
  userDataPath,
  saving,
  error,
  projects,
  gitTools,
  addingProject,
  onBack,
  onSave,
  onRefresh,
  onAddProject,
  onRepointProject
}: SettingsViewProps) {
  const [kind, setKind] = useState<RouterKind>(settings.router.kind)
  const [codexModel, setCodexModel] = useState(settings.router.codexModel)
  const [baseUrl, setBaseUrl] = useState(settings.router.baseUrl || OLLAMA_BASE_URL)
  const [model, setModel] = useState(settings.router.model)
  const [effort, setEffort] = useState(settings.router.effort)
  const [apiKey, setApiKey] = useState('')
  const [clearKey, setClearKey] = useState(false)
  const [paths, setPaths] = useState<Partial<Record<AgentId, string>>>({ ...settings.agentPaths })
  const [models, setModels] = useState<Partial<Record<AgentId, string>>>({ ...settings.models })
  const [efforts, setEfforts] = useState<Partial<Record<AgentId, string>>>({ ...settings.efforts })
  const [reviewerAgent, setReviewerAgent] = useState<AgentId>(settings.reviewer.agent)
  const [reviewerModel, setReviewerModel] = useState(settings.reviewer.model)
  const [reviewerEffort, setReviewerEffort] = useState(settings.reviewer.effort)
  const [checkerEnabled, setCheckerEnabled] = useState(settings.checker.enabled)
  const [checkerUrl, setCheckerUrl] = useState(settings.checker.baseUrl || OLLAMA_BASE_URL)
  const [checkerModel, setCheckerModel] = useState(settings.checker.model)
  const [taskHourCap, setTaskHourCap] = useState(String(settings.taskHourCap ?? 0))

  const setAgentModel = (agent: AgentId, value: string): void => {
    setModels((previous) => ({ ...previous, [agent]: value }))
  }
  const setAgentEffort = (agent: AgentId, value: string): void => {
    setEfforts((previous) => ({ ...previous, [agent]: value }))
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    await onSave({
      router: {
        kind,
        codexModel: codexModel.trim(),
        baseUrl: baseUrl.trim() || OLLAMA_BASE_URL,
        model: kind === 'codex' ? '' : model.trim(),
        effort: effort.trim()
      },
      agentPaths: paths,
      models,
      efforts,
      reviewer: {
        agent: reviewerAgent,
        model: reviewerModel.trim(),
        effort: reviewerEffort.trim()
      },
      checker: {
        enabled: checkerEnabled,
        baseUrl: checkerUrl.trim() || OLLAMA_BASE_URL,
        model: checkerModel.trim()
      },
      taskHourCap:
        taskHourCap.trim() !== '' && Number.isFinite(Number(taskHourCap)) && Number(taskHourCap) >= 0
          ? Math.min(168, Number(taskHourCap))
          : settings.taskHourCap,
      apiKey: apiKey.trim() || undefined,
      clearApiKey: clearKey
    })
  }

  const changeRouterKind = (next: RouterKind): void => {
    setKind(next)
    setEffort('')
    if (next === 'ollama' && !baseUrl.trim()) setBaseUrl(OLLAMA_BASE_URL)
  }

  const routerEffortInfo: EffortInfo =
    kind === 'codex'
      ? { mode: 'codex', note: 'Passed to the Codex router as -c model_reasoning_effort=<level>.' }
      : kind === 'ollama'
        ? { mode: 'none', note: 'A local Ollama model sets its own thinking. No effort level is sent.' }
        : { mode: 'none', note: 'An OpenAI-compatible endpoint sets its own thinking. No effort level is sent.' }

  const reviewerEffortInfo = agentEffortInfo(reviewerAgent)
  const localEffortInfo: EffortInfo = {
    mode: 'none',
    note: 'A local model sets its own thinking. No effort level is sent.'
  }
  const freebuffNote = 'Freebuff chooses its own model and thinking inside its terminal. No model flag is available in this build.'
  const reviewerMeta = AGENT_META[reviewerAgent]

  return (
    <main className="settings-pane">
      <div className="settings-inner">
        <header className="settings-head">
          <button type="button" className="back-btn" onClick={onBack}>
            <ArrowLeft size={15} strokeWidth={1.8} aria-hidden="true" />
            Back to workspace
          </button>
          <h1>Settings</h1>
          <p>
            Pick the router, the model and thinking level for each agent, the reviewer and the local checker.
            Check the folders and Git tools connected to Nucleus.
          </p>
        </header>

        <form onSubmit={(event) => void submit(event)}>
          <section className="settings-section">
            <div className="settings-section-head">
              <h2>Router model</h2>
              <p>
                Reads each message and assigns work by difficulty. Hard thinking goes to Freebuff and Codex;
                light, quick work goes to OpenCode and the other fast agents. Each run makes one small router
                call. Codex uses your existing Codex sign-in, so it needs no API key.
              </p>
            </div>

            <div className="choice-grid three" role="radiogroup" aria-label="Router type">
              <label className={cx('choice-card', kind === 'codex' && 'is-selected')}>
                <input
                  type="radio"
                  name="router-kind"
                  value="codex"
                  checked={kind === 'codex'}
                  onChange={() => changeRouterKind('codex')}
                />
                <span className="choice-title">Codex CLI</span>
                <span className="choice-sub">Uses your installed Codex CLI and its existing sign-in.</span>
              </label>
              <label className={cx('choice-card', kind === 'ollama' && 'is-selected')}>
                <input
                  type="radio"
                  name="router-kind"
                  value="ollama"
                  checked={kind === 'ollama'}
                  onChange={() => changeRouterKind('ollama')}
                />
                <span className="choice-title">Local Ollama</span>
                <span className="choice-sub">Ollama at localhost:11434, using its OpenAI-compatible chat API.</span>
              </label>
              <label className={cx('choice-card', kind === 'openai-compatible' && 'is-selected')}>
                <input
                  type="radio"
                  name="router-kind"
                  value="openai-compatible"
                  checked={kind === 'openai-compatible'}
                  onChange={() => changeRouterKind('openai-compatible')}
                />
                <span className="choice-title">OpenAI-compatible endpoint</span>
                <span className="choice-sub">LM Studio or another local or hosted endpoint.</span>
              </label>
            </div>

            {kind === 'codex' ? (
              <SlotField
                id="router"
                label="Router model"
                kind="codex"
                model={codexModel}
                effort={effort}
                placeholder="Use the default model for your Codex account"
                emptyText="No model chosen. Uses the default model for your Codex account."
                effortInfo={routerEffortInfo}
                onModel={setCodexModel}
                onEffort={setEffort}
                help="Codex reports its own models and reasoning levels. Leave the model empty to use your Codex default."
              />
            ) : (
              <div className="field-grid">
                <div className="field">
                  <label htmlFor="router-base-url">Base URL</label>
                  <input
                    id="router-base-url"
                    className="text-input mono"
                    value={baseUrl}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder="http://localhost:11434"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className="field-help">
                    Nucleus adds <code>/v1/chat/completions</code> for chat and reads Ollama models from{' '}
                    <code>/api/tags</code>.
                  </p>
                </div>
                <div className="field">
                  <SlotField
                    id={`router-${kind}`}
                    label="Router model"
                    kind={kind}
                    baseUrl={baseUrl}
                    apiKey={kind === 'openai-compatible' ? apiKey || undefined : undefined}
                    model={model}
                    effort={effort}
                    placeholder={kind === 'ollama' ? 'qwen3-coder-30b-a3b-colibri' : 'For example: qwen3-coder or llama3.3'}
                    emptyText="No model chosen yet. A model is required for this router."
                    effortInfo={routerEffortInfo}
                    onModel={setModel}
                    onEffort={setEffort}
                    suggested={kind === 'ollama' ? OLLAMA_SUGGESTED_MODELS : []}
                    help="Nucleus shows the typed name exactly as it will send it. Load models to see real names from the endpoint."
                  />
                </div>
                {kind === 'openai-compatible' ? (
                  <div className="field field-wide">
                    <label htmlFor="router-key">API key</label>
                    <input
                      id="router-key"
                      className="text-input"
                      type="password"
                      value={clearKey ? '' : apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      disabled={clearKey}
                      placeholder={
                        hasRouterKey && !clearKey
                          ? 'Key saved in Windows credential storage. Leave empty to keep it.'
                          : 'Optional for local endpoints. Stored with Windows credential protection.'
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <p className="field-help">
                      The key is encrypted by Windows and stored in the app data folder. It is never written to
                      this project, a chat, or a log.
                    </p>
                    {hasRouterKey ? (
                      <label className="check-line">
                        <input
                          type="checkbox"
                          checked={clearKey}
                          onChange={(event) => {
                            setClearKey(event.target.checked)
                            if (event.target.checked) setApiKey('')
                          }}
                        />
                        Remove the saved API key when saving
                      </label>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )}
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <h2>Worker models and thinking levels</h2>
              <p>
                Each agent uses its own model and thinking level. Pick from the list the CLI reports, or type a
                name. Leave a field at its default to let the CLI choose. Thinking levels appear only where the
                tool supports them.
              </p>
            </div>

            <div className="slot-list">
              {AGENT_IDS.map((agent) => {
                const info = agentEffortInfo(agent)
                return (
                  <SlotField
                    key={agent}
                    id={`agent-${agent}`}
                    label={`${AGENT_META[agent].name} model`}
                    kind={agent}
                    model={models[agent] ?? ''}
                    effort={efforts[agent] ?? ''}
                    placeholder={
                      agent === 'codex'
                        ? 'Use your Codex default model'
                        : agent === 'opencode'
                          ? 'For example: anthropic/claude-sonnet-4-5'
                          : agent === 'antigravity'
                            ? 'Use the Antigravity default model'
                            : 'Freebuff picks its own model'
                    }
                    emptyText={`No model set. Uses ${AGENT_META[agent].name}'s default.`}
                    effortInfo={info}
                    onModel={(value) => setAgentModel(agent, value)}
                    onEffort={(value) => setAgentEffort(agent, value)}
                    disabled={agent === 'freebuff'}
                    disabledNote={freebuffNote}
                    noList={agent === 'freebuff'}
                  />
                )
              })}
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <h2>Reviewer</h2>
              <p>
                The router puts your preferred reviewer on the review task when that agent can run and has no
                other role in the run. Otherwise the router chooses another available agent. After an edit run,
                the reviewer reads the result and the changed files, and can send one fix task back to the
                worker. The loop stops after 2 fix rounds.
              </p>
            </div>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="reviewer-agent">Preferred reviewer</label>
                <select
                  id="reviewer-agent"
                  className="text-input"
                  value={reviewerAgent}
                  onChange={(event) => {
                    setReviewerAgent(event.target.value as AgentId)
                    setReviewerModel('')
                    setReviewerEffort('')
                  }}
                >
                  {AGENT_IDS.map((agent) => (
                    <option key={agent} value={agent}>
                      {AGENT_META[agent].name}
                    </option>
                  ))}
                </select>
                <p className="field-help">
                  Currently {reviewerMeta.name}. Its own checks and usage are checked at run time.
                </p>
              </div>
              <div className="field">
                <SlotField
                  key={reviewerAgent}
                  id="reviewer"
                  label="Reviewer model"
                  kind={reviewerAgent}
                  model={reviewerModel}
                  effort={reviewerEffort}
                  placeholder={
                    reviewerAgent === 'freebuff' ? 'Freebuff picks its own model' : 'Uses the reviewer agent default'
                  }
                  emptyText={`No reviewer model set. Uses ${reviewerMeta.name}'s worker model or its default.`}
                  effortInfo={reviewerEffortInfo}
                  onModel={setReviewerModel}
                  onEffort={setReviewerEffort}
                  disabled={reviewerAgent === 'freebuff'}
                  disabledNote={freebuffNote}
                  noList={reviewerAgent === 'freebuff'}
                  help="Leave empty to reuse the reviewer's worker model. Effort empty uses the model default."
                />
              </div>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <h2>Local checker (small model)</h2>
              <p>
                A local model takes the small mechanical checks instead of a full code review. After an edit run
                that completed work, Nucleus runs the project scripts that exist in <code>package.json</code> in
                this order: <code>typecheck</code>, <code>lint</code>, <code>test</code>, <code>build</code>. Then
                the checker model reads the output and writes a short sanity review. A failed check never fails
                the run. The checker runs on this PC only; nothing is sent to a hosted service.
              </p>
            </div>
            <label className="check-line check-line-strong">
              <input
                type="checkbox"
                checked={checkerEnabled}
                onChange={(event) => setCheckerEnabled(event.target.checked)}
              />
              Run the local checker after edit runs
            </label>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="checker-url">Ollama base URL</label>
                <input
                  id="checker-url"
                  className="text-input mono"
                  value={checkerUrl}
                  onChange={(event) => setCheckerUrl(event.target.value)}
                  placeholder="http://localhost:11434"
                  autoComplete="off"
                  spellCheck={false}
                />
                <p className="field-help">
                  The checker asks Ollama at <code>/api/tags</code> for models and calls{' '}
                  <code>/v1/chat/completions</code>. Press Load models after you change this URL.
                </p>
              </div>
              <div className="field">
                <SlotField
                  id="checker"
                  label="Checker model"
                  kind="checker"
                  baseUrl={checkerUrl}
                  model={checkerModel}
                  effort=""
                  placeholder="dolphin3:8b"
                  emptyText="No checker model set. Scripts still run; the short model review is skipped."
                  effortInfo={localEffortInfo}
                  onModel={setCheckerModel}
                  onEffort={() => undefined}
                  suggested={OLLAMA_SUGGESTED_MODELS}
                  help="Good choices for a small local model: an 8B instruct model such as dolphin3:8b or qwen3-abliterated:8b."
                />
              </div>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-section-head">
              <h2>Pool and task budget</h2>
              <p>
                The work table pool meter shows each task cost, the pool it uses and a live Freebuff daily meter.
                Set a soft cap to get a warning before a task becomes expensive.
              </p>
            </div>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="settings-task-hour-cap">Soft cap per task (hours)</label>
                <input
                  id="settings-task-hour-cap"
                  className="text-input"
                  type="number"
                  min={0}
                  max={168}
                  step={0.05}
                  value={taskHourCap}
                  onChange={(event) => setTaskHourCap(event.target.value)}
                  autoComplete="off"
                />
                <p className="field-help">
                  Nucleus warns when measured task time reaches 80% of this soft cap and when the task crosses it.
                  The run does not stop. Set 0 to turn the warning off. You can also change this in the pool meter
                  on the work table.
                </p>
              </div>
              <div className="credentials-note">
                <div className="thread-label">Pools in the meter</div>
                <p>
                  <strong>Freebuff:</strong> daily free pool, up to 30 hours a day in the US. Each model spends hours
                  at its own rate; the rate is shown when it is known. Freebuff does not report pool usage, so the
                  meter shows task time that Nucleus measured today, and writes &quot;not measured&quot; for the provider
                  reading.
                </p>
                <p>
                  <strong>Codex:</strong> ChatGPT sign-in. <strong>OpenCode:</strong> free models.{' '}
                  <strong>Antigravity:</strong> its own quota. <strong>Local Ollama:</strong> no pool. Provider usage
                  comes only from CLI readings; where none exists, the meter writes &quot;not measured&quot;.
                </p>
              </div>
            </div>
          </section>

          <section className="settings-section">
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
                          <span className="state-chip tone-failed">
                            <span className="state-dot" aria-hidden="true" />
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

          <section className="settings-section">
            <div className="settings-section-head">
              <h2>Git and GitHub</h2>
              <p>
                Connect a GitHub repo from the sidebar by pasting <code>owner/repo</code> or a full link. Nucleus
                clones it with the <code>git</code> and <code>gh</code> already on this PC, into a folder you
                pick. Branches, commits and pushes also run through those tools.
              </p>
            </div>
            {gitTools ? (
              <div className="git-status-list">
                <div className="git-status-row">
                  <span className="git-status-name">git</span>
                  <span className={cx('state-chip', gitTools.git.found ? 'tone-ready' : 'tone-skipped')}>
                    <span className="state-dot" aria-hidden="true" />
                    {gitTools.git.found ? 'Found' : 'Not found'}
                  </span>
                  <span className="git-status-detail mono">{gitTools.git.version ?? gitTools.git.note ?? ''}</span>
                </div>
                <div className="git-status-row">
                  <span className="git-status-name">gh</span>
                  <span className={cx('state-chip', gitTools.gh.found ? 'tone-ready' : 'tone-skipped')}>
                    <span className="state-dot" aria-hidden="true" />
                    {gitTools.gh.found ? (gitTools.gh.signedIn === true ? 'Signed in' : gitTools.gh.signedIn === false ? 'Not signed in' : 'Found') : 'Not found'}
                  </span>
                  <span className="git-status-detail mono">{gitTools.gh.version ?? gitTools.gh.note ?? ''}</span>
                </div>
              </div>
            ) : (
              <p className="field-help">Checking git and gh…</p>
            )}
            <div className="credentials-note">
              <div className="thread-label">Where the credentials come from</div>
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

          <section className="settings-section">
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
                      <span className="monogram small" aria-hidden="true">
                        {meta.monogram}
                      </span>
                      <div className="path-name-block">
                        <span className="path-name">{meta.name}</span>
                        <span className="path-command">{meta.command}</span>
                      </div>
                      <span
                        className={cx(
                          'state-chip',
                          state.bad ? 'tone-skipped' : check ? 'tone-ready' : 'tone-idle'
                        )}
                      >
                        <span className="state-dot" aria-hidden="true" />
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

          <footer className="settings-foot">
            <p className="settings-data">
              App data and logs: <span className="mono">{userDataPath}</span>
            </p>
            <div className="settings-actions">
              {error ? (
                <p className="settings-error" role="alert">
                  {error}
                </p>
              ) : null}
              <button type="button" className="secondary-btn" onClick={onBack} disabled={saving}>
                Cancel
              </button>
              <button type="submit" className="primary-btn" disabled={saving}>
                {saving ? 'Saving and checking agents…' : 'Save settings'}
              </button>
            </div>
          </footer>
        </form>
      </div>
    </main>
  )
}
