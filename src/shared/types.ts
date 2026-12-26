export const AGENT_IDS = ['codex', 'opencode', 'antigravity', 'freebuff'] as const
export type AgentId = (typeof AGENT_IDS)[number]

export const AGENT_META: Record<
  AgentId,
  { name: string; command: string; monogram: string; skill: string; modelNote: string }
> = {
  codex: {
    name: 'Codex',
    command: 'codex',
    monogram: 'Cx',
    skill: 'OpenAI Codex CLI',
    modelNote: 'Models and effort levels come from the Codex CLI. Empty means your Codex default.'
  },
  opencode: {
    name: 'OpenCode',
    command: 'opencode',
    monogram: 'Oc',
    skill: 'OpenCode CLI',
    modelNote: 'Uses provider/model IDs from `opencode models`. Add #variant to the name for effort.'
  },
  antigravity: {
    name: 'Antigravity',
    command: 'agy',
    monogram: 'Ag',
    skill: 'Antigravity CLI',
    modelNote: 'Model slugs come from `agy models`. Effort is passed with --effort.'
  },
  freebuff: {
    name: 'Freebuff',
    command: 'freebuff',
    monogram: 'Fb',
    skill: 'Freebuff CLI (interactive)',
    modelNote: 'Freebuff picks its model inside its own terminal. The CLI has no model flag in this build.'
  }
}

export type AccessMode = 'read-only' | 'edit'
export type TaskRole = 'research' | 'work' | 'review'
export type TaskDifficulty = 'deep' | 'light'
export type RouterKind = 'codex' | 'ollama' | 'openai-compatible'

export interface ProviderChoice {
  /** Model for this provider. Empty means the provider default or Settings value. */
  model?: string
  /** Effort level for this provider. Empty means the overall effort. */
  effort?: string
}

/** Per-task controls chosen in the chat composer. */
export interface TurnOptions {
  /** Overall effort for the whole task. Empty means model default. */
  effort: string
  /** Model and effort per provider. Provider values win over the overall effort. */
  providers: Partial<Record<AgentId, ProviderChoice>>
  /** Stop the task after this many minutes. 0 turns it off. */
  budgetMinutes: number
  /** Stop the task after this many measured pool hours. 0 turns it off. */
  budgetPoolHours: number
}

export const DEFAULT_TURN_OPTIONS: TurnOptions = {
  effort: '',
  providers: {},
  budgetMinutes: 0,
  budgetPoolHours: 0
}

export interface TurnBudgetState {
  minutes: number
  poolHours: number
  stoppedAt?: string
  reason?: string
}

export type WorktreeState = 'active' | 'done' | 'failed' | 'undone' | 'merged' | 'handed_back'

/** One agent worktree branch for one turn. */
export interface TurnWorktree {
  agent: AgentId
  branch: string
  path: string
  baseSha: string
  commitSha?: string
  state: WorktreeState
  files: string[]
  note?: string
  /** True when this branch was merged into the project folder without a click. */
  mergedIntoProject?: boolean
  /** Part A or B when the turn was split for a paired run. */
  part?: PairPart
  /** Files or areas this part owns. */
  owns?: string[]
  startedAt?: string
  finishedAt?: string
}

export type PairPart = 'A' | 'B'

/** One half of a split edit task. */
export interface SplitPart {
  id: PairPart
  title: string
  instructions: string
  /** Files or areas this part owns. The two parts never share an entry. */
  owns: string[]
}

/** Result of the split step that runs after the brief in edit mode. */
export interface TurnSplit {
  state: 'ready' | 'not_split'
  reason: string
  source: 'model' | 'requirements' | 'files'
  parts: SplitPart[]
  /** Files both parts claimed; the app dropped them from both. */
  dropped?: string[]
}

export type PairStateKind = 'none' | 'paired' | 'fallback' | 'incomplete' | 'merged' | 'conflict' | 'undone'

/** State of a paired run where the main agent and Freebuff work side by side. */
export interface PairInfo {
  state: PairStateKind
  mainAgent?: AgentId
  partner?: AgentId
  partA?: string
  partB?: string
  /** Plain words for why a run did not pair, fell back, or stopped on a conflict. */
  reason?: string
  mergedBranches?: string[]
  mergedNote?: string
  conflictFiles?: string[]
  conflictMessage?: string
}

export interface SkillEntry {
  id: string
  owner: string
  repo: string
  url: string
  name: string
  description: string
  /** Skill folder relative to the Nucleus skills folder. */
  path: string
  /** SKILL.md files relative to the skill folder. */
  files: string[]
  /** Agents that receive this skill in their prompt. */
  enabledFor: AgentId[]
  addedAt: string
}

export interface WorktreeActionResult {
  turn: Turn
  message: string
}

export const LOCAL_CHECKER_BASE_URL = 'http://localhost:11434'
export const OLLAMA_BASE_URL = 'http://localhost:11434'
/** Dajin's Freebuff free plan allows up to 30 hours a day in the US. */
export const FREEBUFF_DAILY_HOURS = 30
/** Soft cap on measured task time in hours. 0 turns the warning off. */
export const DEFAULT_TASK_HOUR_CAP = 1
/** Suggested local models. The list from a running Ollama instance is preferred when it answers. */
export const OLLAMA_SUGGESTED_MODELS = [
  'qwen3-coder-30b-a3b-colibri',
  'dolphin3:8b',
  'dolphin-mistral:7b',
  'qwen3-abliterated:8b'
]

export interface RouterSettings {
  kind: RouterKind
  /** Empty means the Codex CLI default model. */
  codexModel: string
  /** OpenAI-compatible base URL, for example http://localhost:11434 or http://127.0.0.1:11434/v1 */
  baseUrl: string
  /** Model name for Ollama or another OpenAI-compatible endpoint. */
  model: string
  /** Optional thinking level. Empty means the model default. */
  effort: string
}

export interface ReviewerSettings {
  /** Preferred agent for review tasks. */
  agent: AgentId
  /** Model for the reviewer. Empty falls back to that agent's worker model. */
  model: string
  effort: string
}

export interface CheckerSettings {
  enabled: boolean
  baseUrl: string
  model: string
}

export interface AppSettings {
  router: RouterSettings
  agentPaths: Partial<Record<AgentId, string>>
  enabledAgents: AgentId[]
  /** Worker model per agent. Empty means that CLI's default. */
  models: Partial<Record<AgentId, string>>
  /** Worker thinking level per agent. Empty means that CLI's default. */
  efforts: Partial<Record<AgentId, string>>
  reviewer: ReviewerSettings
  checker: CheckerSettings
  /** Soft cap on measured task time in hours. 0 turns the warning off. */
  taskHourCap: number
  /** Make a new plain folder a git repo with a first commit, so parallel worktrees work. On by default. */
  autoGitInit: boolean
}

export interface UsageWindow {
  group?: string
  label: string
  usedPercent: number
  resetsAt?: string
}

export interface UsageInfo {
  readable: boolean
  limited?: boolean
  summary: string
  windows: UsageWindow[]
  source: string
}

export type SkipKind = 'not_installed' | 'not_signed_in' | 'out_of_usage' | 'check_failed'

export interface AgentCheck {
  agent: AgentId
  installed: boolean
  version?: string
  executable?: string
  signedIn: boolean | null
  authNote: string
  usage: UsageInfo
  available: boolean
  skipKind?: SkipKind
  skipReason?: string
}

export interface Project {
  id: string
  name: string
  path: string
  addedAt: string
  /** True when the stored folder no longer exists on disk. */
  missing?: boolean
  /** Set when the project was cloned from GitHub, for example owner/repo. */
  remote?: string
  /** Result of the automatic git setup for this folder, when it ran. */
  gitSetup?: 'created' | 'failed' | 'already' | 'disabled'
  /** Plain words about the automatic git setup for this folder. */
  gitSetupNote?: string
}

export interface ChatMeta {
  id: string
  projectId: string
  title: string
  createdAt: string
  updatedAt: string
}

export interface AppState {
  projects: Project[]
  chats: ChatMeta[]
  settings: AppSettings
  hasRouterKey: boolean
  /** Shared notes for all projects, newest writes kept. */
  notes: ProjectNote[]
  /** Installed skills from GitHub, with per-agent switches. */
  skills: SkillEntry[]
}

export interface ProjectNote {
  id: string
  projectId: string
  /** Agent id, for example codex, or checker. */
  agent: string
  text: string
  createdAt: string
  /** Pinned fault notes come from a reviewer. */
  pinned?: boolean
  pinnedBy?: string
  pinnedAt?: string
  archived?: boolean
  archivedAt?: string
}

export interface FreebuffPool {
  /** Local calendar day for the meter, YYYY-MM-DD. */
  date: string
  limitHours: number
  /** Freebuff task time measured by Nucleus today. */
  measuredHours: number
  /** Pool hours reported by Freebuff itself. Null when it gives no reading. */
  reportedHours: number | null
  /** Spend rate for the current Freebuff model, when it is known. */
  rateLabel: string | null
  rateModel: string | null
  note: string
  sample?: boolean
}

export interface BootstrapData {
  state: AppState
  platform: string
  userDataPath: string
}

export type TurnPhase = 'checking' | 'routing' | 'running' | 'finished'
export type TurnStatus = 'running' | 'done' | 'error'
export type TaskState = 'pending' | 'waiting' | 'working' | 'done' | 'skipped' | 'failed' | 'not_needed'

export type BoardStatus = 'open' | 'working' | 'blocked' | 'done'

export interface BoardItem {
  id: string
  title: string
  owner: string
  status: BoardStatus
  note: string
}

export interface AgentMessage {
  id: string
  from: string
  to: string
  text: string
  createdAt: string
}

export interface Finding {
  id: string
  agent: string
  role?: TaskRole
  title: string
  summary: string
  files: string[]
  questions: string[]
}

export interface FixRound {
  round: number
  from: AgentId
  to: AgentId
  instructions: string
  state: 'working' | 'done' | 'failed' | 'skipped'
  result?: string
  reviewNote?: string
  error?: string
  logId?: string
  reviewLogId?: string
  startedAt?: string
  verifyStartedAt?: string
  fixDurationMs?: number
  verifyDurationMs?: number
}

export interface CheckerCommandResult {
  name: string
  command: string
  code: number | null
  durationMs: number
  output: string
}

export interface CheckerResult {
  state: 'skipped' | 'working' | 'done' | 'failed'
  model: string
  note?: string
  output?: string
  commands: CheckerCommandResult[]
  durationMs?: number
  startedAt?: string
  logId?: string
}

export type BriefDepth = 'quick' | 'normal' | 'deep'
export type IntentState = 'planning' | 'needs_answer' | 'ready' | 'running'

/** The short brief Nucleus writes before any agent gets work. */
export interface IntentBrief {
  /** One line: what Dajin really wants. */
  whatYouWant: string
  /** Concrete requirements. Empty for a quick one-line read. */
  requirements: string[]
  /** One sentence: what done looks like. */
  doneLooksLike: string
  /** Choices made where the message left something open. */
  assumptions: string[]
  /** At most one short question, when the guess would change the work. */
  question?: string
  /** The sensible default to pick for the question. */
  defaultAnswer?: string
  /** How deep the read was, from the overall effort. */
  depth?: BriefDepth
  /** True when Dajin edited the brief himself. */
  edited?: boolean
  /** Dajin's answer to the one question. */
  answer?: string
}

/** Dajin's answer to a brief card: let it run, send an edited brief, or answer the question. */
export interface BriefResponse {
  action: 'run' | 'edit' | 'answer'
  brief?: Pick<IntentBrief, 'whatYouWant' | 'requirements' | 'doneLooksLike' | 'assumptions'>
  answer?: string
}

export interface TurnTask {
  agent: AgentId
  state: TaskState
  role?: TaskRole
  title?: string
  instructions?: string
  stateReason?: string
  output: string
  error?: string
  durationMs?: number
  /** ISO time when this attempt started, used for live hours while it works. */
  startedAt?: string
  usageAtStart?: UsageInfo
  logId?: string
  model?: string
  effort?: string
  /** How hard the task looked to the router: deep or light. */
  difficulty?: TaskDifficulty
  /** Plain words for why this agent got this task. */
  routingWhy?: string
  /** Set when automatic fallback moved this task from another agent. */
  switchedFrom?: AgentId
  switchReason?: string
  /** Worktree branch for an edit-mode work task. */
  worktree?: string
  /** Folder of the worktree the agent edits in. */
  worktreePath?: string
  /** Part A or B when this task is one half of a paired run. */
  part?: PairPart
  /** Files or areas this part owns. */
  owns?: string[]
  /** True when this task runs as one half of a paired run. */
  paired?: boolean
}

export interface RouterInfo {
  label: string
  summary?: string
  durationMs?: number
  logId?: string
  error?: string
}

export interface Turn {
  id: string
  chatId: string
  userMessage: string
  createdAt: string
  accessMode: AccessMode
  phase: TurnPhase
  status: TurnStatus
  error?: string
  checks: AgentCheck[]
  router?: RouterInfo
  tasks: TurnTask[]
  board?: BoardItem[]
  messages?: AgentMessage[]
  findings?: Finding[]
  fixRounds?: FixRound[]
  checker?: CheckerResult
  /** Effort, per-provider models and per-task budget chosen in the chat. */
  options?: TurnOptions
  /** Per-task budget state, including the stop reason when it stops the run. */
  budget?: TurnBudgetState
  /** Git worktree branch per editing agent for this turn. */
  worktrees?: TurnWorktree[]
  /** Result of the split step after the brief in edit mode. */
  split?: TurnSplit
  /** Pair state for this run: paired, fallback, merged, conflict and so on. */
  pair?: PairInfo
  /** The brief of what the user really wants, written before agents get work. */
  intent?: IntentBrief
  /** Where the intent step is: planning, waiting for an answer, ready to run, or running. */
  intentState?: IntentState
  /** Log of the intent planning step. */
  intentLogId?: string
}

export interface ChatDetail extends ChatMeta {
  turns: Turn[]
}

export interface SendInput {
  chatId: string
  message: string
  accessMode: AccessMode
  options?: TurnOptions
}

export interface SendResult {
  turnId: string
  chatId: string
  projectId?: string
}

export interface SettingsInput {
  router: RouterSettings
  agentPaths: Partial<Record<AgentId, string>>
  models: Partial<Record<AgentId, string>>
  efforts: Partial<Record<AgentId, string>>
  reviewer: ReviewerSettings
  checker: CheckerSettings
  taskHourCap: number
  autoGitInit: boolean
  apiKey?: string
  clearApiKey?: boolean
}

export interface QuickSettingsInput {
  enabledAgents?: AgentId[]
  routerKind?: RouterKind
  taskHourCap?: number
}

export interface SaveSettingsResult {
  state: AppState
  checks: AgentCheck[]
}

export interface LogResult {
  logId: string
  path: string
  content: string
  truncated: boolean
}

export interface ModelOption {
  id: string
  label?: string
  /** Reasoning levels this model accepts, when the CLI reports them. */
  efforts?: string[]
  defaultEffort?: string
  /** True when Codex marks this model as the recommended default for the account. */
  isDefault?: boolean
}

export interface ModelListInput {
  kind: 'router' | 'checker' | RouterKind | AgentId
  baseUrl?: string
  apiKey?: string
}

export interface ModelListResult {
  models: ModelOption[]
  source: string
  note?: string
}

export interface GitToolInfo {
  found: boolean
  version?: string
  note?: string
}

export interface GitToolsStatus {
  git: GitToolInfo
  gh: GitToolInfo & { signedIn?: boolean | null }
}

export interface GitFileChange {
  path: string
  status: string
}

export interface GitInfo {
  isRepo: boolean
  branch?: string
  detached?: boolean
  changedFiles: number
  files: GitFileChange[]
  protected?: boolean
  ahead?: number
  behind?: number
  hasRemote?: boolean
  remote?: string
  note?: string
}

export interface GitOpResult {
  info: GitInfo
  message: string
  committed?: boolean
  pushed?: boolean
}

export interface GitConnectResult {
  project: Project
  message: string
}

export type RunEvent =
  | { type: 'turn'; chatId: string; turn: Turn }
  | { type: 'done'; chatId: string; turn: Turn; chat: ChatMeta }
  | { type: 'notes'; projectId: string; notes: ProjectNote[] }

export interface NucleusBridge {
  readonly isDemo?: boolean
  readonly platform: string
  bootstrap(): Promise<BootstrapData>
  checkAgents(): Promise<AgentCheck[]>
  checkProjects(): Promise<Project[]>
  addProject(): Promise<Project | null>
  repointProject(projectId: string): Promise<Project | null>
  connectRepo(repo: string): Promise<GitConnectResult | null>
  gitTools(): Promise<GitToolsStatus>
  gitInfo(projectId: string): Promise<GitInfo>
  gitCreateBranch(projectId: string, name: string): Promise<GitInfo>
  gitCommitPush(projectId: string, message: string): Promise<GitOpResult>
  listModels(input: ModelListInput): Promise<ModelListResult>
  createChat(projectId: string): Promise<ChatDetail>
  getChat(chatId: string): Promise<ChatDetail | null>
  sendMessage(input: SendInput): Promise<SendResult>
  cancelRun(turnId: string): Promise<void>
  saveSettings(input: SettingsInput): Promise<SaveSettingsResult>
  setQuickSettings(input: QuickSettingsInput): Promise<AppState>
  freebuffPoolToday(): Promise<FreebuffPool>
  archiveNotes(projectId: string, noteIds?: string[]): Promise<ProjectNote[]>
  restoreNote(projectId: string, noteId: string): Promise<ProjectNote[]>
  mergeWorktree(turnId: string, agent: AgentId): Promise<WorktreeActionResult>
  undoWorktree(turnId: string, agent: AgentId): Promise<WorktreeActionResult>
  retryPairMerge(turnId: string): Promise<WorktreeActionResult>
  resolveBrief(turnId: string, response: BriefResponse): Promise<Turn>
  holdBrief(turnId: string, held: boolean): Promise<void>
  listSkills(): Promise<SkillEntry[]>
  addSkill(repo: string): Promise<SkillEntry[]>
  removeSkill(skillId: string): Promise<SkillEntry[]>
  toggleSkillAgent(skillId: string, agent: AgentId): Promise<SkillEntry[]>
  getLog(logId: string): Promise<LogResult>
  onRunEvent(callback: (event: RunEvent) => void): () => void
}

export const DEFAULT_ROUTER: RouterSettings = {
  kind: 'codex',
  codexModel: '',
  baseUrl: OLLAMA_BASE_URL,
  model: '',
  effort: ''
}

export const DEFAULT_REVIEWER: ReviewerSettings = {
  agent: 'codex',
  model: '',
  effort: ''
}

export const DEFAULT_CHECKER: CheckerSettings = {
  enabled: true,
  baseUrl: LOCAL_CHECKER_BASE_URL,
  model: ''
}

export const DEFAULT_SETTINGS: AppSettings = {
  router: DEFAULT_ROUTER,
  agentPaths: {},
  enabledAgents: [...AGENT_IDS],
  models: {},
  efforts: {},
  reviewer: DEFAULT_REVIEWER,
  checker: DEFAULT_CHECKER,
  taskHourCap: DEFAULT_TASK_HOUR_CAP,
  autoGitInit: true
}

export function enabledAgentsOf(settings: AppSettings | null | undefined): AgentId[] {
  const allowed = settings?.enabledAgents ?? [...AGENT_IDS]
  return AGENT_IDS.filter((id) => allowed.includes(id))
}
