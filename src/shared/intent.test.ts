import { describe, expect, it } from 'vitest'
import {
  DEFAULT_QUESTION_ANSWER,
  MAX_BRIEF_PROMPT_CHARS,
  answerBrief,
  applyBriefEdit,
  briefForPrompt,
  buildIntentPrompt,
  depthForEffort,
  depthLabel,
  normalizeBrief
} from './intent'

describe('depthForEffort', () => {
  it('gives a quick one-line read for low or instant effort', () => {
    expect(depthForEffort('low')).toBe('quick')
    expect(depthForEffort('instant')).toBe('quick')
    expect(depthForEffort('minimal')).toBe('quick')
    expect(depthForEffort('none')).toBe('quick')
  })

  it('gives a deep read for high effort and deeper', () => {
    expect(depthForEffort('high')).toBe('deep')
    expect(depthForEffort('xhigh')).toBe('deep')
    expect(depthForEffort('max')).toBe('deep')
    expect(depthForEffort('deep')).toBe('deep')
  })

  it('uses the normal read for medium and for an empty or unknown effort', () => {
    expect(depthForEffort('medium')).toBe('normal')
    expect(depthForEffort('')).toBe('normal')
    expect(depthForEffort(undefined)).toBe('normal')
    expect(depthForEffort('whatever')).toBe('normal')
    expect(depthLabel('quick')).toBe('Quick read')
    expect(depthLabel('deep')).toBe('Deep read')
    expect(depthLabel('normal')).toBe('Read')
  })
})

describe('normalizeBrief', () => {
  it('keeps a quick read to one line only: no lists and no question', () => {
    const brief = normalizeBrief(
      {
        whatYouWant: 'Make the app faster.',
        requirements: ['A', 'B', 'C'],
        doneLooksLike: 'It opens fast.',
        assumptions: ['Nothing else changes.'],
        question: 'Which page?',
        defaultAnswer: 'Home.'
      },
      'quick'
    )
    expect(brief).toEqual({ whatYouWant: 'Make the app faster.', requirements: [], doneLooksLike: '', assumptions: [], depth: 'quick' })
    expect(brief.question).toBeUndefined()
  })

  it('keeps normal reads to 4 requirements and 2 assumptions and removes duplicates', () => {
    const brief = normalizeBrief(
      {
        whatYouWant: '  Add   a copy\nbutton to the log drawer. ',
        requirements: ['One', 'two', 'One', 'Three', 'Four', 'Five', 'Six'],
        doneLooksLike: 'The button copies the log.',
        assumptions: ['A1', 'A2', 'A3']
      },
      'normal'
    )
    expect(brief.whatYouWant).toBe('Add a copy button to the log drawer.')
    expect(brief.requirements).toEqual(['One', 'two', 'Three', 'Four'])
    expect(brief.assumptions).toEqual(['A1', 'A2'])
    expect(brief.depth).toBe('normal')
    expect(brief.question).toBeUndefined()
  })

  it('gives a deep read more room for requirements and assumptions', () => {
    const brief = normalizeBrief(
      {
        whatYouWant: 'Fix login',
        requirements: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8'],
        doneLooksLike: 'Users can sign in.',
        assumptions: ['A1', 'A2', 'A3', 'A4', 'A5']
      },
      'deep'
    )
    expect(brief.requirements).toHaveLength(6)
    expect(brief.assumptions).toHaveLength(4)
    expect(brief.depth).toBe('deep')
  })

  it('enforces the single-question rule on a list of questions', () => {
    const brief = normalizeBrief(
      {
        whatYouWant: 'Make it faster.',
        requirements: ['Know which part is slow.'],
        doneLooksLike: 'Startup is faster.',
        assumptions: [],
        question: ['Which part should be faster', 'Which OS?', 'Which version?'],
        defaultAnswer: 'Startup first.'
      },
      'normal'
    )
    expect(brief.question).toBe('Which part should be faster?')
    expect(brief.defaultAnswer).toBe('Startup first.')
  })

  it('adds a question mark and a fallback default answer when the model gives none', () => {
    const brief = normalizeBrief(
      { whatYouWant: 'Add login', question: '  "Do you want a real sign-in service? " ', defaultAnswer: '' },
      'normal'
    )
    expect(brief.question).toBe('Do you want a real sign-in service?')
    expect(brief.defaultAnswer).toBe(DEFAULT_QUESTION_ANSWER)
  })

  it('falls back to the user message when whatYouWant is empty', () => {
    const brief = normalizeBrief({ whatYouWant: '  ' }, 'normal', 'Fix the failing test after the label change')
    expect(brief.whatYouWant).toBe('Fix the failing test after the label change')
  })

  it('keeps only the first question when a second question is smuggled into the question text', () => {
    const brief = normalizeBrief(
      { whatYouWant: 'Add login', question: 'Local only first? Which database should it use?' },
      'normal'
    )
    expect(brief.question).toBe('Local only first?')
    expect(brief.question?.match(/\?/g)).toHaveLength(1)
  })

  it('gives a plain one-line default when the question has no usable default', () => {
    const brief = normalizeBrief({ whatYouWant: 'Add login', question: 'Local only?', defaultAnswer: null }, 'normal')
    expect(brief.defaultAnswer).toBe(DEFAULT_QUESTION_ANSWER)
  })

  it('cleans markdown, backticks and control characters out of brief text', () => {
    const brief = normalizeBrief(
      {
        whatYouWant: '```md\n# Fix the `router` label\n```',
        requirements: ['- Use plain `words` only', '**Keep** the size small'],
        doneLooksLike: '> All checks pass.'
      },
      'normal'
    )
    expect(brief.whatYouWant).toBe('Fix the router label')
    expect(brief.requirements).toEqual(['Use plain words only', '**Keep** the size small'])
    expect(brief.doneLooksLike).toBe('All checks pass.')
    expect(briefForPrompt(brief)).not.toContain('`')
  })

  it('handles a brief with missing or empty fields without throwing', () => {
    expect(() => briefForPrompt({ whatYouWant: '', requirements: undefined as never, assumptions: null as never, doneLooksLike: '' })).not.toThrow()
    expect(briefForPrompt({ whatYouWant: '', requirements: [], assumptions: [], doneLooksLike: '' })).toBe(
      'What the user wants: Help with the request.'
    )
  })
})

describe('applyBriefEdit and answerBrief', () => {
  const base = normalizeBrief(
    {
      whatYouWant: 'Make it faster.',
      requirements: ['Find the slow part.', 'Make it faster.'],
      doneLooksLike: 'It starts fast.',
      assumptions: ['Startup is the slow part.'],
      question: 'App startup, tests or build?',
      defaultAnswer: 'App startup.'
    },
    'deep'
  )

  it('keeps depth, marks the brief as edited and clears the question', () => {
    const edited = applyBriefEdit(base, {
      whatYouWant: 'Make the tests faster.',
      requirements: ['Time the test run.', 'Speed up the slowest test file.'],
      doneLooksLike: 'Tests finish in under a minute.',
      assumptions: ['No test is removed.']
    })
    expect(edited.edited).toBe(true)
    expect(edited.depth).toBe('deep')
    expect(edited.whatYouWant).toBe('Make the tests faster.')
    expect(edited.requirements).toEqual(['Time the test run.', 'Speed up the slowest test file.'])
    expect(edited.question).toBeUndefined()
  })

  it('keeps a quick edit to one line', () => {
    const quick = normalizeBrief({ whatYouWant: 'Make it faster.' }, 'quick')
    const edited = applyBriefEdit(quick, {
      whatYouWant: 'Make startup faster.',
      requirements: ['A', 'B'],
      doneLooksLike: 'Fast.',
      assumptions: ['X']
    })
    expect(edited).toEqual({
      whatYouWant: 'Make startup faster.',
      requirements: [],
      doneLooksLike: '',
      assumptions: [],
      depth: 'quick',
      edited: true
    })
  })

  it('records the answer, removes the question, and uses the default on an empty answer', () => {
    const answered = answerBrief(base, 'The tests.')
    expect(answered.answer).toBe('The tests.')
    expect(answered.question).toBeUndefined()
    expect(answered.defaultAnswer).toBeUndefined()
    expect(briefForPrompt(answered)).toContain('Answer to the clarifying question: The tests.')

    const fallback = answerBrief(base, '   ')
    expect(fallback.answer).toBe('App startup.')
  })
})

describe('briefForPrompt', () => {
  it('turns a brief into plain text for the router, agents, reviewer and checker', () => {
    const brief = normalizeBrief(
      {
        whatYouWant: 'Fix the stale test after the router label change.',
        requirements: ['Update the expected label.', 'Run the checks.'],
        doneLooksLike: 'All checks pass.',
        assumptions: ['The router label format is correct.'],
        question: 'Change the test or the router?',
        defaultAnswer: 'Change the test.'
      },
      'normal'
    )
    const text = briefForPrompt(brief)
    expect(text).toContain('What the user wants: Fix the stale test after the router label change.')
    expect(text).toContain('Requirements:\n- Update the expected label.\n- Run the checks.')
    expect(text).toContain('Done looks like: All checks pass.')
    expect(text).toContain('Assumptions:\n- The router label format is correct.')
    expect(text).not.toContain('Change the test or the router?')
    expect(briefForPrompt(undefined)).toBe('')
  })

  it('caps a very long brief so it cannot blow the prompt budget', () => {
    const brief = {
      whatYouWant: 'Fix '.repeat(500),
      requirements: Array.from({ length: 50 }, (_, index) => `Requirement ${index} ${'x'.repeat(400)}`),
      doneLooksLike: 'Done '.repeat(500),
      assumptions: Array.from({ length: 50 }, (_, index) => `Assumption ${index} ${'y'.repeat(400)}`),
      answer: 'Answer '.repeat(500)
    }
    const text = briefForPrompt(brief)
    expect(text.length).toBeLessThanOrEqual(MAX_BRIEF_PROMPT_CHARS)
    expect(text).toContain('What the user wants:')
  })
})

describe('buildIntentPrompt', () => {
  const base = {
    message: 'Make it better',
    history: 'User: The app feels slow.\nNucleus: Try the startup profile.',
    notes: '- Startup takes 4 seconds on Windows.',
    readme: '# Nucleus\nDesktop coding cockpit.',
    gitLog: '9643d70 Merge UI overhaul',
    projectName: 'Nucleus',
    projectPath: 'C:\\Users\\dajin\\Projects\\nucleus',
    accessMode: 'edit' as const,
    depth: 'normal' as const
  }

  it('includes the message, chat, notes board, README and git log', () => {
    const prompt = buildIntentPrompt(base)
    expect(prompt).toContain('User message:\nMake it better')
    expect(prompt).toContain('Recent chat:\nUser: The app feels slow.')
    expect(prompt).toContain('Notes board:\n- Startup takes 4 seconds on Windows.')
    expect(prompt).toContain('Project README (short excerpt):\n# Nucleus')
    expect(prompt).toContain('Recent commits:\n9643d70 Merge UI overhaul')
    expect(prompt).toContain('Access for this run: EDIT FILES')
  })

  it('changes the depth rule with the effort: quick, normal and deep', () => {
    const quick = buildIntentPrompt({ ...base, depth: 'quick' })
    expect(quick).toContain('Depth: QUICK. Give a one-line read only.')
    expect(quick).toContain('Do not ask a question.')
    const normal = buildIntentPrompt(base)
    expect(normal).toContain('Depth: NORMAL.')
    expect(normal).toContain('3 to 4 concrete requirements')
    const deep = buildIntentPrompt({ ...base, depth: 'deep' })
    expect(deep).toContain('Depth: DEEP. Think hard.')
    expect(deep).toContain('4 to 6 concrete requirements')
    expect(deep).toContain('risks and edge cases')
  })

  it('asks for at most one question and never for agent routing', () => {
    const prompt = buildIntentPrompt(base)
    expect(prompt).toContain('at most ONE short question')
    expect(prompt).toContain('Never ask more than one question.')
    expect(prompt).toContain('Do not assign agents or plan tasks.')
    expect(prompt).not.toContain('tasks":[')
  })

  it('caps a very long message and context so the intent prompt stays small', () => {
    const prompt = buildIntentPrompt({
      ...base,
      message: 'Fix the build. '.repeat(8000),
      history: 'Chat line. '.repeat(4000),
      notes: 'Note line. '.repeat(4000),
      readme: 'Readme line. '.repeat(4000),
      gitLog: 'Commit line. '.repeat(4000)
    })
    expect(prompt.length).toBeLessThan(13_000)
    expect(prompt).toContain('User message:')
  })
})
