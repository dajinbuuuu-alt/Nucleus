import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { safeStorage } from 'electron'
import {
  AGENT_IDS,
  DEFAULT_REVIEWER,
  DEFAULT_ROUTER,
  DEFAULT_TASK_HOUR_CAP,
  LOCAL_CHECKER_BASE_URL,
  OLLAMA_BASE_URL,
  type AgentId,
  type AppSettings,
  type AppState,
  type ChatDetail,
  type ChatMeta,
  type CheckerSettings,
  type LogResult,
  type Project,
  type ProjectNote,
  type ReviewerSettings,
  type RouterSettings,
  type SkillEntry,
  type Turn,
  type TurnWorktree
} from '@shared/types'
import { cleanNoteLine, noteAlreadyExists } from './notes'
import { installSkillFromGitHub, removeSkillFiles } from './skills'

function nowIso(): string {
  return new Date().toISOString()
}

function projectMissing(folder: string): boolean {
  try {
    return !fs.statSync(folder).isDirectory()
  } catch {
    return true
  }
}

function writeAtomic(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(temp, data)
  try {
    fs.renameSync(temp, file)
  } catch {
    // Windows can refuse a rename over a file another process is reading.
    try {
      fs.rmSync(file, { force: true })
    } catch {
      // Ignore and retry the rename below.
    }
    fs.renameSync(temp, file)
  }
}

function normalizeAgentIds(value: unknown): AgentId[] {
  if (!Array.isArray(value)) return [...AGENT_IDS]
  return AGENT_IDS.filter((id) => value.includes(id))
}

function normalizeAgentPaths(value: unknown): Partial<Record<AgentId, string>> {
  const result: Partial<Record<AgentId, string>> = {}
  if (!value || typeof value !== 'object') return result
  const record = value as Record<string, unknown>
  for (const id of AGENT_IDS) {
    const raw = record[id]
    if (typeof raw === 'string' && raw.trim()) result[id] = raw.trim()
  }
  return result
}

function normalizeRouter(value: unknown): RouterSettings {
  const raw = value && typeof value === 'object' ? (value as Partial<RouterSettings>) : {}
  const kind = raw.kind === 'openai-compatible' || raw.kind === 'ollama' ? raw.kind : 'codex'
  return {
    kind,
    codexModel: typeof raw.codexModel === 'string' ? raw.codexModel.trim().slice(0, 200) : '',
    baseUrl:
      typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
        ? raw.baseUrl.trim().slice(0, 500)
        : kind === 'ollama'
          ? OLLAMA_BASE_URL
          : DEFAULT_ROUTER.baseUrl,
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 200) : '',
    effort: typeof raw.effort === 'string' ? raw.effort.trim().slice(0, 32) : ''
  }
}

function normalizeAgentTextMap(value: unknown): Partial<Record<AgentId, string>> {
  const result: Partial<Record<AgentId, string>> = {}
  if (!value || typeof value !== 'object') return result
  const record = value as Record<string, unknown>
  for (const id of AGENT_IDS) {
    const raw = record[id]
    if (typeof raw === 'string' && raw.trim()) result[id] = raw.trim().slice(0, 200)
  }
  return result
}

function normalizeReviewer(value: unknown): ReviewerSettings {
  const raw = value && typeof value === 'object' ? (value as Partial<ReviewerSettings>) : {}
  const agent = AGENT_IDS.find((id) => id === raw.agent) ?? DEFAULT_REVIEWER.agent
  return {
    agent,
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 200) : '',
    effort: typeof raw.effort === 'string' ? raw.effort.trim().slice(0, 32) : ''
  }
}

function normalizeChecker(value: unknown): CheckerSettings {
  const raw = value && typeof value === 'object' ? (value as Partial<CheckerSettings>) : {}
  return {
    enabled: raw.enabled !== false,
    baseUrl:
      typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
        ? raw.baseUrl.trim().slice(0, 500)
        : LOCAL_CHECKER_BASE_URL,
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 200) : ''
  }
}

function normalizeTaskHourCap(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return DEFAULT_TASK_HOUR_CAP
  return Math.min(168, Math.round(value * 100) / 100)
}

function normalizeNotes(value: unknown): ProjectNote[] {
  if (!Array.isArray(value)) return []
  const notes: ProjectNote[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<ProjectNote>
    if (typeof item.projectId !== 'string' || typeof item.agent !== 'string' || typeof item.text !== 'string') continue
    const text = cleanNoteLine(item.text)
    if (!text) continue
    const createdAt = typeof item.createdAt === 'string' && item.createdAt ? item.createdAt : nowIso()
    notes.push({
      id: typeof item.id === 'string' && item.id ? item.id : crypto.randomUUID(),
      projectId: item.projectId,
      agent: item.agent.slice(0, 40),
      text,
      createdAt,
      ...(item.pinned === true
        ? {
            pinned: true,
            pinnedBy: typeof item.pinnedBy === 'string' ? item.pinnedBy.slice(0, 40) : undefined,
            pinnedAt: typeof item.pinnedAt === 'string' ? item.pinnedAt : createdAt
          }
        : {}),
      ...(item.archived === true
        ? { archived: true, archivedAt: typeof item.archivedAt === 'string' ? item.archivedAt : undefined }
        : {})
    })
  }
  return notes.slice(-2000)
}

function normalizeSkills(value: unknown): SkillEntry[] {
  if (!Array.isArray(value)) return []
  const skills: SkillEntry[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<SkillEntry>
    if (typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.path !== 'string') continue
    const enabled = Array.isArray(item.enabledFor) ? AGENT_IDS.filter((id) => item.enabledFor!.includes(id)) : [...AGENT_IDS]
    skills.push({
      id: item.id,
      owner: typeof item.owner === 'string' ? item.owner : '',
      repo: typeof item.repo === 'string' ? item.repo : '',
      url: typeof item.url === 'string' ? item.url : '',
      name: item.name,
      description: typeof item.description === 'string' ? item.description : '',
      path: item.path,
      files: Array.isArray(item.files) ? item.files.filter((file): file is string => typeof file === 'string') : [],
      enabledFor: enabled,
      addedAt: typeof item.addedAt === 'string' ? item.addedAt : nowIso()
    })
  }
  return skills.slice(0, 100)
}

export class Store {
  readonly dir: string
  readonly chatsDir: string
  readonly logsDir: string
  readonly routerWorkDir: string
  private readonly stateFile: string
  private readonly secretFile: string
  private state: AppState

  constructor(dir: string) {
    this.dir = dir
    this.chatsDir = path.join(dir, 'chats')
    this.logsDir = path.join(dir, 'logs')
    this.routerWorkDir = path.join(dir, 'router-work')
    this.stateFile = path.join(dir, 'state.json')
    this.secretFile = path.join(dir, 'router-key.bin')
    for (const folder of [dir, this.chatsDir, this.logsDir, this.routerWorkDir]) {
      fs.mkdirSync(folder, { recursive: true })
    }
    this.state = this.loadState()
  }

  private loadState(): AppState {
    let raw: Partial<AppState> = {}
    try {
      raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Partial<AppState>
    } catch {
      raw = {}
    }
    const projects: Project[] = Array.isArray(raw.projects)
      ? raw.projects
          .filter(
            (project): project is Project =>
              Boolean(project) &&
              typeof project.id === 'string' &&
              typeof project.name === 'string' &&
              typeof project.path === 'string'
          )
          .map((project) => ({
            id: project.id,
            name: project.name,
            path: project.path,
            addedAt: typeof project.addedAt === 'string' ? project.addedAt : nowIso(),
            ...(typeof project.remote === 'string' && project.remote ? { remote: project.remote } : {}),
            ...(project.gitSetup === 'created' || project.gitSetup === 'failed' || project.gitSetup === 'already' || project.gitSetup === 'disabled'
              ? { gitSetup: project.gitSetup }
              : {}),
            ...(typeof project.gitSetupNote === 'string' && project.gitSetupNote ? { gitSetupNote: project.gitSetupNote } : {})
          }))
      : []
    const chats: ChatMeta[] = Array.isArray(raw.chats)
      ? raw.chats
          .filter(
            (chat): chat is ChatMeta =>
              Boolean(chat) &&
              typeof chat.id === 'string' &&
              typeof chat.projectId === 'string' &&
              typeof chat.title === 'string'
          )
          .map((chat) => ({
            id: chat.id,
            projectId: chat.projectId,
            title: chat.title,
            createdAt: typeof chat.createdAt === 'string' ? chat.createdAt : nowIso(),
            updatedAt: typeof chat.updatedAt === 'string' ? chat.updatedAt : nowIso()
          }))
      : []
    const settingsRaw = raw.settings && typeof raw.settings === 'object' ? raw.settings : undefined
    const settings: AppSettings = {
      router: normalizeRouter(settingsRaw?.router),
      agentPaths: normalizeAgentPaths(settingsRaw?.agentPaths),
      enabledAgents: normalizeAgentIds(settingsRaw?.enabledAgents),
      models: normalizeAgentTextMap(settingsRaw?.models),
      efforts: normalizeAgentTextMap(settingsRaw?.efforts),
      reviewer: normalizeReviewer(settingsRaw?.reviewer),
      checker: normalizeChecker(settingsRaw?.checker),
      taskHourCap: normalizeTaskHourCap(settingsRaw?.taskHourCap),
      autoGitInit: settingsRaw?.autoGitInit !== false
    }
    return {
      projects,
      chats,
      settings,
      hasRouterKey: false,
      notes: normalizeNotes(raw.notes),
      skills: normalizeSkills(raw.skills)
    }
  }

  private persist(): void {
    const { hasRouterKey: _ignored, ...persisted } = this.state
    writeAtomic(this.stateFile, `${JSON.stringify(persisted, null, 2)}\n`)
  }

  getState(): AppState {
    this.state.hasRouterKey = this.hasSecret()
    const state = structuredClone(this.state)
    state.projects = state.projects.map((project) => ({ ...project, missing: projectMissing(project.path) }))
    return state
  }

  getSettings(): AppSettings {
    return structuredClone(this.state.settings)
  }

  getProject(projectId: string): Project | undefined {
    return this.state.projects.find((project) => project.id === projectId)
  }

  getChatMeta(chatId: string): ChatMeta | undefined {
    return this.state.chats.find((chat) => chat.id === chatId)
  }

  // -------------------------------------------------------------------------
  // Projects and chats

  addProject(folder: string, remote?: string): Project {
    const resolved = path.resolve(folder)
    const stat = fs.statSync(resolved)
    if (!stat.isDirectory()) throw new Error('The chosen path is not a folder.')
    const existing = this.state.projects.find((project) => project.path.toLowerCase() === resolved.toLowerCase())
    if (existing) {
      if (remote && !existing.remote) {
        existing.remote = remote
        this.persist()
      }
      return { ...structuredClone(existing), missing: false }
    }
    const project: Project = {
      id: crypto.randomUUID(),
      name: path.basename(resolved) || resolved,
      path: resolved,
      addedAt: nowIso(),
      ...(remote ? { remote } : {})
    }
    this.state.projects.push(project)
    this.persist()
    return { ...structuredClone(project), missing: false }
  }

  /** Save the result of automatic git setup on a project, in plain words. */
  setProjectGitSetup(projectId: string, status: Project['gitSetup'], note: string): Project | undefined {
    const project = this.getProject(projectId)
    if (!project) return undefined
    if (status === 'created' || status === 'failed') {
      project.gitSetup = status
      project.gitSetupNote = note
    } else {
      delete project.gitSetup
      delete project.gitSetupNote
    }
    this.persist()
    return { ...structuredClone(project), missing: false }
  }

  /** Drop the one-time git setup note after it has been shown in a run log. */
  clearProjectGitSetup(projectId: string): void {
    const project = this.getProject(projectId)
    if (!project || !project.gitSetupNote) return
    delete project.gitSetup
    delete project.gitSetupNote
    this.persist()
  }

  /** Point an existing project (and its chats) at a new folder after a move. */
  repointProject(projectId: string, folder: string): Project {
    const project = this.getProject(projectId)
    if (!project) throw new Error('Project not found.')
    const resolved = path.resolve(folder)
    let stat: fs.Stats
    try {
      stat = fs.statSync(resolved)
    } catch {
      throw new Error('The chosen folder does not exist.')
    }
    if (!stat.isDirectory()) throw new Error('The chosen path is not a folder.')
    const duplicate = this.state.projects.find(
      (item) => item.id !== projectId && item.path.toLowerCase() === resolved.toLowerCase()
    )
    if (duplicate) throw new Error(`That folder is already connected as ${duplicate.name}.`)
    project.path = resolved
    project.name = path.basename(resolved) || resolved
    this.persist()
    return { ...structuredClone(project), missing: false }
  }

  createChat(projectId: string): ChatDetail {
    const project = this.getProject(projectId)
    if (!project) throw new Error('Project not found.')
    const stamp = nowIso()
    const chat: ChatDetail = {
      id: crypto.randomUUID(),
      projectId,
      title: 'New chat',
      createdAt: stamp,
      updatedAt: stamp,
      turns: []
    }
    writeAtomic(this.chatFile(chat.id), `${JSON.stringify(chat, null, 2)}\n`)
    this.state.chats.push({
      id: chat.id,
      projectId,
      title: chat.title,
      createdAt: stamp,
      updatedAt: stamp
    })
    this.persist()
    return structuredClone(chat)
  }

  private chatFile(chatId: string): string {
    return path.join(this.chatsDir, `${chatId}.json`)
  }

  getChat(chatId: string): ChatDetail | null {
    const meta = this.getChatMeta(chatId)
    if (!meta) return null
    try {
      const parsed = JSON.parse(fs.readFileSync(this.chatFile(chatId), 'utf8')) as ChatDetail
      if (!parsed || !Array.isArray(parsed.turns)) throw new Error('Bad chat file')
      // A turn saved as running belongs to a previous app session. Close it cleanly
      // instead of showing a spinner that can never finish. A live turn is merged in later.
      for (const turn of parsed.turns) {
        if (turn.status !== 'running') continue
        turn.status = 'done'
        turn.phase = 'finished'
        turn.error = turn.error ?? 'Nucleus closed before this run finished. Open any saved logs for details.'
        for (const task of turn.tasks ?? []) {
          if (task.state === 'working' || task.state === 'waiting' || task.state === 'pending') {
            task.state = 'failed'
            task.stateReason = 'Interrupted when Nucleus closed.'
          }
        }
      }
      return { ...parsed, id: meta.id, projectId: meta.projectId, title: meta.title, updatedAt: meta.updatedAt }
    } catch {
      return { ...meta, turns: [] }
    }
  }

  saveChat(chat: ChatDetail): void {
    writeAtomic(this.chatFile(chat.id), `${JSON.stringify(chat, null, 2)}\n`)
    const meta = this.getChatMeta(chat.id)
    if (meta) {
      meta.title = chat.title
      meta.updatedAt = chat.updatedAt
    }
    this.persist()
  }

  // -------------------------------------------------------------------------
  // Settings and the router key

  saveSettings(input: {
    router: RouterSettings
    agentPaths: Partial<Record<AgentId, string>>
    models: Partial<Record<AgentId, string>>
    efforts: Partial<Record<AgentId, string>>
    reviewer: ReviewerSettings
    checker: CheckerSettings
    taskHourCap: number
    autoGitInit?: boolean
  }): AppState {
    this.state.settings = {
      router: normalizeRouter(input.router),
      agentPaths: normalizeAgentPaths(input.agentPaths),
      enabledAgents: normalizeAgentIds(this.state.settings.enabledAgents),
      models: normalizeAgentTextMap(input.models),
      efforts: normalizeAgentTextMap(input.efforts),
      reviewer: normalizeReviewer(input.reviewer),
      checker: normalizeChecker(input.checker),
      taskHourCap: normalizeTaskHourCap(input.taskHourCap),
      autoGitInit: input.autoGitInit !== false
    }
    this.persist()
    return this.getState()
  }

  setTaskHourCap(hours: number): AppState {
    this.state.settings.taskHourCap = normalizeTaskHourCap(hours)
    this.persist()
    return this.getState()
  }

  setEnabledAgents(agentIds: AgentId[]): AppState {
    this.state.settings.enabledAgents = normalizeAgentIds(agentIds)
    this.persist()
    return this.getState()
  }

  setRouterKind(kind: RouterSettings['kind']): AppState {
    this.state.settings.router = { ...this.state.settings.router, kind }
    this.persist()
    return this.getState()
  }

  hasSecret(): boolean {
    try {
      return fs.statSync(this.secretFile).size > 0
    } catch {
      return false
    }
  }

  setSecret(key: string): void {
    if (!key) return
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('This system does not offer secure credential storage. The key was not saved.')
    }
    writeAtomic(this.secretFile, safeStorage.encryptString(key))
    this.state.hasRouterKey = true
    this.persist()
  }

  clearSecret(): void {
    fs.rmSync(this.secretFile, { force: true })
    this.state.hasRouterKey = false
    this.persist()
  }

  getSecret(): string | null {
    if (!this.hasSecret()) return null
    try {
      return safeStorage.decryptString(fs.readFileSync(this.secretFile))
    } catch {
      return null
    }
  }

  // -------------------------------------------------------------------------
  // Shared notes board

  getProjectNotes(projectId: string): ProjectNote[] {
    return structuredClone(this.state.notes.filter((note) => note.projectId === projectId))
  }

  /** Add one short note for an agent. Returns null when it repeats an existing note. */
  addNote(
    projectId: string,
    input: { agent: string; text: string; pinned?: boolean; pinnedBy?: string }
  ): ProjectNote | null {
    if (!this.getProject(projectId)) return null
    const text = cleanNoteLine(input.text)
    if (!text) return null
    if (noteAlreadyExists(this.state.notes, projectId, text)) return null
    const stamp = nowIso()
    const note: ProjectNote = {
      id: crypto.randomUUID(),
      projectId,
      agent: input.agent.slice(0, 40),
      text,
      createdAt: stamp,
      ...(input.pinned ? { pinned: true, pinnedBy: (input.pinnedBy ?? input.agent).slice(0, 40), pinnedAt: stamp } : {})
    }
    this.state.notes.push(note)
    this.persist()
    return structuredClone(note)
  }

  /** Archive one note, the listed notes, or all active notes for a project. */
  archiveNotes(projectId: string, noteIds?: string[]): ProjectNote[] {
    const idSet = noteIds ? new Set(noteIds) : null
    let changed = false
    const stamp = nowIso()
    for (const note of this.state.notes) {
      if (note.projectId !== projectId || note.archived) continue
      if (idSet && !idSet.has(note.id)) continue
      note.archived = true
      note.archivedAt = stamp
      changed = true
    }
    if (changed) this.persist()
    return this.getProjectNotes(projectId)
  }

  restoreNote(projectId: string, noteId: string): ProjectNote[] {
    const note = this.state.notes.find((item) => item.projectId === projectId && item.id === noteId)
    if (note?.archived) {
      note.archived = false
      note.archivedAt = undefined
      this.persist()
    }
    return this.getProjectNotes(projectId)
  }

  // -------------------------------------------------------------------------
  // Skills

  getSkills(): SkillEntry[] {
    return structuredClone(this.state.skills ?? [])
  }

  async addSkill(repoInput: string): Promise<SkillEntry[]> {
    const id = repoInput.trim().toLowerCase().replace(/^https?:\/\/(www\.)?github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '')
    const existing = (this.state.skills ?? []).find((skill) => skill.id === id)
    const entry = await installSkillFromGitHub(this.dir, repoInput)
    const next = (this.state.skills ?? []).filter((skill) => skill.id !== entry.id)
    next.push({ ...entry, enabledFor: existing?.enabledFor ?? entry.enabledFor, addedAt: existing?.addedAt ?? entry.addedAt })
    next.sort((a, b) => a.name.localeCompare(b.name))
    this.state.skills = next
    this.persist()
    return this.getSkills()
  }

  removeSkill(skillId: string): SkillEntry[] {
    const entry = (this.state.skills ?? []).find((skill) => skill.id === skillId)
    if (entry) removeSkillFiles(this.dir, entry)
    this.state.skills = (this.state.skills ?? []).filter((skill) => skill.id !== skillId)
    this.persist()
    return this.getSkills()
  }

  toggleSkillAgent(skillId: string, agent: AgentId): SkillEntry[] {
    const entry = (this.state.skills ?? []).find((skill) => skill.id === skillId)
    if (entry) {
      entry.enabledFor = entry.enabledFor.includes(agent)
        ? entry.enabledFor.filter((id) => id !== agent)
        : AGENT_IDS.filter((id) => id === agent || entry.enabledFor.includes(id))
      this.persist()
    }
    return this.getSkills()
  }

  // -------------------------------------------------------------------------
  // Worktrees and turns

  /** Find a saved turn in any chat, for worktree merge and undo actions. */
  findTurn(turnId: string): { chat: ChatDetail; turn: Turn } | null {
    for (const meta of this.state.chats) {
      const chat = this.getChat(meta.id)
      if (!chat) continue
      const turn = chat.turns.find((item) => item.id === turnId)
      if (turn) return { chat, turn }
    }
    return null
  }

  saveTurnWorktrees(turnId: string, worktrees: TurnWorktree[]): Turn | null {
    const found = this.findTurn(turnId)
    if (!found) return null
    found.turn.worktrees = worktrees
    found.chat.updatedAt = nowIso()
    this.saveChat(found.chat)
    return structuredClone(found.turn)
  }

  // -------------------------------------------------------------------------
  // Logs

  logPath(logId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(logId)) throw new Error('Invalid log id.')
    return path.join(this.logsDir, `${logId}.log`)
  }

  readLog(logId: string): LogResult {
    const file = this.logPath(logId)
    let stat: fs.Stats
    try {
      stat = fs.statSync(file)
    } catch {
      throw new Error('No log was saved for this step.')
    }
    const content = fs.readFileSync(file, 'utf8')
    return { logId, path: file, content, truncated: stat.size >= 748_000 }
  }
}
