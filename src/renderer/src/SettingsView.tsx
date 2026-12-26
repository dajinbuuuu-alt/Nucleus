import { useRef, useState, type FormEvent } from 'react'
import { ArrowLeft } from 'lucide-react'
import {
  AGENT_IDS,
  AGENT_META,
  OLLAMA_BASE_URL,
  OLLAMA_SUGGESTED_MODELS,
  type AgentCheck,
  type AgentId,
  type AppSettings,
  type GitToolsStatus,
  type Project,
  type RouterKind,
  type SettingsInput
} from '@shared/types'
import { cx } from './format'
import { SlotField, agentEffortInfo, EffortInfo } from './SlotField'
import { SettingsConnections } from './SettingsConnections'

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

const SETTINGS_SECTIONS = [
  { id: 'settings-router', label: 'Router' },
  { id: 'settings-agents', label: 'Agents' },
  { id: 'settings-reviewer', label: 'Reviewer' },
  { id: 'settings-checker', label: 'Local checker' },
  { id: 'settings-budget', label: 'Pool and budget' },
  { id: 'settings-folders', label: 'Connected folders' },
  { id: 'settings-git', label: 'Git and GitHub' },
  { id: 'settings-paths', label: 'Agent paths' }
]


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
  const [autoGitInit, setAutoGitInit] = useState(settings.autoGitInit !== false)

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
      autoGitInit,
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
  const scrollRef = useRef<HTMLDivElement>(null)
  const [activeSection, setActiveSection] = useState('settings-router')

  const goTo = (id: string): void => {
    setActiveSection(id)
    const container = scrollRef.current
    const target = document.getElementById(id)
    if (container && target) {
      const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 24
      container.scrollTo({ top, behavior: 'smooth' })
    }
  }

  const onSettingsScroll = (): void => {
    const container = scrollRef.current
    if (!container) return
    const marker = container.getBoundingClientRect().top + 120
    let current = SETTINGS_SECTIONS[0].id
    for (const section of SETTINGS_SECTIONS) {
      const element = document.getElementById(section.id)
      if (element && element.getBoundingClientRect().top <= marker) current = section.id
    }
    setActiveSection(current)
  }

  return (
    <main className="settings-pane">
      <header className="settings-top">
        <button type="button" className="back-btn" onClick={onBack}>
          <ArrowLeft size={15} strokeWidth={1.8} aria-hidden="true" />
          Back to workspace
        </button>
      </header>
      <div className="settings-scroll" ref={scrollRef} onScroll={onSettingsScroll}>
        <div className="settings-shell">
          <nav className="settings-nav" aria-label="Settings sections">
            {SETTINGS_SECTIONS.map((section) => (
              <button
                key={section.id}
                type="button"
                className={cx('settings-nav-item', activeSection === section.id && 'is-active')}
                onClick={() => goTo(section.id)}
                aria-current={activeSection === section.id ? 'true' : undefined}
              >
                {section.label}
              </button>
            ))}
          </nav>
          <div className="settings-main">
            <header className="settings-head">
              <h1>Settings</h1>
              <p>
                Pick the router, the model and thinking level for each agent, the reviewer and the local checker.
                Check the folders and Git tools connected to Nucleus.
              </p>
            </header>

            <form onSubmit={(event) => void submit(event)}>
              <section className="settings-section" id="settings-router">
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

          <section className="settings-section" id="settings-agents">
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

          <section className="settings-section" id="settings-reviewer">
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

          <section className="settings-section" id="settings-checker">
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

          <section className="settings-section" id="settings-budget">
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
                <div className="block-label">Pools in the meter</div>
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

          <SettingsConnections
            projects={projects}
            gitTools={gitTools}
            addingProject={addingProject}
            paths={paths}
            setPaths={setPaths}
            checks={checks}
            checking={checking}
            autoGitInit={autoGitInit}
            setAutoGitInit={setAutoGitInit}
            onAddProject={onAddProject}
            onRepointProject={onRepointProject}
            onRefresh={onRefresh}
          />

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
        </div>
      </div>
    </main>
  )
}
