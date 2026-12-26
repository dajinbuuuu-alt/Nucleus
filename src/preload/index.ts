import { contextBridge, ipcRenderer } from 'electron'
import type {
  AgentCheck,
  AgentId,
  AppState,
  BootstrapData,
  BriefResponse,
  ChatDetail,
  FreebuffPool,
  GitConnectResult,
  GitInfo,
  GitOpResult,
  GitToolsStatus,
  LogResult,
  ModelListInput,
  ModelListResult,
  NucleusBridge,
  Project,
  ProjectNote,
  QuickSettingsInput,
  RunEvent,
  SaveSettingsResult,
  SendInput,
  SendResult,
  SettingsInput,
  SkillEntry,
  Turn,
  WorktreeActionResult
} from '@shared/types'

const api: NucleusBridge = {
  platform: process.platform,
  bootstrap: () => ipcRenderer.invoke('app:bootstrap') as Promise<BootstrapData>,
  checkAgents: () => ipcRenderer.invoke('agents:check') as Promise<AgentCheck[]>,
  checkProjects: () => ipcRenderer.invoke('projects:check') as Promise<Project[]>,
  addProject: () => ipcRenderer.invoke('projects:add') as Promise<Project | null>,
  repointProject: (projectId: string) =>
    ipcRenderer.invoke('projects:repoint', projectId) as Promise<Project | null>,
  connectRepo: (repo: string) => ipcRenderer.invoke('projects:connectRepo', repo) as Promise<GitConnectResult | null>,
  gitTools: () => ipcRenderer.invoke('git:tools') as Promise<GitToolsStatus>,
  gitInfo: (projectId: string) => ipcRenderer.invoke('git:info', projectId) as Promise<GitInfo>,
  gitCreateBranch: (projectId: string, name: string) =>
    ipcRenderer.invoke('git:createBranch', projectId, name) as Promise<GitInfo>,
  gitCommitPush: (projectId: string, message: string) =>
    ipcRenderer.invoke('git:commitPush', projectId, message) as Promise<GitOpResult>,
  listModels: (input: ModelListInput) => ipcRenderer.invoke('models:list', input) as Promise<ModelListResult>,
  createChat: (projectId: string) => ipcRenderer.invoke('chats:create', projectId) as Promise<ChatDetail>,
  getChat: (chatId: string) => ipcRenderer.invoke('chats:get', chatId) as Promise<ChatDetail | null>,
  sendMessage: (input: SendInput) => ipcRenderer.invoke('chats:send', input) as Promise<SendResult>,
  cancelRun: (turnId: string) => ipcRenderer.invoke('runs:cancel', turnId) as Promise<void>,
  saveSettings: (input: SettingsInput) =>
    ipcRenderer.invoke('settings:save', input) as Promise<SaveSettingsResult>,
  setQuickSettings: (input: QuickSettingsInput) =>
    ipcRenderer.invoke('settings:quick', input) as Promise<AppState>,
  freebuffPoolToday: () => ipcRenderer.invoke('pool:freebuffToday') as Promise<FreebuffPool>,
  archiveNotes: (projectId: string, noteIds?: string[]) =>
    ipcRenderer.invoke('notes:archive', projectId, noteIds) as Promise<ProjectNote[]>,
  restoreNote: (projectId: string, noteId: string) =>
    ipcRenderer.invoke('notes:restore', projectId, noteId) as Promise<ProjectNote[]>,
  mergeWorktree: (turnId: string, agent: AgentId) =>
    ipcRenderer.invoke('worktrees:merge', turnId, agent) as Promise<WorktreeActionResult>,
  undoWorktree: (turnId: string, agent: AgentId) =>
    ipcRenderer.invoke('worktrees:undo', turnId, agent) as Promise<WorktreeActionResult>,
  retryPairMerge: (turnId: string) =>
    ipcRenderer.invoke('worktrees:retryPairMerge', turnId) as Promise<WorktreeActionResult>,
  resolveBrief: (turnId: string, response: BriefResponse) =>
    ipcRenderer.invoke('briefs:resolve', turnId, response) as Promise<Turn>,
  holdBrief: (turnId: string, held: boolean) =>
    ipcRenderer.invoke('briefs:hold', turnId, held) as Promise<void>,
  listSkills: () => ipcRenderer.invoke('skills:list') as Promise<SkillEntry[]>,
  addSkill: (repo: string) => ipcRenderer.invoke('skills:add', repo) as Promise<SkillEntry[]>,
  removeSkill: (skillId: string) => ipcRenderer.invoke('skills:remove', skillId) as Promise<SkillEntry[]>,
  toggleSkillAgent: (skillId: string, agent: AgentId) =>
    ipcRenderer.invoke('skills:toggle', skillId, agent) as Promise<SkillEntry[]>,
  getLog: (logId: string) => ipcRenderer.invoke('logs:get', logId) as Promise<LogResult>,
  onRunEvent: (callback: (event: RunEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: RunEvent): void => callback(payload)
    ipcRenderer.on('run:event', listener)
    return () => ipcRenderer.removeListener('run:event', listener)
  }
}

contextBridge.exposeInMainWorld('nucleus', api)
