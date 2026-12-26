import type { BriefDepth, IntentBrief } from './types'

/**
 * The intent step: before any agent gets work, Nucleus reads the message, the
 * recent chat, the notes board and a little about the project, then writes a
 * short brief of what the user really wants. These helpers keep that brief
 * small, enforce the depth rule and enforce the one-question rule.
 */

export function oneLineText(value: unknown, max = 220): string {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

function cleanList(value: unknown, maxItems: number, maxLen = 220): string[] {
  let items: string[] = []
  if (Array.isArray(value)) {
    items = value.map((item) => oneLineText(item, maxLen))
  } else if (typeof value === 'string') {
    items = value
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*[-*•\d.)]+\s*/, ''))
      .map((line) => oneLineText(line, maxLen))
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!item) continue
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
    if (out.length >= maxItems) break
  }
  return out
}

/** A stronger effort gives a deeper read. Low or instant gives a quick one-line read. */
export function depthForEffort(effort: string | null | undefined): BriefDepth {
  const value = (effort ?? '').trim().toLowerCase()
  if (value === 'low' || value === 'instant' || value === 'minimal' || value === 'none') return 'quick'
  if (value === 'high' || value === 'xhigh' || value === 'max' || value === 'deep') return 'deep'
  return 'normal'
}

export function depthLabel(depth: BriefDepth | undefined): string {
  if (depth === 'quick') return 'Quick read'
  if (depth === 'deep') return 'Deep read'
  return 'Read'
}

export const DEFAULT_QUESTION_ANSWER = 'Use the simplest choice that fits the rest of the brief, and write down the assumption.'

/**
 * Clean a brief from the model or from Dajin's edits. Quick read: only one line.
 * Normal read: 3 to 4 requirements. Deep read: more requirements, risks and
 * edge cases. There is never more than one question.
 */
export function normalizeBrief(raw: unknown, depth: BriefDepth, fallbackMessage = ''): IntentBrief {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const fallback = oneLineText(fallbackMessage, 160) || 'Help with the request.'
  const whatYouWant = oneLineText(data.whatYouWant, 200) || fallback
  if (depth === 'quick') {
    return {
      whatYouWant,
      requirements: [],
      doneLooksLike: '',
      assumptions: [],
      depth: 'quick'
    }
  }
  const maxRequirements = depth === 'deep' ? 6 : 4
  const maxAssumptions = depth === 'deep' ? 4 : 2
  const requirements = cleanList(data.requirements, maxRequirements)
  const assumptions = cleanList(data.assumptions, maxAssumptions)
  const doneLooksLike = oneLineText(data.doneLooksLike, 220)

  // The one-question rule: a list of questions still becomes one question.
  let question = ''
  if (Array.isArray(data.question)) {
    for (const item of data.question) {
      const text = oneLineText(item, 240)
      if (text) {
        question = text
        break
      }
    }
  } else {
    question = oneLineText(data.question, 240)
  }
  question = question.replace(/^["'“”]+|["'“”]+$/g, '').trim()
  if (question && !/[?]$/.test(question)) question = `${question}?`

  const brief: IntentBrief = {
    whatYouWant,
    requirements,
    doneLooksLike,
    assumptions,
    depth
  }
  if (question) {
    brief.question = question
    brief.defaultAnswer = oneLineText(data.defaultAnswer, 200) || DEFAULT_QUESTION_ANSWER
  }
  return brief
}

/** Dajin edited the brief himself. The question is cleared, so the run goes on. */
export function applyBriefEdit(brief: IntentBrief, edited: unknown): IntentBrief {
  const depth: BriefDepth = brief.depth ?? 'normal'
  const next = normalizeBrief(edited, depth, brief.whatYouWant)
  next.edited = true
  if (brief.answer) next.answer = brief.answer
  return next
}

/** Dajin answered the one question (or picked the default). The run goes on. */
export function answerBrief(brief: IntentBrief, answer: string): IntentBrief {
  const text = oneLineText(answer, 300)
  const next: IntentBrief = {
    ...brief,
    question: undefined,
    defaultAnswer: undefined,
    answer: text || brief.defaultAnswer || DEFAULT_QUESTION_ANSWER
  }
  return next
}

/** Plain-text brief for every agent, the reviewer, the router and the checker. */
export function briefForPrompt(brief: IntentBrief | undefined | null): string {
  if (!brief) return ''
  const lines: string[] = [`What the user wants: ${brief.whatYouWant}`]
  if (brief.requirements.length > 0) {
    lines.push('Requirements:', ...brief.requirements.map((item) => `- ${item}`))
  }
  if (brief.doneLooksLike) lines.push(`Done looks like: ${brief.doneLooksLike}`)
  if (brief.assumptions.length > 0) {
    lines.push('Assumptions:', ...brief.assumptions.map((item) => `- ${item}`))
  }
  if (brief.answer) lines.push(`Answer to the clarifying question: ${brief.answer}`)
  return lines.join('\n')
}

export interface IntentPromptInput {
  message: string
  history: string
  notes: string
  readme: string
  gitLog: string
  projectName: string
  projectPath: string
  accessMode: 'read-only' | 'edit'
  depth: BriefDepth
}

/** The prompt for the planning step. Depth changes how deep the read goes. */
export function buildIntentPrompt(input: IntentPromptInput): string {
  const access = input.accessMode === 'edit' ? 'EDIT FILES (agents may change files)' : 'READ ONLY (no file changes)'
  const depthRule =
    input.depth === 'quick'
      ? 'Depth: QUICK. Give a one-line read only. Put one short line in whatYouWant. Leave requirements and assumptions as empty lists. Leave doneLooksLike empty. Do not ask a question.'
      : input.depth === 'deep'
        ? 'Depth: DEEP. Think hard. Write whatYouWant in one line, 4 to 6 concrete requirements (include the real risks and edge cases worth checking), doneLooksLike, and up to 4 assumptions. Ask a question only if the guess would change the work.'
        : 'Depth: NORMAL. Write whatYouWant in one line, 3 to 4 concrete requirements, doneLooksLike, and up to 2 assumptions. Ask a question only if the guess would change the work.'
  return [
    'You are the intent planner inside Nucleus, a desktop coding cockpit.',
    'Before any coding agent gets work, read the message and decide what the user really wants. Return only one JSON object. No markdown and no commentary.',
    '',
    'Output shape:',
    '{"whatYouWant":"one short line","requirements":["concrete requirement"],"doneLooksLike":"one short sentence","assumptions":["choice you made"],"question":null,"defaultAnswer":""}',
    '',
    depthRule,
    '',
    'Rules:',
    '- whatYouWant: one short line in the user\'s own terms. Say the real goal, not the literal words only.',
    '- requirements: concrete things the finished work must do, so a coding agent can aim at the real goal.',
    '- doneLooksLike: one short sentence describing the finished result.',
    '- assumptions: choices you made when the message left something open.',
    '- question: at most ONE short question, only when the answer would change the work. Otherwise null. Never ask more than one question.',
    '- When you ask a question, set defaultAnswer to the sensible choice the user can pick if they do not type an answer.',
    '- Do not assign agents or plan tasks. Another step does that. Do not include secrets.',
    '',
    `Project: ${input.projectName} (${input.projectPath})`,
    `Access for this run: ${access}`,
    input.readme ? `Project README (short excerpt):\n${input.readme}` : '',
    input.gitLog ? `Recent commits:\n${input.gitLog}` : '',
    input.notes ? `Notes board:\n${input.notes}` : '',
    input.history ? `Recent chat:\n${input.history}` : '',
    '',
    'User message:',
    input.message
  ]
    .filter((line) => line !== '')
    .join('\n')
}
