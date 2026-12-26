import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import {
  AGENT_IDS,
  DEFAULT_SETTINGS,
  enabledAgentsOf,
  type AccessMode,
  type AgentCheck,
  type AgentId,
  type AppSettings,
  type BootstrapData,
  type ChatDetail,
  type ChatMeta,
  type FreebuffPool,
  type GitInfo,
  type GitToolsStatus,
  type Project,
  type ProjectNote,
  type RouterKind,
  type RunEvent,
  type SaveSettingsResult,
  type SettingsInput,
  type Turn,
  type TurnOptions
} from '@shared/types'
import { DEFAULT_TURN_OPTIONS } from '@shared/types'
import { normalizeTurnOptions } from '@shared/runOptions'
import { bridge } from './api'
import { AgentRail } from './AgentRail'
import { ChatPane, type MainViewMode } from './ChatPane'
import { cleanError, cx } from './format'
import { GitDrawer } from './GitDrawer'
import { LogDrawer } from './LogDrawer'
import { NucleusMark } from './NucleusMark'
import { SettingsView } from './SettingsView'
import { Sidebar } from './Sidebar'

interface ActiveRun {
  chatId: string
  turnId: string
}

interface LogTarget {
  logId: string
  label: string
  title: string
  agent?: AgentId
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {
    // Storage can be disabled. Selection will still work for this session.
  }
}

function toMeta(chat: ChatDetail): ChatMeta {
  return {
    id: chat.id,
    projectId: chat.projectId,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt
  }
}

function upsertMeta(list: ChatMeta[], meta: ChatMeta): ChatMeta[] {
  return list.some((item) => item.id === meta.id)
    ? list.map((item) => (item.id === meta.id ? meta : item))
    : [meta, ...list]
}

function upsertTurn(turns: Turn[], turn: Turn): Turn[] {
  return turns.some((item) => item.id === turn.id)
    ? turns.map((item) => (item.id === turn.id ? turn : item))
    : [...turns, turn]
}

export default function App() {
  const [boot, setBoot] = useState<BootstrapData | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [chatMetas, setChatMetas] = useState<ChatMeta[]>([])
  const [chats, setChats] = useState<Record<string, ChatDetail>>({})
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [hasRouterKey, setHasRouterKey] = useState(false)
  const [userDataPath, setUserDataPath] = useState('')
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [selectedChatId, setSelectedChatId] = useState<string | null>(null)
  const [view, setView] = useState<'workspace' | 'settings'>('workspace')
  const [checks, setChecks] = useState<AgentCheck[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [activeRuns, setActiveRuns] = useState<ActiveRun[]>([])
  const [railTurnId, setRailTurnId] = useState<string | null>(null)
  const [accessMode, setAccessMode] = useState<AccessMode>('read-only')
  const [logTarget, setLogTarget] = useState<LogTarget | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [addingProject, setAddingProject] = useState(false)
  const [connectingRepo, setConnectingRepo] = useState(false)
  const [repoFormOpen, setRepoFormOpen] = useState(false)
  const [gitByProject, setGitByProject] = useState<Record<string, GitInfo | undefined>>({})
  const [gitTools, setGitTools] = useState<GitToolsStatus | null>(null)
  const [gitDrawerProjectId, setGitDrawerProjectId] = useState<string | null>(null)
  const [gitLoading, setGitLoading] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<MainViewMode>(() =>
    readStored('nucleus.viewMode') === 'table' ? 'table' : 'thread'
  )
  const [notes, setNotes] = useState<ProjectNote[]>([])
  const [freebuffPool, setFreebuffPool] = useState<FreebuffPool | null>(null)
  const [turnOptions, setTurnOptions] = useState<TurnOptions>(() => {
    const stored = readStored('nucleus.turnOptions')
    if (!stored) return DEFAULT_TURN_OPTIONS
    try {
      return normalizeTurnOptions(JSON.parse(stored))
    } catch {
      return DEFAULT_TURN_OPTIONS
    }
  })

  const chatsRef = useRef(chats)
  chatsRef.current = chats
  const chatMetasRef = useRef(chatMetas)
  chatMetasRef.current = chatMetas
  const loadGitInfo = useCallback(async (projectId: string, showLoading = false): Promise<void> => {
    if (showLoading) setGitLoading(true)
    try {
      const info = await bridge.gitInfo(projectId)
      setGitByProject((previous) => ({ ...previous, [projectId]: info }))
    } catch (error) {
      if (showLoading) setToast(`Could not read Git status: ${cleanError(error)}`)
    } finally {
      if (showLoading) setGitLoading(false)
    }
  }, [])

  const refreshGitTools = useCallback(async (): Promise<void> => {
    try {
      setGitTools(await bridge.gitTools())
    } catch {
      setGitTools(null)
    }
  }, [])

  const refreshPool = useCallback(async (): Promise<void> => {
    try {
      setFreebuffPool(await bridge.freebuffPoolToday())
    } catch {
      setFreebuffPool(null)
    }
  }, [])

  // -------------------------------------------------------------------------
  // Boot and event stream

  useEffect(() => {
    let alive = true
    bridge
      .bootstrap()
      .then((data) => {
        if (!alive) return
        setBoot(data)
        setProjects(data.state.projects)
        setChatMetas(data.state.chats)
        setSettings(data.state.settings)
        setHasRouterKey(data.state.hasRouterKey)
        setUserDataPath(data.userDataPath)
        setNotes(data.state.notes ?? [])
        void refreshPool()

        const storedProject = readStored('nucleus.project')
        const storedChat = readStored('nucleus.chat')
        const project =
          data.state.projects.find((item) => item.id === storedProject) ?? data.state.projects[0] ?? null
        const projectChats = data.state.chats
          .filter((item) => item.projectId === project?.id)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        const chat = projectChats.find((item) => item.id === storedChat) ?? projectChats[0] ?? null
        setSelectedProjectId(project?.id ?? null)
        setSelectedChatId(chat?.id ?? null)
        setRailTurnId(chat ? 'latest' : null)

        for (const item of data.state.projects) {
          if (!item.missing) void loadGitInfo(item.id)
        }
      })
      .catch((error: unknown) => {
        if (alive) setBootError(cleanError(error))
      })
    return () => {
      alive = false
    }
  }, [loadGitInfo, refreshPool])

  useEffect(() => {
    if (!selectedChatId || chatsRef.current[selectedChatId]) return
    let alive = true
    bridge
      .getChat(selectedChatId)
      .then((chat) => {
        if (!alive) return
        if (!chat) {
          setSelectedChatId(null)
          writeStored('nucleus.chat', null)
          return
        }
        setChats((previous) => ({ ...previous, [chat.id]: chat }))
      })
      .catch((error: unknown) => {
        if (alive) setToast(`Could not open the chat: ${cleanError(error)}`)
      })
    return () => {
      alive = false
    }
  }, [selectedChatId])

  useEffect(() => {
    const unsubscribe = bridge.onRunEvent((event: RunEvent) => {
      if (event.type === 'turn') {
        setChats((previous) => {
          const chat = previous[event.chatId]
          if (!chat) return previous
          return {
            ...previous,
            [event.chatId]: { ...chat, turns: upsertTurn(chat.turns, event.turn) }
          }
        })
        return
      }
      if (event.type === 'notes') {
        setNotes((previous) => [
          ...previous.filter((note) => note.projectId !== event.projectId),
          ...event.notes
        ])
        return
      }

      setChatMetas((previous) => upsertMeta(previous, event.chat))
      setChats((previous) => {
        const chat = previous[event.chatId]
        if (!chat) return previous
        return {
          ...previous,
          [event.chatId]: {
            ...chat,
            title: event.chat.title,
            updatedAt: event.chat.updatedAt,
            turns: upsertTurn(chat.turns, event.turn)
          }
        }
      })
      setActiveRuns((previous) => previous.filter((run) => run.turnId !== event.turn.id))
      const projectId = event.chat.projectId
      bridge
        .gitInfo(projectId)
        .then((info) => setGitByProject((previous) => ({ ...previous, [projectId]: info })))
        .catch(() => undefined)
      void refreshPool()
    })
    return unsubscribe
  }, [refreshPool])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 7000)
    return () => window.clearTimeout(timer)
  }, [toast])

  const refreshAgents = useCallback(async (clearTurn = true): Promise<void> => {
    setChecking(true)
    try {
      const result = await bridge.checkAgents()
      setChecks(result)
      if (clearTurn) setRailTurnId(null)
    } catch (error) {
      setToast(`Agent check failed: ${cleanError(error)}`)
    } finally {
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    if (boot) void refreshAgents(false)
  }, [boot, refreshAgents])

  useEffect(() => {
    if (boot) void refreshGitTools()
  }, [boot, refreshGitTools])

  // -------------------------------------------------------------------------
  // Navigation

  const openChat = useCallback(
    (chatId: string): void => {
      const meta = chatMetasRef.current.find((item) => item.id === chatId)
      if (!meta) return
      setSelectedChatId(chatId)
      setSelectedProjectId(meta.projectId)
      setRailTurnId('latest')
      setView('workspace')
      writeStored('nucleus.project', meta.projectId)
      writeStored('nucleus.chat', chatId)
      void loadGitInfo(meta.projectId)
    },
    [loadGitInfo]
  )

  const selectProject = (projectId: string): void => {
    const recent = chatMetas
      .filter((item) => item.projectId === projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
    setSelectedProjectId(projectId)
    setSelectedChatId(recent?.id ?? null)
    setRailTurnId(recent ? 'latest' : null)
    setView('workspace')
    writeStored('nucleus.project', projectId)
    writeStored('nucleus.chat', recent?.id ?? null)
    if (!projects.find((project) => project.id === projectId)?.missing) void loadGitInfo(projectId)
  }

  const handleAddProject = async (): Promise<void> => {
    if (addingProject) return
    setAddingProject(true)
    try {
      const project = await bridge.addProject()
      if (!project) return
      setProjects((previous) => (previous.some((item) => item.id === project.id) ? previous : [...previous, project]))
      setSelectedProjectId(project.id)
      setSelectedChatId(null)
      setRailTurnId(null)
      setView('workspace')
      setGitByProject((previous) => ({ ...previous, [project.id]: { isRepo: false, changedFiles: 0, files: [] } }))
      writeStored('nucleus.project', project.id)
      writeStored('nucleus.chat', null)
      void loadGitInfo(project.id)
    } catch (error) {
      setToast(cleanError(error))
    } finally {
      setAddingProject(false)
    }
  }

  const handleRepointProject = async (projectId: string): Promise<void> => {
    try {
      const updated = await bridge.repointProject(projectId)
      if (!updated) return
      setProjects((previous) => previous.map((item) => (item.id === updated.id ? updated : item)))
      void loadGitInfo(updated.id, gitDrawerProjectId === updated.id)
      setToast(`Folder updated: ${updated.path}`)
    } catch (error) {
      setToast(cleanError(error))
    }
  }

  const handleConnectRepo = async (repo: string): Promise<boolean> => {
    if (connectingRepo) return false
    setConnectingRepo(true)
    try {
      const result = await bridge.connectRepo(repo)
      if (!result) return false
      const project = result.project
      setProjects((previous) => {
        const exists = previous.some((item) => item.id === project.id)
        return exists ? previous.map((item) => (item.id === project.id ? project : item)) : [...previous, project]
      })
      setSelectedProjectId(project.id)
      setSelectedChatId(null)
      setRailTurnId(null)
      setView('workspace')
      setRepoFormOpen(false)
      writeStored('nucleus.project', project.id)
      writeStored('nucleus.chat', null)
      setToast(result.message)
      void loadGitInfo(project.id)
      return true
    } catch (error) {
      setToast(cleanError(error))
      return false
    } finally {
      setConnectingRepo(false)
    }
  }

  const handleNewChat = async (projectId: string): Promise<void> => {
    try {
      const chat = await bridge.createChat(projectId)
      setChats((previous) => ({ ...previous, [chat.id]: chat }))
      setChatMetas((previous) => upsertMeta(previous, toMeta(chat)))
      setSelectedProjectId(projectId)
      setSelectedChatId(chat.id)
      setRailTurnId(null)
      setAccessMode('read-only')
      setView('workspace')
      setLogTarget(null)
      writeStored('nucleus.project', projectId)
      writeStored('nucleus.chat', chat.id)
    } catch (error) {
      setToast(cleanError(error))
    }
  }

  const openSettings = (): void => {
    setSettingsError(null)
    setLogTarget(null)
    setView('settings')
    void refreshGitTools()
  }

  const handleViewModeChange = (mode: MainViewMode): void => {
    setViewMode(mode)
    writeStored('nucleus.viewMode', mode)
    if (mode === 'table') void refreshPool()
  }

  const replaceProjectNotes = (projectId: string, list: ProjectNote[]): void => {
    setNotes((previous) => [...previous.filter((note) => note.projectId !== projectId), ...list])
  }

  const handleArchiveNotes = async (noteIds?: string[]): Promise<void> => {
    if (!selectedProjectId) return
    try {
      replaceProjectNotes(selectedProjectId, await bridge.archiveNotes(selectedProjectId, noteIds))
    } catch (error) {
      setToast(cleanError(error))
    }
  }

  const handleRestoreNote = async (noteId: string): Promise<void> => {
    if (!selectedProjectId) return
    try {
      replaceProjectNotes(selectedProjectId, await bridge.restoreNote(selectedProjectId, noteId))
    } catch (error) {
      setToast(cleanError(error))
    }
  }

  const handleTaskCapChange = async (hours: number): Promise<void> => {
    try {
      const state = await bridge.setQuickSettings({ taskHourCap: hours })
      setSettings(state.settings)
    } catch (error) {
      setToast(cleanError(error))
    }
  }

  const handleTurnOptionsChange = (next: TurnOptions): void => {
    const clean = normalizeTurnOptions(next)
    setTurnOptions(clean)
    writeStored('nucleus.turnOptions', JSON.stringify(clean))
  }

  const handleTurnUpdated = (updated: Turn): void => {
    setChats((previous) => {
      let changed = false
      const next: Record<string, ChatDetail> = {}
      for (const [id, chat] of Object.entries(previous)) {
        if (chat.turns.some((turn) => turn.id === updated.id)) {
          next[id] = { ...chat, turns: upsertTurn(chat.turns, updated) }
          changed = true
        } else {
          next[id] = chat
        }
      }
      return changed ? next : previous
    })
  }

  // -------------------------------------------------------------------------
  // Runs

  const handleSend = async (text: string, options: TurnOptions): Promise<boolean> => {
    if (!selectedProjectId) return false
    setToast(null)
    try {
      let chatId = selectedChatId
      if (!chatId) {
        const created = await bridge.createChat(selectedProjectId)
        chatId = created.id
        setChats((previous) => ({ ...previous, [created.id]: created }))
        setChatMetas((previous) => {
          const next = upsertMeta(previous, toMeta(created))
          chatMetasRef.current = next
          return next
        })
        setSelectedChatId(created.id)
        writeStored('nucleus.chat', created.id)
      }
      const result = await bridge.sendMessage({ chatId, message: text, accessMode, options })
      setActiveRuns((previous) =>
        previous.some((run) => run.turnId === result.turnId)
          ? previous
          : [...previous, { chatId: result.chatId, turnId: result.turnId }]
      )
      setRailTurnId(result.turnId)
      return true
    } catch (error) {
      setToast(cleanError(error))
      return false
    }
  }

  const handleStop = async (turnId: string): Promise<void> => {
    try {
      await bridge.cancelRun(turnId)
    } catch (error) {
      setToast(cleanError(error))
    }
  }

  // -------------------------------------------------------------------------
  // Git drawer

  const openGit = (): void => {
    if (!selectedProjectId) return
    setGitDrawerProjectId(selectedProjectId)
    void loadGitInfo(selectedProjectId, true)
  }

  const handleCreateBranch = async (name: string): Promise<boolean> => {
    const projectId = gitDrawerProjectId
    if (!projectId) return false
    try {
      const info = await bridge.gitCreateBranch(projectId, name)
      setGitByProject((previous) => ({ ...previous, [projectId]: info }))
      return true
    } catch (error) {
      setToast(cleanError(error))
      return false
    }
  }

  const handleCommitPush = async (message: string): Promise<{ ok: boolean; message?: string }> => {
    const projectId = gitDrawerProjectId
    if (!projectId) return { ok: false, message: 'No project is selected.' }
    try {
      const result = await bridge.gitCommitPush(projectId, message)
      setGitByProject((previous) => ({ ...previous, [projectId]: result.info }))
      return { ok: true, message: result.message }
    } catch (error) {
      return { ok: false, message: cleanError(error) }
    }
  }

  // -------------------------------------------------------------------------
  // Settings

  const handleToggleAgent = async (agent: AgentId): Promise<void> => {
    const current = enabledAgentsOf(settings)
    const next = AGENT_IDS.filter((id) => (id === agent ? !current.includes(id) : current.includes(id)))
    const previous = settings
    setSettings({ ...settings, enabledAgents: next })
    try {
      const state = await bridge.setQuickSettings({ enabledAgents: next })
      setSettings(state.settings)
      setHasRouterKey(state.hasRouterKey)
    } catch (error) {
      setSettings(previous)
      setToast(cleanError(error))
    }
  }

  const handleRouterKindChange = async (kind: RouterKind): Promise<void> => {
    const previous = settings
    setSettings({ ...settings, router: { ...settings.router, kind } })
    try {
      const state = await bridge.setQuickSettings({ routerKind: kind })
      setSettings(state.settings)
    } catch (error) {
      setSettings(previous)
      setToast(cleanError(error))
    }
  }

  const handleSaveSettings = async (input: SettingsInput): Promise<boolean> => {
    setSavingSettings(true)
    setSettingsError(null)
    try {
      const result: SaveSettingsResult = await bridge.saveSettings(input)
      setSettings(result.state.settings)
      setHasRouterKey(result.state.hasRouterKey)
      setChecks(result.checks)
      setRailTurnId(null)
      setView('workspace')
      void refreshGitTools()
      return true
    } catch (error) {
      setSettingsError(cleanError(error))
      return false
    } finally {
      setSavingSettings(false)
    }
  }

  // -------------------------------------------------------------------------
  // Derived view data

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId]
  )
  const selectedChat = selectedChatId ? chats[selectedChatId] : null
  const activeRunForChat = useMemo(
    () => (selectedChatId ? (activeRuns.find((run) => run.chatId === selectedChatId) ?? null) : null),
    [activeRuns, selectedChatId]
  )
  const folderBusyRun = useMemo(() => {
    if (!selectedProjectId) return null
    return (
      activeRuns.find((run) => {
        if (run.chatId === selectedChatId) return false
        const meta = chatMetas.find((item) => item.id === run.chatId)
        return meta?.projectId === selectedProjectId
      }) ?? null
    )
  }, [activeRuns, chatMetas, selectedChatId, selectedProjectId])

  const activeTurn = useMemo(() => {
    if (!activeRunForChat) return null
    const chat = chats[activeRunForChat.chatId]
    return chat?.turns.find((turn) => turn.id === activeRunForChat.turnId) ?? null
  }, [activeRunForChat, chats])

  let railTurn: Turn | null = null
  if (activeRunForChat) railTurn = activeTurn
  else if (railTurnId === 'latest') railTurn = selectedChat?.turns.at(-1) ?? null
  else if (railTurnId) railTurn = selectedChat?.turns.find((turn) => turn.id === railTurnId) ?? null
  const projectNotes = useMemo(
    () => (selectedProjectId ? notes.filter((note) => note.projectId === selectedProjectId) : []),
    [notes, selectedProjectId]
  )
  const railTurnLabel = activeRunForChat ? 'Current run' : railTurn ? 'Last run' : 'Live checks'
  const activeRunChatIds = activeRuns.map((run) => run.chatId)
  const otherRuns = activeRuns.filter((run) => view === 'settings' || run.chatId !== selectedChatId)

  const runPlace = (run: ActiveRun): string => {
    const meta = chatMetas.find((item) => item.id === run.chatId)
    const project = meta ? projects.find((item) => item.id === meta.projectId) : undefined
    return project ? project.name : 'workspace'
  }

  const openLog = (logId: string, label: string, title: string, agent?: AgentId): void => {
    setLogTarget({ logId, label, title, agent })
  }

  // -------------------------------------------------------------------------
  // Render

  if (bootError) {
    return (
      <div className="splash">
        <NucleusMark size={40} />
        <h1>Nucleus could not start.</h1>
        <p>{bootError}</p>
      </div>
    )
  }

  if (!boot) {
    return (
      <div className="splash">
        <NucleusMark size={40} />
        <span className="splash-label">Starting Nucleus</span>
      </div>
    )
  }

  const crumb =
    view === 'settings'
      ? 'Settings'
      : selectedProject
        ? `${selectedProject.name}${selectedChat && selectedChat.turns.length > 0 ? ` / ${selectedChat.title}` : ''}`
        : 'Workspace'

  const gitDrawerProject = gitDrawerProjectId
    ? (projects.find((project) => project.id === gitDrawerProjectId) ?? null)
    : null

  return (
    <div className={cx('app', bridge.isDemo && 'is-demo')}>
      <header className="topbar">
        <div className="topbar-brand">
          <NucleusMark size={19} />
          <span className="wordmark">NUCLEUS</span>
        </div>
        <div className="topbar-crumb" title={crumb}>
          {crumb}
        </div>
        <div className="topbar-right">
          {bridge.isDemo ? <span className="demo-badge">Sample data</span> : null}
          {otherRuns.map((run) => (
            <button
              key={run.turnId}
              type="button"
              className="topbar-run-btn"
              onClick={() => openChat(run.chatId)}
              title={`Open the active run in ${runPlace(run)}`}
            >
              <span className="live-dot" aria-hidden="true" />
              {otherRuns.length === 1 ? 'Open active run' : 'Active run'}
              <span className="topbar-run-where">· {runPlace(run)}</span>
            </button>
          ))}
        </div>
      </header>

      <div className={cx('app-body', view === 'settings' && 'settings-open')}>
        <Sidebar
          projects={projects}
          chats={chatMetas}
          gitByProject={gitByProject}
          selectedProjectId={selectedProjectId}
          selectedChatId={selectedChatId}
          activeRunChatIds={activeRunChatIds}
          view={view}
          addingProject={addingProject}
          connectingRepo={connectingRepo}
          repoFormOpen={repoFormOpen}
          onSelectProject={selectProject}
          onSelectChat={openChat}
          onNewChat={(projectId) => void handleNewChat(projectId)}
          onAddProject={() => void handleAddProject()}
          onRepointProject={(projectId) => void handleRepointProject(projectId)}
          onToggleRepoForm={setRepoFormOpen}
          onConnectRepo={handleConnectRepo}
          onOpenSettings={openSettings}
        />

        {view === 'settings' ? (
          <SettingsView
            settings={settings}
            hasRouterKey={hasRouterKey}
            checks={checks}
            checking={checking}
            userDataPath={userDataPath}
            saving={savingSettings}
            error={settingsError}
            projects={projects}
            gitTools={gitTools}
            addingProject={addingProject}
            onBack={() => {
              setSettingsError(null)
              setView('workspace')
            }}
            onSave={handleSaveSettings}
            onRefresh={() => void refreshAgents(true)}
            onAddProject={() => void handleAddProject()}
            onRepointProject={(projectId) => void handleRepointProject(projectId)}
          />
        ) : (
          <>
            <ChatPane
              project={selectedProject}
              chat={selectedChatId ? chats[selectedChatId] : null}
              activeRun={activeRunForChat}
              folderBusyRun={folderBusyRun}
              gitInfo={selectedProject ? (gitByProject[selectedProject.id] ?? null) : null}
              settings={settings}
              hasRouterKey={hasRouterKey}
              checks={checks}
              accessMode={accessMode}
              options={turnOptions}
              addingProject={addingProject}
              viewMode={viewMode}
              notes={projectNotes}
              pool={freebuffPool}
              isDemo={Boolean(bridge.isDemo)}
              onViewModeChange={handleViewModeChange}
              onTaskCapChange={(hours) => void handleTaskCapChange(hours)}
              onRefreshPool={() => void refreshPool()}
              onArchiveNotes={(noteIds) => void handleArchiveNotes(noteIds)}
              onRestoreNote={(noteId) => void handleRestoreNote(noteId)}
              onTurnUpdated={handleTurnUpdated}
              onOptionsChange={handleTurnOptionsChange}
              onAccessModeChange={setAccessMode}
              onToggleAgent={(agent) => void handleToggleAgent(agent)}
              onRouterKindChange={(kind) => void handleRouterKindChange(kind)}
              onOpenSettings={openSettings}
              onSend={handleSend}
              onStop={(turnId) => void handleStop(turnId)}
              onOpenLog={openLog}
              onAddProject={() => void handleAddProject()}
              onOpenConnectRepo={() => setRepoFormOpen(true)}
              onRepointProject={(projectId) => void handleRepointProject(projectId)}
              onOpenGit={openGit}
            />
            <AgentRail
              checks={checks}
              checking={checking}
              turn={railTurn}
              turnLabel={railTurnLabel}
              enabledAgents={enabledAgentsOf(settings)}
              onRefresh={() => void refreshAgents(true)}
              onOpenLog={openLog}
            />
          </>
        )}
      </div>

      {gitDrawerProject ? (
        <GitDrawer
          project={gitDrawerProject}
          info={gitByProject[gitDrawerProject.id] ?? null}
          loading={gitLoading && gitDrawerProjectId === selectedProjectId}
          onClose={() => setGitDrawerProjectId(null)}
          onRefresh={() => loadGitInfo(gitDrawerProject.id, true)}
          onCreateBranch={handleCreateBranch}
          onCommitPush={handleCommitPush}
        />
      ) : null}

      {logTarget ? (
        <LogDrawer
          logId={logTarget.logId}
          label={logTarget.label}
          title={logTarget.title}
          agent={logTarget.agent}
          onClose={() => setLogTarget(null)}
        />
      ) : null}

      {toast ? (
        <div className="toast" role="alert">
          <span>{toast}</span>
          <button type="button" className="toast-close" onClick={() => setToast(null)} aria-label="Dismiss message">
            <X size={14} strokeWidth={1.8} />
          </button>
        </div>
      ) : null}
    </div>
  )
}
