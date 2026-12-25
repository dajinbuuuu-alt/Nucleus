import type { AgentId, RouterSettings, TaskRole } from '@shared/types'

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ')
}

export function cleanError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? 'Something went wrong.')
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
}

export function relativeTime(iso: string): string {
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return ''
  const diff = Math.max(0, Date.now() - time)
  const minute = 60_000
  if (diff < minute) return 'just now'
  if (diff < 60 * minute) return `${Math.floor(diff / minute)}m ago`
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))}h ago`
  if (diff < 7 * 24 * 60 * minute) return `${Math.floor(diff / (24 * 60 * minute))}d ago`
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function formatReset(iso?: string): string | undefined {
  if (!iso) return undefined
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return undefined
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (sameDay) return `resets ${time}`
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return `resets ${day}, ${time}`
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return ''
  const seconds = Math.max(0.1, ms / 1000)
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`
  const whole = Math.round(seconds)
  const minutes = Math.floor(whole / 60)
  const rest = whole % 60
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`
}

export function formatBytes(count: number): string {
  if (count < 1024) return `${count} B`
  if (count < 1024 * 1024) return `${(count / 1024).toFixed(1)} KB`
  return `${(count / (1024 * 1024)).toFixed(2)} MB`
}

export function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

export function routerLabel(router: RouterSettings): string {
  const effort = router.kind === 'codex' && router.effort ? ` · ${router.effort}` : ''
  if (router.kind === 'codex') return `Codex · ${router.codexModel || 'default model'}${effort}`
  if (router.kind === 'ollama') return `Ollama · ${router.model || 'no model set'}`
  return `${router.model || 'No model set'} · ${hostOf(router.baseUrl)}`
}

export function boardStatusLabel(status: string): string {
  if (status === 'working') return 'Working'
  if (status === 'blocked') return 'Blocked'
  if (status === 'done') return 'Done'
  return 'Open'
}

export function partyName(id: string): string {
  if (id === 'checker') return 'Local checker'
  if (id === 'router') return 'Router'
  if (id === 'all') return 'All agents'
  return agentName(id as AgentId) || id
}

export function roleLabel(role?: TaskRole): string {
  if (role === 'work') return 'Work'
  if (role === 'review') return 'Review'
  if (role === 'research') return 'Research'
  return 'Task'
}

export function agentName(agent: AgentId): string {
  return {
    codex: 'Codex',
    opencode: 'OpenCode',
    antigravity: 'Antigravity',
    freebuff: 'Freebuff'
  }[agent]
}

export function groupShort(group?: string): string {
  if (!group) return ''
  if (/^gemini/i.test(group)) return 'Gemini'
  if (/claude.*gpt/i.test(group)) return 'Claude & GPT'
  return group.replace(/\s*models?$/i, '')
}

