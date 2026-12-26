import { AGENT_META, type AgentCheck, type AgentId, type SplitPart, type TurnSplit } from '@shared/types'

/**
 * Pairing rule. When the chosen editing agent is Codex or Antigravity, Freebuff
 * takes Part B in its own worktree while Codex or Antigravity takes Part A.
 * When Freebuff itself is chosen, it pairs with OpenCode only when OpenCode is
 * ready. Other agents do not pair.
 */
export const PAIR_MAIN_AGENTS: AgentId[] = ['codex', 'antigravity']

export interface PairPlan {
  mainAgent: AgentId
  partner: AgentId
  partA: SplitPart
  partB: SplitPart
}

export function partnerFor(mainAgent: AgentId): AgentId | null {
  if (PAIR_MAIN_AGENTS.includes(mainAgent)) return 'freebuff'
  if (mainAgent === 'freebuff') return 'opencode'
  return null
}

/** Plain words for why an agent cannot be the partner right now. */
export function unavailableReason(check: AgentCheck | undefined, agent: AgentId): string {
  const name = AGENT_META[agent].name
  if (!check) return `${name} was not checked.`
  if (check.skipKind === 'out_of_usage' || check.usage.limited) return `${name} is at its usage limit.`
  if (check.skipKind === 'not_signed_in') return `${name} is not signed in.`
  if (check.skipKind === 'not_installed') return `${name} is not installed.`
  if (!check.available) return check.skipReason ?? `${name} is not ready.`
  if (!check.executable) return `${name} has no program path.`
  return `${name} is not ready.`
}

function ready(check: AgentCheck | undefined): boolean {
  return Boolean(check?.available && check.executable && !check.usage.limited)
}

export interface PairPick {
  plan: PairPlan | null
  /** Plain words when the main agent could pair but the partner is not ready. */
  fallbackReason?: string
}

/**
 * Pick the partner for a split edit task. Returns no plan when the agent never
 * pairs or the split is not valid. Returns a fallback reason when pairing was
 * possible but the partner is at a limit, not signed in or not ready.
 */
export function pickPair(
  mainAgent: AgentId,
  checks: AgentCheck[],
  split: TurnSplit | undefined
): PairPick {
  if (!split || split.state !== 'ready' || split.parts.length !== 2) return { plan: null }
  const partner = partnerFor(mainAgent)
  if (!partner) return { plan: null }
  const mainCheck = checks.find((entry) => entry.agent === mainAgent)
  if (!ready(mainCheck)) return { plan: null, fallbackReason: unavailableReason(mainCheck, mainAgent) }
  const partnerCheck = checks.find((entry) => entry.agent === partner)
  if (!ready(partnerCheck)) {
    return { plan: null, fallbackReason: unavailableReason(partnerCheck, partner) }
  }
  return {
    plan: {
      mainAgent,
      partner,
      partA: split.parts[0],
      partB: split.parts[1]
    }
  }
}

export type PairOutcomeState = 'both_done' | 'fallback' | 'incomplete'

export interface PairOutcome {
  state: PairOutcomeState
  reason?: string
  error?: string
}

/** Decide what the pair result means before merge or fallback runs. */
export function pairOutcome(input: {
  mainOk: boolean
  partnerOk: boolean
  mainAgent: AgentId
  partnerAgent: AgentId
  partnerReason?: string
}): PairOutcome {
  const mainName = AGENT_META[input.mainAgent].name
  const partnerName = AGENT_META[input.partnerAgent].name
  if (input.mainOk && input.partnerOk) return { state: 'both_done' }
  if (input.mainOk && !input.partnerOk) {
    const why = (input.partnerReason ?? 'it failed').replace(/\s+/g, ' ').trim()
    return {
      state: 'fallback',
      reason: `${partnerName} could not run Part B (${why}). ${mainName} does the whole task alone.`
    }
  }
  if (!input.mainOk && input.partnerOk) {
    return {
      state: 'incomplete',
      error: `Pair run incomplete: ${partnerName} finished Part B, but ${mainName} did not finish Part A. The other half is missing.`
    }
  }
  return {
    state: 'incomplete',
    error: `Pair run incomplete: ${mainName} did not finish Part A and ${partnerName} did not finish Part B. Both halves are missing.`
  }
}

/** Start both jobs together and wait for both. Each job starts before either can end. */
export async function runPairJobs<A, B>(
  mainJob: () => Promise<A>,
  partnerJob: () => Promise<B>
): Promise<[A, B]> {
  const mainPromise = mainJob()
  const partnerPromise = partnerJob()
  return Promise.all([mainPromise, partnerPromise])
}
