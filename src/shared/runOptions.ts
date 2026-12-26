import {
  AGENT_IDS,
  DEFAULT_TURN_OPTIONS,
  type AgentId,
  type AppSettings,
  type ProviderChoice,
  type TurnOptions
} from './types'

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function cleanNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Clean turn options from the chat before they are saved on a turn. */
export function normalizeTurnOptions(value: unknown): TurnOptions {
  const raw = value && typeof value === 'object' ? (value as Partial<TurnOptions>) : {}
  const providers: Partial<Record<AgentId, ProviderChoice>> = {}
  const rawProviders = raw.providers && typeof raw.providers === 'object' ? raw.providers : {}
  for (const agent of AGENT_IDS) {
    const entry = (rawProviders as Record<string, unknown>)[agent]
    if (!entry || typeof entry !== 'object') continue
    const choice = entry as ProviderChoice
    const model = text(choice.model)
    const effort = text(choice.effort, 32)
    if (model || effort) providers[agent] = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
  }
  return {
    effort: text(raw.effort, 32),
    providers,
    budgetMinutes: cleanNumber(raw.budgetMinutes),
    budgetPoolHours: cleanNumber(raw.budgetPoolHours)
  }
}

/**
 * Apply the chat's effort and per-provider model/effort to a copy of the saved
 * settings for one turn. Provider values win over the overall effort; saved
 * Settings values fill in when the chat leaves a field empty.
 */
export function applyTurnOptions(settings: AppSettings, rawOptions: unknown): AppSettings {
  const options = normalizeTurnOptions(rawOptions ?? DEFAULT_TURN_OPTIONS)
  if (!options.effort && Object.keys(options.providers).length === 0) return settings
  const next: AppSettings = {
    ...settings,
    router: { ...settings.router },
    models: { ...settings.models },
    efforts: { ...settings.efforts },
    reviewer: { ...settings.reviewer }
  }
  if (options.effort) {
    if (next.router.kind === 'codex') next.router.effort = options.effort
    next.reviewer.effort = next.reviewer.effort || options.effort
  }
  for (const agent of AGENT_IDS) {
    const choice = options.providers[agent]
    const effort = choice?.effort || options.effort
    if (choice?.model) next.models[agent] = choice.model
    if (effort) next.efforts[agent] = effort
    if (next.reviewer.agent === agent) {
      if (choice?.model) next.reviewer.model = choice.model
      if (choice?.effort || options.effort) next.reviewer.effort = choice?.effort || options.effort
    }
    if (agent === 'codex' && next.router.kind === 'codex') {
      if (choice?.model) next.router.codexModel = choice.model
      if (choice?.effort) next.router.effort = choice.effort
    }
  }
  return next
}
