import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron'
import {
  AGENT_IDS,
  AGENT_META,
  DEFAULT_REVIEWER,
  DEFAULT_ROUTER,
  LOCAL_CHECKER_BASE_URL,
  OLLAMA_BASE_URL,
  type AgentId,
  type AppState,
  type BootstrapData,
  type BriefResponse,
  type ChatDetail,
  type CheckerSettings,
  type GitConnectResult,
  type GitInfo,
  type GitOpResult,
  type GitToolsStatus,
  type LogResult,
  type ModelListInput,
  type ModelListResult,
  type Project,
  type QuickSettingsInput,
  type ReviewerSettings,
  type RouterSettings,
  type RunEvent,
  type SaveSettingsResult,
  type SendInput,
  type SendResult,
  type SettingsInput,
  type SkillEntry,
  type Turn,
  type WorktreeActionResult
} from '@shared/types'
import { ensureProjectRepo } from './autoGit'
import { checkAllAgents } from './detect'
import { commitAndPush, connectRepo, createBranch, gitInfo, gitToolsStatus, parseRepoInput } from './git'
import { listModelsFor } from './models'
import { Runner } from './orchestrator'
import { freebuffPoolToday } from './pool'
import { Store } from './store'
import { MergeConflictError, mergeWorktree, mergeWorktreesForPair, undoWorktree } from './worktrees'

app.setName('Nucleus')
app.setAppUserModelId('dev.dajin.nucleus')

let mainWindow: BrowserWindow | null = null
let store: Store
let runner: Runner

function emit(event: RunEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('run:event', event)
  }
}

function registerIpc(): void {
  ipcMain.handle('app:bootstrap', (): BootstrapData => {
    return { state: store.getState(), platform: process.platform, userDataPath: store.dir }
  })

  ipcMain.handle('agents:check', () => checkAllAgents(store.getSettings()))

  ipcMain.handle('projects:check', (): Project[] => store.getState().projects)

  const pickFolder = async (title: string, buttonLabel: string): Promise<string | null> => {
    const options: Electron.OpenDialogOptions = {
      title,
      buttonLabel,
      properties: ['openDirectory', 'createDirectory']
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  }

  /** Make a newly connected plain folder a git repo when the setting is on. Never pushes or changes remotes. */
  const applyAutoGit = async (project: Project): Promise<Project> => {
    if (project.remote) return project
    const result = await ensureProjectRepo(project.path, { enabled: store.getSettings().autoGitInit !== false })
    if (result.status === 'created' || result.status === 'failed') {
      return store.setProjectGitSetup(project.id, result.status, result.note) ?? project
    }
    return store.setProjectGitSetup(project.id, result.status, '') ?? project
  }

  ipcMain.handle('projects:add', async (): Promise<Project | null> => {
    const folder = await pickFolder('Connect a project folder', 'Connect folder')
    if (!folder) return null
    return applyAutoGit(store.addProject(folder))
  })

  ipcMain.handle('projects:repoint', async (_event, projectId: unknown): Promise<Project | null> => {
    if (typeof projectId !== 'string') throw new Error('Invalid project.')
    const project = store.getProject(projectId)
    if (!project) throw new Error('Project not found.')
    const folder = await pickFolder(`Locate the folder for ${project.name}`, 'Use this folder')
    if (!folder) return null
    return applyAutoGit(store.repointProject(projectId, folder))
  })

  ipcMain.handle('projects:connectRepo', async (_event, repoInput: unknown): Promise<GitConnectResult | null> => {
    if (typeof repoInput !== 'string') throw new Error('Paste a GitHub link first.')
    const ref = parseRepoInput(repoInput)
    if (!ref) throw new Error('Paste a GitHub link like owner/repo or https://github.com/owner/repo.')
    const parent = await pickFolder(`Choose where to clone ${ref.fullName}`, 'Clone here')
    if (!parent) return null
    const cloned = await connectRepo(ref.fullName, parent)
    const project = store.addProject(cloned.path, cloned.remote)
    return { project, message: `Cloned ${cloned.remote} into ${cloned.path}` }
  })

  ipcMain.handle('git:tools', (): Promise<GitToolsStatus> => gitToolsStatus())

  ipcMain.handle('git:info', (_event, projectId: unknown): Promise<GitInfo> => {
    if (typeof projectId !== 'string') throw new Error('Invalid project.')
    const project = store.getProject(projectId)
    if (!project) throw new Error('Project not found.')
    return gitInfo(project.path)
  })

  ipcMain.handle('git:createBranch', (_event, projectId: unknown, name: unknown): Promise<GitInfo> => {
    if (typeof projectId !== 'string' || typeof name !== 'string') throw new Error('Invalid branch request.')
    const project = store.getProject(projectId)
    if (!project) throw new Error('Project not found.')
    return createBranch(project.path, name)
  })

  ipcMain.handle('git:commitPush', (_event, projectId: unknown, message: unknown): Promise<GitOpResult> => {
    if (typeof projectId !== 'string' || typeof message !== 'string') throw new Error('Invalid commit request.')
    const project = store.getProject(projectId)
    if (!project) throw new Error('Project not found.')
    return commitAndPush(project.path, message)
  })

  ipcMain.handle('models:list', (_event, input: unknown): Promise<ModelListResult> => {
    if (!input || typeof input !== 'object') throw new Error('Invalid model list request.')
    const value = input as Partial<ModelListInput>
    const kind = value.kind
    const valid =
      kind === 'router' ||
      kind === 'checker' ||
      kind === 'ollama' ||
      kind === 'openai-compatible' ||
      (typeof kind === 'string' && (AGENT_IDS as readonly string[]).includes(kind))
    if (!valid) throw new Error('Unknown model list request.')
    return listModelsFor(
      {
        kind: kind as ModelListInput['kind'],
        baseUrl: typeof value.baseUrl === 'string' ? value.baseUrl : undefined,
        apiKey: typeof value.apiKey === 'string' ? value.apiKey : undefined
      },
      store.getSettings(),
      store.getSecret()
    )
  })

  ipcMain.handle('chats:create', (_event, projectId: unknown): ChatDetail => {
    if (typeof projectId !== 'string') throw new Error('Invalid project.')
    return store.createChat(projectId)
  })

  ipcMain.handle('chats:get', (_event, chatId: unknown): ChatDetail | null => {
    if (typeof chatId !== 'string') throw new Error('Invalid chat.')
    const chat = store.getChat(chatId)
    if (!chat) return null
    const active = runner.activeTurnFor(chatId)
    if (active) {
      const index = chat.turns.findIndex((turn) => turn.id === active.id)
      if (index >= 0) chat.turns[index] = active
      else chat.turns.push(active)
    }
    return chat
  })

  ipcMain.handle('chats:send', (_event, input: unknown): SendResult => {
    if (!input || typeof input !== 'object') throw new Error('Invalid message.')
    const value = input as Partial<SendInput>
    if (typeof value.chatId !== 'string' || typeof value.message !== 'string') throw new Error('Invalid message.')
    if (value.accessMode !== 'read-only' && value.accessMode !== 'edit') throw new Error('Invalid access mode.')
    return runner.start({
      chatId: value.chatId,
      message: value.message,
      accessMode: value.accessMode,
      options: value.options
    })
  })

  ipcMain.handle('runs:cancel', (_event, turnId: unknown): void => {
    if (typeof turnId === 'string') runner.cancel(turnId)
  })

  ipcMain.handle('settings:save', async (_event, input: unknown): Promise<SaveSettingsResult> => {
    if (!input || typeof input !== 'object') throw new Error('Invalid settings.')
    const value = input as Partial<SettingsInput>
    const rawRouter = (value.router ?? {}) as Partial<RouterSettings>
    const kind: RouterSettings['kind'] =
      rawRouter.kind === 'openai-compatible' || rawRouter.kind === 'ollama' ? rawRouter.kind : 'codex'
    const router: RouterSettings = {
      kind,
      codexModel: typeof rawRouter.codexModel === 'string' ? rawRouter.codexModel.trim().slice(0, 200) : '',
      baseUrl:
        typeof rawRouter.baseUrl === 'string' && rawRouter.baseUrl.trim()
          ? rawRouter.baseUrl.trim().slice(0, 500)
          : kind === 'ollama'
            ? OLLAMA_BASE_URL
            : DEFAULT_ROUTER.baseUrl,
      model: typeof rawRouter.model === 'string' ? rawRouter.model.trim().slice(0, 200) : '',
      effort: typeof rawRouter.effort === 'string' ? rawRouter.effort.trim().slice(0, 32) : ''
    }
    if (kind === 'openai-compatible' || kind === 'ollama') {
      if (!router.model) {
        throw new Error(
          kind === 'ollama'
            ? 'Choose an Ollama model or type its name before saving.'
            : 'Enter a model name for the OpenAI-compatible router.'
        )
      }
      let url: URL
      try {
        url = new URL(router.baseUrl)
      } catch {
        throw new Error('Enter a valid router base URL, for example http://localhost:11434 or http://127.0.0.1:11434/v1.')
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new Error('The router base URL must start with http:// or https://.')
      }
    }
    const paths: Partial<Record<AgentId, string>> = {}
    if (value.agentPaths && typeof value.agentPaths === 'object') {
      for (const id of AGENT_IDS) {
        const raw = (value.agentPaths as Record<string, unknown>)[id]
        if (typeof raw === 'string' && raw.trim()) paths[id] = raw.trim().slice(0, 500)
      }
    }
    const textMap = (raw: unknown): Partial<Record<AgentId, string>> => {
      const result: Partial<Record<AgentId, string>> = {}
      if (!raw || typeof raw !== 'object') return result
      const record = raw as Record<string, unknown>
      for (const id of AGENT_IDS) {
        const item = record[id]
        if (typeof item === 'string' && item.trim()) result[id] = item.trim().slice(0, 200)
      }
      return result
    }
    const rawReviewer = (value.reviewer ?? {}) as Partial<ReviewerSettings>
    const reviewer: ReviewerSettings = {
      agent: AGENT_IDS.find((id) => id === rawReviewer.agent) ?? DEFAULT_REVIEWER.agent,
      model: typeof rawReviewer.model === 'string' ? rawReviewer.model.trim().slice(0, 200) : '',
      effort: typeof rawReviewer.effort === 'string' ? rawReviewer.effort.trim().slice(0, 32) : ''
    }
    const rawChecker = (value.checker ?? {}) as Partial<CheckerSettings>
    const checkerBaseUrl =
      typeof rawChecker.baseUrl === 'string' && rawChecker.baseUrl.trim()
        ? rawChecker.baseUrl.trim().slice(0, 500)
        : LOCAL_CHECKER_BASE_URL
    try {
      const url = new URL(checkerBaseUrl)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol')
    } catch {
      throw new Error('Enter a valid Ollama base URL for the local checker, for example http://localhost:11434.')
    }
    const checker: CheckerSettings = {
      enabled: rawChecker.enabled !== false,
      baseUrl: checkerBaseUrl,
      model: typeof rawChecker.model === 'string' ? rawChecker.model.trim().slice(0, 200) : ''
    }
    if (value.clearApiKey === true) store.clearSecret()
    if (typeof value.apiKey === 'string' && value.apiKey.trim()) store.setSecret(value.apiKey.trim())
    const taskHourCap =
      typeof value.taskHourCap === 'number' && Number.isFinite(value.taskHourCap) && value.taskHourCap >= 0
        ? value.taskHourCap
        : store.getSettings().taskHourCap
    const autoGitInit =
      typeof value.autoGitInit === 'boolean' ? value.autoGitInit : store.getSettings().autoGitInit !== false
    store.saveSettings({
      router,
      agentPaths: paths,
      models: textMap(value.models),
      efforts: textMap(value.efforts),
      reviewer,
      checker,
      taskHourCap,
      autoGitInit
    })
    const checks = await checkAllAgents(store.getSettings())
    return { state: store.getState(), checks }
  })

  ipcMain.handle('settings:quick', (_event, input: unknown): AppState => {
    if (!input || typeof input !== 'object') throw new Error('Invalid settings.')
    const value = input as QuickSettingsInput
    let state: AppState | null = null
    if (Array.isArray(value.enabledAgents)) {
      const selected = AGENT_IDS.filter((id) => value.enabledAgents!.includes(id))
      state = store.setEnabledAgents(selected)
    }
    if (value.routerKind === 'codex' || value.routerKind === 'openai-compatible' || value.routerKind === 'ollama') {
      state = store.setRouterKind(value.routerKind)
    }
    if (typeof value.taskHourCap === 'number' && Number.isFinite(value.taskHourCap) && value.taskHourCap >= 0) {
      state = store.setTaskHourCap(value.taskHourCap)
    }
    return state ?? store.getState()
  })

  ipcMain.handle('pool:freebuffToday', () => freebuffPoolToday(store))

  ipcMain.handle('notes:archive', (_event, projectId: unknown, noteIds: unknown) => {
    if (typeof projectId !== 'string') throw new Error('Invalid project.')
    if (!store.getProject(projectId)) throw new Error('Project not found.')
    const ids = Array.isArray(noteIds) ? noteIds.filter((id): id is string => typeof id === 'string') : undefined
    return store.archiveNotes(projectId, ids)
  })

  ipcMain.handle('notes:restore', (_event, projectId: unknown, noteId: unknown) => {
    if (typeof projectId !== 'string' || typeof noteId !== 'string') throw new Error('Invalid note.')
    if (!store.getProject(projectId)) throw new Error('Project not found.')
    return store.restoreNote(projectId, noteId)
  })

  ipcMain.handle('worktrees:merge', async (_event, turnId: unknown, agent: unknown): Promise<WorktreeActionResult> => {
    if (typeof turnId !== 'string' || typeof agent !== 'string') throw new Error('Invalid worktree request.')
    if (!(AGENT_IDS as readonly string[]).includes(agent)) throw new Error('Unknown agent.')
    const found = store.findTurn(turnId)
    if (!found) throw new Error('Turn not found.')
    const project = store.getProject(found.chat.projectId)
    if (!project) throw new Error('Project not found.')
    const tree = found.turn.worktrees?.find((item) => item.agent === agent)
    if (!tree) throw new Error('This turn has no worktree branch for that agent.')
    const updated = await mergeWorktree(project.path, tree)
    const list = (found.turn.worktrees ?? []).map((item) => (item.agent === agent ? updated : item))
    const turn = store.saveTurnWorktrees(turnId, list)
    if (!turn) throw new Error('Turn not found.')
    return { turn, message: updated.note ?? `Merged ${updated.branch}.` }
  })

  ipcMain.handle('worktrees:undo', async (_event, turnId: unknown, agent: unknown): Promise<WorktreeActionResult> => {
    if (typeof turnId !== 'string' || typeof agent !== 'string') throw new Error('Invalid worktree request.')
    if (!(AGENT_IDS as readonly string[]).includes(agent)) throw new Error('Unknown agent.')
    const found = store.findTurn(turnId)
    if (!found) throw new Error('Turn not found.')
    const tree = found.turn.worktrees?.find((item) => item.agent === agent)
    if (!tree) throw new Error('This turn has no worktree branch for that agent.')
    const updated = await undoWorktree(tree)
    const list = (found.turn.worktrees ?? []).map((item) => (item.agent === agent ? updated : item))
    found.turn.worktrees = list
    if (found.turn.pair && (found.turn.pair.state === 'conflict' || found.turn.pair.state === 'incomplete')) {
      found.turn.pair = {
        ...found.turn.pair,
        state: 'undone',
        conflictFiles: undefined,
        conflictMessage: undefined,
        reason: `Rolled back ${AGENT_META[agent as AgentId].name}'s turn. The pair conflict is cleared.`
      }
    }
    found.chat.updatedAt = new Date().toISOString()
    store.saveChat(found.chat)
    return { turn: structuredClone(found.turn), message: updated.note ?? `Rolled back ${updated.branch}.` }
  })

  ipcMain.handle('worktrees:retryPairMerge', async (_event, turnId: unknown): Promise<WorktreeActionResult> => {
    if (typeof turnId !== 'string' || !turnId) throw new Error('Invalid worktree request.')
    const found = store.findTurn(turnId)
    if (!found) throw new Error('Turn not found.')
    const project = store.getProject(found.chat.projectId)
    if (!project) throw new Error('Project not found.')
    const pair = found.turn.pair
    if (!pair?.mainAgent || !pair?.partner) throw new Error('This turn has no paired branches to merge.')
    const agents = [pair.mainAgent, pair.partner]
    const trees = (found.turn.worktrees ?? []).filter(
      (tree) => agents.includes(tree.agent) && tree.state === 'done' && !tree.mergedIntoProject
    )
    if (trees.length === 0) throw new Error('There are no finished paired branches left to merge.')
    try {
      const merged = await mergeWorktreesForPair(project.path, trees)
      const list = (found.turn.worktrees ?? []).map(
        (tree) => merged.find((item) => item.agent === tree.agent && item.branch === tree.branch) ?? tree
      )
      const branches = merged.map((tree) => tree.branch)
      const note = `Retried and merged ${branches.join(' and ')} into the project branch with no conflict.`
      found.turn.worktrees = list
      found.turn.pair = {
        ...pair,
        state: 'merged',
        mergedBranches: branches,
        mergedNote: note,
        conflictFiles: undefined,
        conflictMessage: undefined,
        reason: undefined
      }
      found.chat.updatedAt = new Date().toISOString()
      store.saveChat(found.chat)
      return { turn: structuredClone(found.turn), message: note }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof MergeConflictError) {
        found.turn.pair = {
          ...pair,
          state: 'conflict',
          conflictFiles: error.files,
          conflictMessage: message
        }
        found.chat.updatedAt = new Date().toISOString()
        store.saveChat(found.chat)
      }
      throw error
    }
  })

  ipcMain.handle('briefs:resolve', (_event, turnId: unknown, response: unknown): Turn => {
    if (typeof turnId !== 'string' || !turnId) throw new Error('Invalid run.')
    if (!response || typeof response !== 'object') throw new Error('Invalid brief response.')
    const value = response as Partial<BriefResponse>
    const action = value.action
    if (action !== 'run' && action !== 'edit' && action !== 'answer') throw new Error('Unknown brief action.')
    let brief: BriefResponse['brief']
    if (action === 'edit') {
      if (!value.brief || typeof value.brief !== 'object') throw new Error('The edited brief is missing.')
      const raw = value.brief as unknown as Record<string, unknown>
      brief = {
        whatYouWant: typeof raw.whatYouWant === 'string' ? raw.whatYouWant.trim().slice(0, 200) : '',
        requirements: Array.isArray(raw.requirements)
          ? raw.requirements.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 220))
          : [],
        doneLooksLike: typeof raw.doneLooksLike === 'string' ? raw.doneLooksLike.trim().slice(0, 220) : '',
        assumptions: Array.isArray(raw.assumptions)
          ? raw.assumptions.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 220))
          : []
      }
    }
    const answer = typeof value.answer === 'string' ? value.answer.trim().slice(0, 600) : undefined
    return runner.resolveBrief(turnId, { action, brief, answer })
  })

  // Hold the auto-start while Dajin edits the brief. Release restarts the short wait.
  ipcMain.handle('briefs:hold', (_event, turnId: unknown, held: unknown): void => {
    if (typeof turnId !== 'string' || !turnId) throw new Error('Invalid run.')
    runner.holdBrief(turnId, Boolean(held))
  })

  ipcMain.handle('skills:list', (): SkillEntry[] => store.getSkills())

  ipcMain.handle('skills:add', async (_event, repo: unknown): Promise<SkillEntry[]> => {
    if (typeof repo !== 'string' || !repo.trim()) throw new Error('Paste a GitHub link of a skill first.')
    return store.addSkill(repo.trim())
  })

  ipcMain.handle('skills:remove', (_event, skillId: unknown): SkillEntry[] => {
    if (typeof skillId !== 'string' || !skillId) throw new Error('Invalid skill.')
    return store.removeSkill(skillId)
  })

  ipcMain.handle('skills:toggle', (_event, skillId: unknown, agent: unknown): SkillEntry[] => {
    if (typeof skillId !== 'string' || !skillId) throw new Error('Invalid skill.')
    if (typeof agent !== 'string' || !(AGENT_IDS as readonly string[]).includes(agent)) {
      throw new Error('Unknown agent.')
    }
    return store.toggleSkillAgent(skillId, agent as AgentId)
  })

  ipcMain.handle('logs:get', (_event, logId: unknown): LogResult => {
    if (typeof logId !== 'string') throw new Error('Invalid log id.')
    return store.readLog(logId)
  })
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: 'Nucleus',
    backgroundColor: '#0d0f0e',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0d0f0e',
      symbolColor: '#c8cbc2',
      height: 40
    },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    runner?.cancelAll()
    mainWindow = null
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL()
    if (current && url !== current) event.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    store = new Store(app.getPath('userData'))
    runner = new Runner(store, emit)
    registerIpc()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('before-quit', () => {
  runner?.cancelAll()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
