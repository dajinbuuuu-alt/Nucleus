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

/** Brief text as one plain line: no markdown fences, headings, backticks or control characters. */
export function plainBriefText(value: unknown, max = 220): string {
  if (typeof value !== 'string') return ''
  const clean = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/```[A-Za-z0-9_+-]*\s*/g, ' ')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^>+\s*/, '')
    .replace(/^[-*•]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

function cleanList(value: unknown, maxItems: number, maxLen = 220): string[] {
  let items: string[] = []
  if (Array.isArray(value)) {
    items = value.map((item) => plainBriefText(item, maxLen))
  } else if (typeof value === 'string') {
    items = value
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*[-*•\d.)]+[.)]?\s*/, ''))
      .map((line) => plainBriefText(line, maxLen))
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

/** Keep only the first question, even when the model puts two questions in one string. */
function oneQuestionText(value: unknown): string {
  let question = plainBriefText(value, 240)
  question = question.replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim()
  if (!question) return ''
  const mark = question.indexOf('?')
  if (mark >= 0) {
    question = question.slice(0, mark + 1).trim()
  } else {
    question = `${question.replace(/[.!]+$/, '').trim()}?`
  }
  return question === '?' ? '' : question
}

/**
 * Clean a brief from the model or from Dajin's edits. Quick read: only one line.
 * Normal read: 3 to 4 requirements. Deep read: more requirements, risks and
 * edge cases. There is never more than one question.
 */
export function normalizeBrief(raw: unknown, depth: BriefDepth, fallbackMessage = ''): IntentBrief {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const fallback = plainBriefText(fallbackMessage, 160) || 'Help with the request.'
  const whatYouWant = plainBriefText(data.whatYouWant, 200) || fallback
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
  const doneLooksLike = plainBriefText(data.doneLooksLike, 220)

  // The one-question rule: a list of questions still becomes one question.
  let question = ''
  if (Array.isArray(data.question)) {
    for (const item of data.question) {
      const text = oneQuestionText(item)
      if (text) {
        question = text
        break
      }
    }
  } else {
    question = oneQuestionText(data.question)
  }

  const brief: IntentBrief = {
    whatYouWant,
    requirements,
    doneLooksLike,
    assumptions,
    depth
  }
  if (question) {
    brief.question = question
    brief.defaultAnswer = plainBriefText(data.defaultAnswer, 200) || DEFAULT_QUESTION_ANSWER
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

export const MAX_BRIEF_PROMPT_CHARS = 2200

/** Plain-text brief for every agent, the reviewer, the router and the checker. */
export function briefForPrompt(brief: IntentBrief | undefined | null): string {
  if (!brief || typeof brief !== 'object') return ''
  const whatYouWant = plainBriefText(brief.whatYouWant, 200) || 'Help with the request.'
  const requirements = Array.isArray(brief.requirements)
    ? brief.requirements.map((item) => plainBriefText(item, 220)).filter(Boolean)
    : []
  const assumptions = Array.isArray(brief.assumptions)
    ? brief.assumptions.map((item) => plainBriefText(item, 220)).filter(Boolean)
    : []
  const doneLooksLike = plainBriefText(brief.doneLooksLike, 220)
  const answer = plainBriefText(brief.answer, 300)
  const lines: string[] = [`What the user wants: ${whatYouWant}`]
  if (requirements.length > 0) {
    lines.push('Requirements:', ...requirements.map((item) => `- ${item}`))
  }
  if (doneLooksLike) lines.push(`Done looks like: ${doneLooksLike}`)
  if (assumptions.length > 0) {
    lines.push('Assumptions:', ...assumptions.map((item) => `- ${item}`))
  }
  if (answer) lines.push(`Answer to the clarifying question: ${answer}`)
  const text = lines.join('\n')
  if (text.length <= MAX_BRIEF_PROMPT_CHARS) return text
  return `${text.slice(0, MAX_BRIEF_PROMPT_CHARS - 1).trimEnd()}…`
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

function clipBlock(value: string, max: number): string {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/\r/g, '').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

/** The prompt for the planning step. Depth changes how deep the read goes. */
export function buildIntentPrompt(input: IntentPromptInput): string {
  const access = input.accessMode === 'edit' ? 'EDIT FILES (agents may change files)' : 'READ ONLY (no file changes)'
  const depthRule =
    input.depth === 'quick'
      ? 'Depth: QUICK. Give a one-line read only. Put one short line in whatYouWant. Leave requirements and assumptions as empty lists. Leave doneLooksLike empty. Do not ask a question.'
      : input.depth === 'deep'
        ? 'Depth: DEEP. Think hard. Write whatYouWant in one line, 4 to 6 concrete requirements (include the real risks and edge cases worth checking), doneLooksLike, and up to 4 assumptions. Ask one question with a default when the message has no clear target, file or measure of success, or when the guess would change the work.'
        : 'Depth: NORMAL. Write whatYouWant in one line, 3 to 4 concrete requirements, doneLooksLike, and up to 2 assumptions. Ask one question with a default when the message has no clear target, file or measure of success, or when the guess would change the work.'
  const readme = clipBlock(input.readme, 1200)
  const gitLog = clipBlock(input.gitLog, 700)
  const notes = clipBlock(input.notes, 1200)
  const history = clipBlock(input.history, 2400)
  const message = clipBlock(input.message, 6000)
  return [
    'You are the intent planner inside Nucleus.',
    'Read the message and decide what the user really wants before any agent starts. Return only one JSON object, no markdown.',
    '',
    'Output shape:',
    '{"whatYouWant":"one short line","requirements":["concrete requirement"],"doneLooksLike":"one short sentence","assumptions":["choice you made"],"question":null,"defaultAnswer":""}',
    '',
    depthRule,
    '',
    'Rules:',
    "- whatYouWant: one short line in the user's terms. Say the real goal, not just the words. Keep the user's detail; do not add limits the user did not state.",
    '- requirements: concrete things the finished work must do, so an agent can aim at the real goal.',
    '- doneLooksLike: one short sentence about the result.',
    '- assumptions: choices you made where the message was open.',
    '- question: at most ONE short question with a defaultAnswer. A vague request with no clear target, file or measure of success must ask it. A clear request sets question to null. Never ask more than one question.',
    '- When you ask, set defaultAnswer to the sensible default.',
    '- Do not assign agents or plan tasks.',
    '',
    `Project: ${input.projectName} (${input.projectPath})`,
    `Access for this run: ${access}`,
    readme ? `Project README (short excerpt):\n${readme}` : '',
    gitLog ? `Recent commits:\n${gitLog}` : '',
    notes ? `Notes board:\n${notes}` : '',
    history ? `Recent chat:\n${history}` : '',
    '',
    'User message:',
    message
  ]
    .filter((line) => line !== '')
    .join('\n')
}
