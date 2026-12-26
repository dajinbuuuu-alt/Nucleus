import {
  AGENT_IDS,
  DEFAULT_SETTINGS,
  OLLAMA_BASE_URL,
  OLLAMA_SUGGESTED_MODELS,
  type AgentCheck,
  type AgentId,
  type AppSettings,
  type AppState,
  type BoardItem,
  type ChatDetail,
  type ChatMeta,
  type FixRound,
  type FreebuffPool,
  type GitInfo,
  type IntentBrief,
  type ModelListResult,
  type NucleusBridge,
  type Project,
  type ProjectNote,
  type RunEvent,
  type SkillEntry,
  type Turn,
  type TurnTask
} from '@shared/types'
import { dayKey } from '@shared/pool'
import { answerBrief, applyBriefEdit, depthForEffort } from '@shared/intent'

/**
 * Browser-only sample data for looking at the interface without Electron.
 * The desktop app always uses window.nucleus from the preload bridge.
 * A visible "Sample data" badge marks this mode. No number here is read from a CLI.
 * Actions that need the local disk (folder picker, clone, git) are simulated here.
 */
export function createDemoBridge(): NucleusBridge {
  const now = Date.now()
  const at = (offsetMs: number): string => new Date(now + offsetMs).toISOString()
  const listeners = new Set<(event: RunEvent) => void>()
  const logs: Record<string, string> = {}
  let sequence = 1

  const projects: Project[] = [
    {
      id: 'demo-project-nucleus',
      name: 'Nucleus',
      path: 'C:\\Users\\dajin\\Projects\\nucleus',
      addedAt: at(-6 * 86400_000)
    },
    {
      id: 'demo-project-portfolio',
      name: 'portfolio',
      path: 'C:\\Users\\dajin\\Projects\\portfolio',
      addedAt: at(-2 * 86400_000)
    },
    {
      id: 'demo-project-orbital',
      name: 'orbital-notes',
      path: 'C:\\Users\\dajin\\Projects\\orbital-notes',
      addedAt: at(-4 * 86400_000),
      remote: 'dajin/orbital-notes'
    },
    {
      id: 'demo-project-old',
      name: 'old-experiments',
      path: 'C:\\Users\\dajin\\Projects\\old-experiments',
      addedAt: at(-30 * 86400_000),
      missing: true
    }
  ]

  const repoInfo = (branch: string, changedFiles: number, files: Array<{ path: string; status: string }>, remote?: string): GitInfo => ({
    isRepo: true,
    branch,
    detached: false,
    changedFiles,
    files,
    protected: branch === 'main' || branch === 'master',
    ahead: 0,
    behind: 0,
    hasRemote: Boolean(remote),
    remote
  })

  const gitState: Record<string, GitInfo> = {
    'demo-project-nucleus': repoInfo(
      'feat/log-drawer-copy',
      3,
      [
        { path: 'src/renderer/src/LogDrawer.tsx', status: 'M' },
        { path: 'src/renderer/src/styles.css', status: 'M' },
        { path: 'src/renderer/src/LogDrawer.test.tsx', status: '??' }
      ],
      'https://github.com/dajin/nucleus.git'
    ),
    'demo-project-portfolio': repoInfo(
      'main',
      1,
      [{ path: 'src/components/ProjectCard.tsx', status: 'M' }],
      'https://github.com/dajin/portfolio.git'
    ),
    'demo-project-orbital': repoInfo('main', 0, [], 'https://github.com/dajin/orbital-notes.git'),
    'demo-project-old': { isRepo: false, changedFiles: 0, files: [], note: 'The folder is missing.' }
  }

  const checks: AgentCheck[] = [
    {
      agent: 'codex',
      installed: true,
      version: 'codex-cli 0.170.0',
      executable: 'C:\\Users\\dajin\\AppData\\Roaming\\npm\\codex.cmd',
      signedIn: true,
      authNote: 'Logged in using ChatGPT.',
      usage: {
        readable: true,
        limited: false,
        summary: 'Read from your Codex account.',
        source: 'Codex account',
        windows: [
          { label: '5-hour', usedPercent: 22, resetsAt: at(2.1 * 3600_000) },
          { label: 'Weekly', usedPercent: 8, resetsAt: at(4.3 * 86400_000) }
        ]
      },
      available: true
    },
    {
      agent: 'opencode',
      installed: true,
      version: '2.6.4',
      executable: 'C:\\Users\\dajin\\AppData\\Roaming\\npm\\opencode.cmd',
      signedIn: true,
      authNote: '2 provider credentials found.',
      usage: {
        readable: false,
        summary: 'This OpenCode account does not expose a readable usage limit. Nucleus will still try this agent.',
        source: 'OpenCode CLI',
        windows: []
      },
      available: true
    },
    {
      agent: 'antigravity',
      installed: true,
      version: '1.6.1',
      executable: 'C:\\Users\\dajin\\AppData\\Local\\agy\\bin\\agy.exe',
      signedIn: true,
      authNote: 'Signed in.',
      usage: {
        readable: true,
        limited: true,
        summary: 'All Antigravity quota pools are used up.',
        source: 'Antigravity CLI',
        windows: [
          { group: 'Gemini Models', label: '5-hour', usedPercent: 62, resetsAt: at(3.2 * 3600_000) },
          { group: 'Gemini Models', label: 'Weekly', usedPercent: 100, resetsAt: at(5.1 * 86400_000) },
          { group: 'Claude and GPT models', label: '5-hour', usedPercent: 20, resetsAt: at(4.2 * 3600_000) },
          { group: 'Claude and GPT models', label: 'Weekly', usedPercent: 100, resetsAt: at(5.4 * 86400_000) }
        ]
      },
      available: false,
      skipKind: 'out_of_usage',
      skipReason: 'All Antigravity quota pools are used up. Try again after a quota window resets.'
    },
    {
      agent: 'freebuff',
      installed: true,
      version: '0.2.38',
      executable: 'C:\\Users\\dajin\\AppData\\Roaming\\npm\\freebuff.cmd',
      signedIn: null,
      authNote: 'Sign-in is checked when a run starts.',
      usage: {
        readable: false,
        summary: 'The Freebuff CLI has no usage read. Nucleus will skip it if its output reports a limit.',
        source: 'Freebuff CLI',
        windows: []
      },
      available: true
    }
  ]

  // -------------------------------------------------------------------------
  // Preloaded sample chats

  const drawerResearch = `The drawer has three visual states today: **closed**, **loading**, and **open**.

- \`LogDrawer.tsx\` clears the log target on close, but focus falls back to \`document.body\`.
- The overlay closes on click, and Escape is handled in the drawer effect.
- There is no copy action in the drawer header. The raw log sits in a single \`pre\` element.

The cleanest place for a copy button is beside the close button. Focus should return to the "Log" button that opened the drawer, so keyboard users do not lose their place.`

  const drawerWork = `## Copy button added

The log drawer now has a **Copy log** action beside Close. It copies the full saved log and shows a short "Copied" state for two seconds.

- \`LogDrawer.tsx\`: added the copy action, clipboard fallback, and focus return to the opener.
- \`styles.css\`: added the header action row and a calm checked state.
- Escape, overlay click, and the close button all release focus the same way.

### Checks

- \`npm run typecheck\` passes.
- \`npm run build\` passes.
- The automated keyboard review was **not run**: Antigravity was skipped because both of its quota pools were used up. The tab order was checked by hand in the browser preview only.`

  const buildResearch = `I mapped the failing build to the checker change.

- \`src/renderer/src/format.test.ts\` still expects the old router label text.
- \`format.ts\` now adds the thinking level to the Codex label, so the test fixture is stale.
- No other test touches this string. The fix is one expected value in the fixture.`

  const buildWork = `Changed \`routerLabel\` usage in the drawer and added the copy action. The first test run failed in \`format.test.ts\` because the expected label did not include the effort level yet.`

  const buildReview = `Reviewed the diff in \`LogDrawer.tsx\`, \`styles.css\` and the new test file.

- Focus returns to the opener on Escape, overlay click and Close.
- Clipboard failures fall back to a selection copy.
- The changed files match the task. No unrelated edits.`

  const checkerReview = `Short sanity review of the 4 script results:

The failing test is stale, not a product bug. \`format.test.ts\` expects "Codex · default model" but the router label now includes the thinking level. Update that expected value to match. Nothing else in the diff looks risky.`

  const buildWorkFix = `Updated the expected label in \`src/renderer/src/format.test.ts\` to include the effort level. Re-ran the tests: **12 passed, 0 failed**.`

  const buildReviewNote = `Verified round 1. The test file change is one line and matches the new label. I re-read the diff in \`LogDrawer.tsx\`; focus handling is unchanged. All checks pass. Fix accepted.`

  const meta = (id: string, projectId: string, title: string, createdAt: string, updatedAt: string): ChatMeta => ({
    id,
    projectId,
    title,
    createdAt,
    updatedAt
  })

  const chatMetas: ChatMeta[] = [
    meta('demo-chat-drawer', 'demo-project-nucleus', 'Add a copy button to the log drawer', at(-4 * 3600_000), at(-3 * 3600_000)),
    meta('demo-chat-build', 'demo-project-nucleus', 'Fix the Windows build and have it verified', at(-80 * 60_000), at(-23 * 60_000)),
    meta('demo-chat-speed', 'demo-project-nucleus', 'Make the app start faster', at(-7 * 60_000), at(-6 * 60_000)),
    meta('demo-chat-portfolio', 'demo-project-portfolio', 'Tighten the project cards', at(-3 * 86400_000), at(-2.8 * 86400_000))
  ]

  const demoNotes: ProjectNote[] = [
    {
      id: 'demo-note-1',
      projectId: 'demo-project-nucleus',
      agent: 'opencode',
      text: 'format.test.ts expects the old router label; format.ts now adds the effort level.',
      createdAt: at(-68 * 60_000)
    },
    {
      id: 'demo-note-2',
      projectId: 'demo-project-nucleus',
      agent: 'codex',
      text: 'Updated the expected label in format.test.ts; router output is unchanged.',
      createdAt: at(-48 * 60_000)
    },
    {
      id: 'demo-note-3',
      projectId: 'demo-project-nucleus',
      agent: 'checker',
      text: 'Local check: test failed before fix round 1 and passed after it.',
      createdAt: at(-47 * 60_000)
    },
    {
      id: 'demo-note-4',
      projectId: 'demo-project-nucleus',
      agent: 'freebuff',
      text: 'Fault: format.test.ts still expected the old label without the effort level.',
      createdAt: at(-36 * 60_000),
      pinned: true,
      pinnedBy: 'freebuff',
      pinnedAt: at(-36 * 60_000)
    },
    {
      id: 'demo-note-5',
      projectId: 'demo-project-nucleus',
      agent: 'freebuff',
      text: 'Verified fix round 1; the change is limited to the test fixture.',
      createdAt: at(-23 * 60_000)
    },
    {
      id: 'demo-note-6',
      projectId: 'demo-project-nucleus',
      agent: 'opencode',
      text: 'LogDrawer closes on Escape and overlay click; focus falls back to document.body.',
      createdAt: at(-3.4 * 3600_000)
    },
    {
      id: 'demo-note-7',
      projectId: 'demo-project-nucleus',
      agent: 'codex',
      text: 'Copy log action sits beside Close; focus returns to the opener.',
      createdAt: at(-3.2 * 3600_000)
    },
    {
      id: 'demo-note-8',
      projectId: 'demo-project-portfolio',
      agent: 'codex',
      text: 'ProjectCard image crop is 16:10; keep new cards at the same ratio.',
      createdAt: at(-2.9 * 86400_000)
    },
    {
      id: 'demo-note-9',
      projectId: 'demo-project-nucleus',
      agent: 'opencode',
      text: 'Old note: early map was written before the test failure was known.',
      createdAt: at(-30 * 86400_000),
      archived: true,
      archivedAt: at(-29 * 86400_000)
    }
  ]
  let noteSequence = 20

  const drawerTurn: Turn = {
    id: 'demo-turn-drawer',
    chatId: 'demo-chat-drawer',
    userMessage: 'Add a copy button to the log drawer, then have another agent check keyboard and focus behavior.',
    createdAt: at(-3.5 * 3600_000),
    accessMode: 'edit',
    phase: 'finished',
    status: 'done',
    checks: structuredClone(checks),
    router: {
      label: 'Codex · gpt-5.3-codex · medium',
      summary: 'OpenCode maps the drawer states, Codex adds the copy button, and Antigravity would review focus handling.',
      durationMs: 2380,
      logId: 'demo-router-log'
    },
    board: [
      { id: 'T1', title: 'Map log drawer states', owner: 'opencode', status: 'done', note: 'Research note left for Codex.' },
      { id: 'T2', title: 'Add the copy button and focus return', owner: 'codex', status: 'done', note: 'Edited 3 files.' },
      { id: 'T3', title: 'Review keyboard and focus behavior', owner: 'antigravity', status: 'blocked', note: 'Antigravity is out of usage.' }
    ],
    messages: [
      { id: 'demo-msg-1', from: 'opencode', to: 'codex', text: 'Put the copy button beside Close. Focus should return to the opener.', createdAt: at(-3.4 * 3600_000) },
      { id: 'demo-msg-2', from: 'codex', to: 'all', text: 'Copy action and focus return are in place. Antigravity is out of usage, so no second opinion yet.', createdAt: at(-3.3 * 3600_000) }
    ],
    findings: [
      { id: 'demo-finding-1', agent: 'opencode', role: 'research', title: 'Map log drawer states', summary: 'Copy button belongs beside Close; focus must return to the opener.', files: ['src/renderer/src/LogDrawer.tsx'], questions: [] }
    ],
    tasks: [
      {
        agent: 'opencode',
        role: 'research',
        title: 'Map log drawer states',
        instructions: 'Find how the drawer opens, closes and handles focus.',
        difficulty: 'light',
        routingWhy: 'Light research: OpenCode is fast for file lookups and short summaries.',
        state: 'done',
        startedAt: at(-3.5 * 3600_000),
        durationMs: 360_000,
        usageAtStart: structuredClone(checks[1].usage),
        output: drawerResearch,
        logId: 'demo-opencode-log',
        model: 'opencode/grok-code'
      },
      {
        agent: 'codex',
        role: 'work',
        title: 'Add the copy button and focus return',
        instructions: 'Add a Copy log action and restore focus to the opener.',
        difficulty: 'deep',
        routingWhy: 'Deep code work: Codex is the strongest ready agent for hard reasoning and risky edits.',
        worktree: 'nucleus/codex-demo-turn',
        worktreePath: 'C:\\Users\\dajin\\Projects\\nucleus\\.nucleus-worktrees\\codex-demo-turn',
        state: 'done',
        startedAt: at(-3.4 * 3600_000),
        durationMs: 840_000,
        usageAtStart: structuredClone(checks[0].usage),
        output: drawerWork,
        logId: 'demo-codex-log',
        model: 'gpt-5.3-codex',
        effort: 'high'
      },
      {
        agent: 'antigravity',
        role: 'review',
        title: 'Review keyboard and focus behavior',
        instructions: 'Check tab order, Escape handling and focus return.',
        difficulty: 'deep',
        routingWhy: 'Deep review: Antigravity checks bugs, regressions and missing cases.',
        state: 'skipped',
        stateReason: 'Skipped before start: All Antigravity quota pools are used up. Try again after a quota window resets.',
        usageAtStart: structuredClone(checks[2].usage),
        output: ''
      },
      {
        agent: 'freebuff',
        state: 'not_needed',
        stateReason: 'The router did not assign work to this agent; OpenCode and Codex were the best fit this time.',
        usageAtStart: structuredClone(checks[3].usage),
        output: ''
      }
    ],
    worktrees: [
      {
        agent: 'codex',
        branch: 'nucleus/codex-demo-turn',
        path: 'C:\\Users\\dajin\\Projects\\nucleus\\.nucleus-worktrees\\codex-demo-turn',
        baseSha: '9f2c1ab',
        commitSha: '41d7c9e',
        state: 'done',
        files: ['src/renderer/src/LogDrawer.tsx', 'src/renderer/src/styles.css'],
        note: 'No file changes in this turn (sample).',
        startedAt: at(-3.4 * 3600_000),
        finishedAt: at(-3.2 * 3600_000)
      }
    ]
  }

  const buildCommands: Turn['checker'] = {
    state: 'done',
    model: 'qwen3-coder-30b-a3b-colibri',
    note: '4 scripts found. 3 passed, 1 failed. The model review names one stale test.',
    output: checkerReview,
    startedAt: at(-47 * 60_000),
    durationMs: 240_000,
    logId: 'demo-checker-log',
    commands: [
      { name: 'typecheck', command: 'npm run typecheck --silent', code: 0, durationMs: 3400, output: '' },
      { name: 'lint', command: 'npm run lint --silent', code: 0, durationMs: 2100, output: '' },
      {
        name: 'test',
        command: 'npm run test --silent',
        code: 1,
        durationMs: 5600,
        output: 'FAIL src/renderer/src/format.test.ts > routerLabel > adds the effort level\nExpected: Codex · gpt-5.3-codex · high\nReceived: Codex · default model\n\nTests  1 failed | 11 passed (12)'
      },
      { name: 'build', command: 'npm run build --silent', code: 0, durationMs: 3700, output: '' }
    ]
  }

  const buildFixRound: FixRound = {
    round: 1,
    from: 'freebuff',
    to: 'codex',
    instructions: 'Fix the stale expected label in src/renderer/src/format.test.ts, then re-run the test script.',
    state: 'done',
    result: buildWorkFix,
    reviewNote: buildReviewNote,
    logId: 'demo-fix-log',
    reviewLogId: 'demo-verify-log',
    startedAt: at(-33 * 60_000),
    verifyStartedAt: at(-27 * 60_000),
    fixDurationMs: 360_000,
    verifyDurationMs: 240_000
  }

  const buildTurn: Turn = {
    id: 'demo-turn-build',
    chatId: 'demo-chat-build',
    userMessage: 'Fix the failing test after the router label change, run the checks, and have Freebuff verify the fix.',
    createdAt: at(-75 * 60_000),
    accessMode: 'edit',
    phase: 'finished',
    status: 'done',
    checks: structuredClone(checks),
    intentState: 'running',
    intent: {
      whatYouWant: 'Fix the test that fails after the router label change, then prove the checks pass.',
      requirements: [
        'Update the stale expected label in the test, not the router output.',
        'Run typecheck, lint, test and build after the fix.',
        'Have a different agent verify the fix and report what it checked.'
      ],
      doneLooksLike: 'All checks pass and the reviewer accepts the fix.',
      assumptions: ['The router label format is correct; the test is out of date.'],
      depth: 'deep'
    },
    router: {
      label: 'Codex · gpt-5.3-codex · high',
      summary: 'OpenCode finds the stale test, Codex fixes it, the local checker runs the scripts, and Freebuff verifies the fix.',
      durationMs: 2140,
      logId: 'demo-router-log'
    },
    board: [
      { id: 'T1', title: 'Find the failing test and its cause', owner: 'opencode', status: 'done', note: 'Stale expected label in format.test.ts.' },
      { id: 'T2', title: 'Fix the code and test fixture', owner: 'codex', status: 'done', note: 'Updated one expected value.' },
      { id: 'T3', title: 'Run build, tests and lint', owner: 'checker', status: 'done', note: 'test failed first, then passed after the fix.' },
      { id: 'T4', title: 'Review the changed files', owner: 'freebuff', status: 'done', note: 'Fix round 1 verified and accepted.' }
    ],
    messages: [
      {
        id: 'demo-msg-build-1',
        from: 'opencode',
        to: 'codex',
        text: 'The failure is a stale expected label in format.test.ts. One-line fix.',
        createdAt: at(-68 * 60_000)
      },
      {
        id: 'demo-msg-build-2',
        from: 'codex',
        to: 'freebuff',
        text: 'Fixture updated. Local check is running before your review.',
        createdAt: at(-48 * 60_000)
      },
      {
        id: 'demo-msg-build-3',
        from: 'freebuff',
        to: 'codex',
        text: 'Fix round 1: the local checker found a stale expected label. Update format.test.ts and rerun the test.',
        createdAt: at(-33 * 60_000)
      },
      {
        id: 'demo-msg-build-4',
        from: 'codex',
        to: 'freebuff',
        text: 'Fixture updated. Please verify the fix.',
        createdAt: at(-27 * 60_000)
      }
    ],
    findings: [
      {
        id: 'demo-finding-build-1',
        agent: 'opencode',
        role: 'research',
        title: 'Find the failing test and its cause',
        summary: 'format.test.ts expects the old label; format.ts now adds the effort level.',
        files: ['src/renderer/src/format.ts', 'src/renderer/src/format.test.ts'],
        questions: []
      }
    ],
    fixRounds: [buildFixRound],
    checker: buildCommands,
    options: {
      effort: 'high',
      providers: { codex: { model: 'gpt-5.3-codex', effort: 'high' } },
      budgetMinutes: 15,
      budgetPoolHours: 0.5
    },
    budget: { minutes: 15, poolHours: 0.5 },
    worktrees: [
      {
        agent: 'codex',
        branch: 'nucleus/codex-demo-build',
        path: 'C:\\Users\\dajin\\Projects\\nucleus\\.nucleus-worktrees\\codex-demo-build',
        baseSha: '9f2c1ab',
        commitSha: '77e0b2d',
        state: 'done',
        files: ['src/renderer/src/format.test.ts'],
        note: 'Committed to the agent branch. Not merged yet.',
        startedAt: at(-67 * 60_000),
        finishedAt: at(-48 * 60_000)
      }
    ],
    tasks: [
      {
        agent: 'opencode',
        role: 'research',
        title: 'Find the failing test and its cause',
        instructions: 'Locate the failing test and explain the root cause.',
        difficulty: 'light',
        routingWhy: 'Light research: OpenCode is fast for file lookups and short summaries.',
        state: 'done',
        startedAt: at(-74 * 60_000),
        durationMs: 360_000,
        usageAtStart: structuredClone(checks[1].usage),
        output: buildResearch,
        logId: 'demo-opencode-log',
        model: 'opencode/grok-code'
      },
      {
        agent: 'codex',
        role: 'work',
        title: 'Fix the code and test fixture',
        instructions: 'Apply the smallest correct fix, then rerun the project checks.',
        difficulty: 'deep',
        routingWhy: 'Deep code work: Codex is the strongest ready agent for hard reasoning and risky edits.',
        worktree: 'nucleus/codex-demo-build',
        worktreePath: 'C:\\Users\\dajin\\Projects\\nucleus\\.nucleus-worktrees\\codex-demo-build',
        state: 'done',
        startedAt: at(-67 * 60_000),
        durationMs: 1_140_000,
        usageAtStart: structuredClone(checks[0].usage),
        output: `${buildWork}\n\n### After the fix round\n\n${buildWorkFix}`,
        logId: 'demo-codex-log',
        model: 'gpt-5.3-codex',
        effort: 'high'
      },
      {
        agent: 'freebuff',
        role: 'review',
        title: 'Review the changed files and verify the fix',
        instructions: 'Read the diff and the checker output. Ask for a fix when a check fails.',
        difficulty: 'deep',
        routingWhy: 'Review: Freebuff is your preferred reviewer and was free for this run. It did not write the work, so it can check it fresh.',
        switchedFrom: 'antigravity',
        switchReason: 'All Antigravity quota pools are used up.',
        state: 'done',
        startedAt: at(-42 * 60_000),
        durationMs: 540_000,
        usageAtStart: structuredClone(checks[3].usage),
        output: `${buildReview}\n\n### Fix round 1\n\n${buildReviewNote}`,
        logId: 'demo-freebuff-log'
      },
      {
        agent: 'antigravity',
        state: 'not_needed',
        stateReason: 'All Antigravity quota pools are used up. Freebuff took the review by automatic fallback.',
        usageAtStart: structuredClone(checks[2].usage),
        output: ''
      }
    ]
  }

  const questionTurn: Turn = {
    id: 'demo-turn-speed',
    chatId: 'demo-chat-speed',
    userMessage: 'Make the app start faster.',
    createdAt: at(-6 * 60_000),
    accessMode: 'edit',
    phase: 'finished',
    status: 'done',
    checks: structuredClone(checks),
    tasks: [],
    board: [],
    messages: [],
    findings: [],
    fixRounds: [],
    intentState: 'needs_answer',
    intentLogId: 'demo-intent-log',
    intent: {
      whatYouWant: 'Make the app feel faster to open and use.',
      requirements: [
        'Find where startup time goes before changing code.',
        'Make the slowest step faster without changing behavior.',
        'Show before and after numbers from a real launch.'
      ],
      doneLooksLike: 'The app opens faster and the checks still pass.',
      assumptions: ['The current project folder is the app to speed up.'],
      question: 'Which part should be faster: the app startup, the tests, or the build?',
      defaultAnswer: 'Make the app startup faster first, then report where the rest of the time goes.',
      depth: 'normal'
    }
  }

  const chats = new Map<string, ChatDetail>([
    ['demo-chat-speed', { ...structuredClone(chatMetas[2]), turns: [structuredClone(questionTurn)] }],
    ['demo-chat-drawer', { ...structuredClone(chatMetas[0]), turns: [structuredClone(drawerTurn)] }],
    ['demo-chat-build', { ...structuredClone(chatMetas[1]), turns: [structuredClone(buildTurn)] }],
    ['demo-chat-portfolio', { ...structuredClone(chatMetas[3]), turns: [] }]
  ])

  // -------------------------------------------------------------------------
  // Logs

  logs['demo-intent-log'] = `[sample data] Intent log\n\n[event] intent read: normal\n[stdout] {"whatYouWant":"Make the app feel faster to open and use.","question":"Which part should be faster: the app startup, the tests, or the build?"}\n\nThis is sample data for the browser preview. The desktop app reads the real intent log.`
  logs['demo-router-log'] = `[sample data] Router log\n\n$ codex exec --json --skip-git-repo-check -s read-only -c model_reasoning_effort=medium --output-schema schema.json --output-last-message plan.json -\n\n[stdout] {"type":"thread.started","thread_id":"sample"}\n[stdout] {"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"{\\"summary\\":\\"OpenCode maps the drawer, Codex edits, Freebuff reviews.\\",\\"tasks\\":[{\\"agent\\":\\"opencode\\",\\"role\\":\\"research\\"},{\\"agent\\":\\"codex\\",\\"role\\":\\"work\\"},{\\"agent\\":\\"freebuff\\",\\"role\\":\\"review\\"}]}"}}\n[event] process exited with code 0\n\nThis is sample data for the browser preview. The desktop app reads the real Codex router log.`
  logs['demo-opencode-log'] = `[sample data] OpenCode log\n\n$ opencode run --model opencode/grok-code --format json\n[stdout] {"type":"text","part":{"id":"part_1","text":"The drawer has three visual states today..."}}\n[event] process exited with code 0\n\nThis is sample data for the browser preview.`
  logs['demo-codex-log'] = `[sample data] Codex log\n\n$ codex exec --json --skip-git-repo-check -C C:\\Users\\dajin\\Projects\\nucleus -m gpt-5.3-codex -c model_reasoning_effort=high -s workspace-write -\n[stdout] {"type":"thread.started","thread_id":"sample"}\n[stdout] {"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"Added the Copy log action and restored focus to the opener."}}\n[event] process exited with code 0\n\nThis is sample data for the browser preview.`
  logs['demo-freebuff-log'] = `[sample data] Freebuff log\n\n$ freebuff run (interactive terminal opened)\n[stdout] Reviewed the changed files and the checker output.\n[stdout] Asked Codex for one fix round, then verified the fix.\n[event] process exited with code 0\n\nThis is sample data for the browser preview.`
  logs['demo-checker-log'] = `[sample data] Local checker log\n\n$ npm run typecheck --silent  -> exit 0 (3.4s)\n$ npm run lint --silent       -> exit 0 (2.1s)\n$ npm run test --silent       -> exit 1 (5.6s)\n  FAIL src/renderer/src/format.test.ts > routerLabel > adds the effort level\n$ npm run build --silent      -> exit 0 (3.7s)\n\n$ POST http://localhost:11434/v1/chat/completions (model qwen3-coder-30b-a3b-colibri)\nThe failing test is stale, not a product bug. Update the expected label to include the thinking level.\n\nThis is sample data for the browser preview.`
  logs['demo-live-checker-log'] = `[sample data] Local checker log\n\n$ npm run typecheck --silent  -> exit 0\n$ npm run lint --silent       -> exit 0\n$ npm run test --silent       -> exit 1 (1 test failed)\n$ npm run build --silent      -> exit 0\n\n$ POST http://localhost:11434/v1/chat/completions (small local model)\nThe failing test expects the old branch label. Update the fixture and re-run tests.\n\nThis is sample data for the browser preview.`
  logs['demo-fix-log'] = `[sample data] Fix log\n\n$ codex exec --json --skip-git-repo-check -C C:\\Users\\dajin\\Projects\\nucleus -m gpt-5.3-codex -c model_reasoning_effort=high -s workspace-write -\n[stdout] Updated the expected value in src/renderer/src/format.test.ts.\n[event] process exited with code 0\n\nThis is sample data for the browser preview.`
  logs['demo-verify-log'] = `[sample data] Reviewer log\n\n$ freebuff run (interactive terminal opened)\n[stdout] Read the fix diff and the new test output.\n[stdout] Verified: the test passes and the change is limited to the fixture. Fix accepted.\n[event] process exited with code 0\n\nThis is sample data for the browser preview.`

  // -------------------------------------------------------------------------
  // Sample model lists

  const sampleOllama = (baseUrl?: string): ModelListResult => ({
    models: OLLAMA_SUGGESTED_MODELS.map((id) => ({ id })),
    source: `Ollama at ${baseUrl || OLLAMA_BASE_URL} (sample)`,
    note: undefined
  })

  const sampleModels: Record<string, ModelListResult> = {
    codex: {
      models: [
        { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'medium' },
        { id: 'gpt-5.3-codex-mini', label: 'GPT-5.3 Codex mini', efforts: ['low', 'medium', 'high'], defaultEffort: 'low' }
      ],
      source: 'Codex CLI model/list (sample)'
    },
    opencode: {
      models: [
        { id: 'opencode/grok-code', label: 'Grok Code' },
        { id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
        { id: 'openai/gpt-5.3-codex', label: 'GPT-5.3 Codex' },
        { id: 'google/gemini-3-pro', label: 'Gemini 3 Pro' }
      ],
      source: 'opencode models (sample)'
    },
    antigravity: {
      models: [{ id: 'gemini-3-pro' }, { id: 'claude-sonnet-4-5' }, { id: 'gpt-5.3' }],
      source: 'agy models (sample)'
    },
    freebuff: { models: [], source: 'Freebuff CLI (sample)', note: 'Freebuff has no model list or model flag in this build.' },
    'openai-compatible': {
      models: [{ id: 'qwen3-coder' }, { id: 'llama3.3' }],
      source: 'http://127.0.0.1:1234/v1 (sample)'
    }
  }

  // -------------------------------------------------------------------------
  // Settings and state

  let settings: AppSettings = structuredClone(DEFAULT_SETTINGS)
  settings.router = {
    kind: 'codex',
    codexModel: 'gpt-5.3-codex',
    baseUrl: OLLAMA_BASE_URL,
    model: '',
    effort: 'medium'
  }
  settings.models = { codex: 'gpt-5.3-codex', opencode: 'opencode/grok-code', antigravity: 'gemini-3-pro' }
  settings.efforts = { codex: 'high', antigravity: 'high' }
  settings.reviewer = { agent: 'freebuff', model: '', effort: '' }
  settings.checker = { enabled: true, baseUrl: OLLAMA_BASE_URL, model: 'qwen3-coder-30b-a3b-colibri' }
  settings.taskHourCap = 1
  let hasRouterKey = false

  let demoSkills: SkillEntry[] = [
    {
      id: 'dajin/ponytail',
      owner: 'dajin',
      repo: 'ponytail',
      url: 'https://github.com/dajin/ponytail',
      name: 'Ponytail',
      description: 'Lazy senior dev mode: the smallest change that fully solves the task.',
      path: 'sample-ponytail',
      files: ['SKILL.md'],
      enabledFor: [...AGENT_IDS],
      addedAt: at(-6 * 86400_000)
    },
    {
      id: 'dajin/windows-build',
      owner: 'dajin',
      repo: 'windows-build',
      url: 'https://github.com/dajin/windows-build',
      name: 'Windows build',
      description: 'Check path case before a Windows build and run the project checks.',
      path: 'sample-windows-build',
      files: ['SKILL.md', 'checklists/SKILL.md'],
      enabledFor: ['codex', 'opencode'],
      addedAt: at(-2 * 86400_000)
    }
  ]

  const state = (): AppState => ({
    projects: structuredClone(projects),
    chats: structuredClone(chatMetas),
    settings: structuredClone(settings),
    hasRouterKey,
    notes: structuredClone(demoNotes),
    skills: structuredClone(demoSkills)
  })

  const emit = (event: RunEvent): void => {
    for (const listener of listeners) listener(event)
  }

  const notesFor = (projectId: string): ProjectNote[] =>
    structuredClone(demoNotes.filter((note) => note.projectId === projectId))

  const emitNotes = (projectId: string): void => {
    emit({ type: 'notes', projectId, notes: notesFor(projectId) })
  }

  const keyOfNote = (text: string): string =>
    text
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/^(fault|note)\s*:\s*/i, '')
      .replace(/[.!?;:]+$/g, '')
      .trim()

  const addDemoNote = (
    projectId: string,
    agent: string,
    raw: string,
    options?: { pinned?: boolean; pinnedBy?: string }
  ): boolean => {
    const text = raw.replace(/\s+/g, ' ').trim().slice(0, 240)
    if (!text) return false
    const key = keyOfNote(text)
    if (demoNotes.some((note) => note.projectId === projectId && keyOfNote(note.text) === key)) return false
    const stamp = new Date().toISOString()
    demoNotes.push({
      id: `demo-note-${++noteSequence}`,
      projectId,
      agent,
      text,
      createdAt: stamp,
      ...(options?.pinned
        ? { pinned: true, pinnedBy: options.pinnedBy ?? agent, pinnedAt: stamp }
        : {})
    })
    emitNotes(projectId)
    return true
  }

  const cloneTurn = (turn: Turn): Turn => structuredClone(turn)

  /** Sample intent read for a live sample run. */
  const demoBrief = (message: string, effort: string): IntentBrief => {
    const depth = depthForEffort(effort)
    const clean = message.replace(/\s+/g, ' ').trim()
    if (/\b(make it|faster|auth|login|polish|simpler|better)\b/i.test(clean)) {
      const aboutFaster = /faster|slow|speed/i.test(clean)
      const requirements = aboutFaster
        ? [
            'Find where the time goes before changing code.',
            'Make the slowest part faster without changing behavior.',
            'Show before and after numbers from a real run.'
          ]
        : [
            'Keep the change small and in the files this feature needs.',
            'Keep the current sign-in and data behavior working.',
            'Report what changed and what you checked.'
          ]
      return {
        whatYouWant: clean,
        requirements: depth === 'quick' ? [] : requirements,
        doneLooksLike:
          depth === 'quick'
            ? ''
            : aboutFaster
              ? 'The slow step is faster and the checks still pass.'
              : 'The feature works in the app and the checks pass.',
        assumptions: depth === 'quick' ? [] : ['The request applies to the current project folder.'],
        ...(depth === 'quick'
          ? {}
          : {
              question: aboutFaster
                ? 'Which part should be faster: the app startup, the tests, or the build?'
                : 'Do you want a real sign-in service now, or a local-only login screen first?',
              defaultAnswer: aboutFaster
                ? 'Make the test run faster first, then report where the rest of the time goes.'
                : 'A local-only login screen first, with the data kept on this PC.'
            }),
        depth
      }
    }
    const requirements =
      depth === 'quick'
        ? []
        : depth === 'deep'
          ? [
              'Make exactly the change the message asks for, in the smallest set of files.',
              'Keep the existing behavior and the current tests working.',
              'Check edge cases: empty input, errors and a quick undo.',
              'Name any risk or follow-up that is not fixed in this run.'
            ]
          : [
              'Make the change the message asks for, in the files it needs.',
              'Keep the existing behavior and tests working.',
              'Report what changed and what you checked.'
            ]
    return {
      whatYouWant: clean,
      requirements,
      doneLooksLike:
        depth === 'quick' ? '' : 'The change works in the app, the checks pass, and the report names the files.',
      assumptions:
        depth === 'quick'
          ? []
          : depth === 'deep'
            ? ['The request applies to the current project folder.', 'Existing tests and checks are the source of truth.']
            : ['The request applies to the current project folder.'],
      depth
    }
  }

  // -------------------------------------------------------------------------
  // Active sample runs, one per project folder
  interface DemoRun {
    chat: ChatDetail
    turn: Turn
    timers: Array<ReturnType<typeof setTimeout>>
  }

  const activeRuns = new Map<string, DemoRun>()
  const briefWaiters = new Map<string, { turn: Turn; emitTurn: () => void; start: () => void }>()
  const heldBriefs = new Set<string>()

  const finish = (chat: ChatDetail, turn: Turn): void => {
    turn.phase = 'finished'
    turn.status = 'done'
    chat.updatedAt = new Date().toISOString()
    const chatMeta = chatMetas.find((item) => item.id === chat.id)
    if (!chatMeta) throw new Error('Sample chat is missing its summary.')
    chatMeta.title = chat.title
    chatMeta.updatedAt = chat.updatedAt
    for (const [projectId, run] of activeRuns) {
      if (run.turn.id === turn.id) {
        for (const timer of run.timers) clearTimeout(timer)
        run.timers = []
        activeRuns.delete(projectId)
      }
    }
    emit({ type: 'done', chatId: chat.id, turn: cloneTurn(turn), chat: structuredClone(chatMeta) })
  }

  const repoFromInput = (input: string): { owner: string; repo: string; fullName: string } => {
    const value = input
      .trim()
      .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
      .replace(/^git@github\.com:/i, '')
      .replace(/\.git$/i, '')
      .replace(/\/+$/, '')
    const parts = value.split('/').filter(Boolean)
    if (parts.length < 2 || !/^[A-Za-z0-9-]+$/.test(parts[0]) || !/^[A-Za-z0-9._-]+$/.test(parts[1])) {
      throw new Error('Paste a GitHub repo as owner/repo or a full link such as https://github.com/owner/repo.')
    }
    return { owner: parts[0], repo: parts[1], fullName: `${parts[0]}/${parts[1]}` }
  }

  return {
    isDemo: true,
    platform: 'win32',
    async bootstrap() {
      return {
        state: state(),
        platform: 'win32',
        userDataPath: 'C:\\Users\\dajin\\AppData\\Roaming\\Nucleus'
      }
    },
    async checkAgents() {
      await new Promise<void>((resolve) => setTimeout(resolve, 500))
      return structuredClone(checks)
    },
    async checkProjects() {
      return structuredClone(projects)
    },
    async addProject() {
      const id = `demo-project-${sequence++}`
      const project: Project = {
        id,
        name: 'new-project',
        path: 'C:\\Users\\dajin\\Projects\\new-project',
        addedAt: new Date().toISOString()
      }
      projects.push(project)
      if (settings.autoGitInit) {
        project.gitSetup = 'created'
        project.gitSetupNote =
          'Made this folder a git repo and saved a first commit, so agents can work in parallel.'
        gitState[id] = repoInfo('main', 0, [])
      } else {
        gitState[id] = { isRepo: false, changedFiles: 0, files: [] }
      }
      return structuredClone(project)
    },
    async repointProject(projectId: string) {
      const project = projects.find((item) => item.id === projectId)
      if (!project) return null
      project.missing = false
      project.path = 'D:\\Projects\\old-experiments'
      if (settings.autoGitInit) {
        project.gitSetup = 'created'
        project.gitSetupNote =
          'Made this folder a git repo and saved a first commit, so agents can work in parallel.'
        gitState[projectId] = repoInfo('main', 0, [])
      } else {
        gitState[projectId] = { isRepo: false, changedFiles: 0, files: [] }
      }
      return structuredClone(project)
    },
    async connectRepo(repo: string) {
      const parsed = repoFromInput(repo)
      const existing = projects.find((item) => item.remote === parsed.fullName)
      if (existing) {
        return { project: structuredClone(existing), message: `${parsed.fullName} is already connected in sample mode.` }
      }
      const id = `demo-project-${sequence++}`
      const project: Project = {
        id,
        name: parsed.repo,
        path: `C:\\Users\\dajin\\Projects\\${parsed.repo}`,
        addedAt: new Date().toISOString(),
        remote: parsed.fullName
      }
      projects.push(project)
      gitState[id] = repoInfo('main', 0, [], `https://github.com/${parsed.fullName}.git`)
      return {
        project: structuredClone(project),
        message: `Cloned ${parsed.fullName} into ${project.path} (sample data).`
      }
    },
    async gitTools() {
      return {
        git: { found: true, version: 'git version 2.53.0.windows.1 (sample)' },
        gh: { found: true, version: 'gh version 2.80.0 (sample)', signedIn: true }
      }
    },
    async gitInfo(projectId: string) {
      return structuredClone(gitState[projectId] ?? { isRepo: false, changedFiles: 0, files: [] })
    },
    async gitCreateBranch(projectId: string, name: string) {
      const info = gitState[projectId]
      if (!info?.isRepo) throw new Error('This folder is not a Git repository.')
      const branch = name.trim()
      if (!branch) throw new Error('Type a branch name first.')
      if (branch === 'main' || branch === 'master') {
        throw new Error(`Nucleus will not create or push to ${branch}. Choose a feature branch name, for example fix/log-drawer.`)
      }
      if (/\s/.test(branch) || !/^[A-Za-z0-9._/-]+$/.test(branch)) {
        throw new Error('That branch name has characters Git does not allow.')
      }
      info.branch = branch
      info.protected = false
      return structuredClone(info)
    },
    async gitCommitPush(projectId: string, message: string) {
      const info = gitState[projectId]
      if (!info?.isRepo) throw new Error('This folder is not a Git repository.')
      if (info.protected) {
        throw new Error(
          `Nucleus will not commit and push to ${info.branch}. Create a branch first, then commit and push to that branch.`
        )
      }
      if (!info.hasRemote) throw new Error('There is no origin remote to push to.')
      const committed = info.changedFiles > 0
      const changed = info.changedFiles
      if (committed && !message.trim()) throw new Error('Enter a commit message first.')
      const branch = info.branch
      info.changedFiles = 0
      info.files = []
      info.ahead = 0
      return {
        info: structuredClone(info),
        message: committed
          ? `Committed ${changed} ${changed === 1 ? 'file' : 'files'} and pushed ${branch} (sample data).`
          : `Pushed existing commits on ${branch} (sample data).`,
        committed,
        pushed: true
      }
    },
    async listModels(input) {
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
      if (input.kind === 'ollama' || input.kind === 'checker') {
        return sampleOllama(input.baseUrl)
      }
      if (input.kind === 'router') {
        if (settings.router.kind === 'ollama') return sampleOllama(input.baseUrl || settings.router.baseUrl)
        if (settings.router.kind === 'openai-compatible') {
          return {
            ...sampleModels['openai-compatible'],
            source: `${input.baseUrl || settings.router.baseUrl || 'http://127.0.0.1:1234/v1'} (sample)`
          }
        }
        return structuredClone(sampleModels.codex)
      }
      if (input.kind === 'openai-compatible') {
        return {
          ...sampleModels['openai-compatible'],
          source: `${input.baseUrl || 'http://127.0.0.1:1234/v1'} (sample)`
        }
      }
      return structuredClone(sampleModels[input.kind] ?? sampleOllama(input.baseUrl))
    },
    async createChat(projectId: string) {
      const stamp = new Date().toISOString()
      const chat: ChatDetail = {
        id: `demo-chat-${sequence++}`,
        projectId,
        title: 'New chat',
        createdAt: stamp,
        updatedAt: stamp,
        turns: []
      }
      chats.set(chat.id, chat)
      chatMetas.unshift({ id: chat.id, projectId, title: chat.title, createdAt: stamp, updatedAt: stamp })
      return structuredClone(chat)
    },
    async getChat(chatId: string) {
      const chat = chats.get(chatId)
      return chat ? structuredClone(chat) : null
    },
    async sendMessage(input) {
      const chat = chats.get(input.chatId)
      if (!chat) throw new Error('Chat not found.')
      const project = projects.find((item) => item.id === chat.projectId)
      if (project?.missing) throw new Error('The project folder is missing. Locate it before sending a message.')
      if (activeRuns.has(chat.projectId)) {
        throw new Error('A run is already active in this folder. Wait for it to finish or stop it first.')
      }
      const message = input.message.trim()
      if (!message) throw new Error('Type a message first.')
      const withChecks = input.accessMode === 'edit' && settings.checker.enabled
      const checkerModel = settings.checker.model || 'dolphin3:8b'
      const codexModel = settings.models.codex || 'gpt-5.3-codex'
      const codexEffort = settings.efforts.codex || 'high'
      const opencodeModel = settings.models.opencode || 'opencode/grok-code'
      const reviewerModel = settings.reviewer.model || ''

      const turn: Turn = {
        id: `demo-turn-${sequence++}`,
        chatId: chat.id,
        userMessage: message,
        createdAt: new Date().toISOString(),
        accessMode: input.accessMode,
        phase: 'checking',
        status: 'running',
        checks: [],
        tasks: [],
        board: [],
        messages: [],
        findings: [],
        fixRounds: [],
        intentState: 'planning'
      }
      const runOptions = input.options
      if (runOptions && (runOptions.effort || Object.keys(runOptions.providers).length > 0 || runOptions.budgetMinutes > 0 || runOptions.budgetPoolHours > 0)) {
        turn.options = structuredClone(runOptions)
      }
      if (runOptions && (runOptions.budgetMinutes > 0 || runOptions.budgetPoolHours > 0)) {
        turn.budget = { minutes: runOptions.budgetMinutes, poolHours: runOptions.budgetPoolHours }
      }
      if (input.accessMode === 'edit') {
        turn.worktrees = [
          {
            agent: 'codex',
            branch: `nucleus/codex-${turn.id.slice(-4)}`,
            path: `C:\\Users\\dajin\\Projects\\${project?.name ?? 'project'}\\.nucleus-worktrees\\codex-${turn.id.slice(-4)}`,
            baseSha: 'sample',
            state: 'active',
            files: [],
            startedAt: new Date().toISOString()
          }
        ]
      }
      chat.turns.push(turn)
      if (chat.title === 'New chat') chat.title = message.length > 56 ? `${message.slice(0, 56).trimEnd()}…` : message
      chat.updatedAt = turn.createdAt
      const metaItem = chatMetas.find((item) => item.id === chat.id)
      if (metaItem) {
        metaItem.title = chat.title
        metaItem.updatedAt = chat.updatedAt
      }

      const run: DemoRun = { chat, turn, timers: [] }
      let fixStartedAt = 0
      activeRuns.set(chat.projectId, run)
      emit({ type: 'turn', chatId: chat.id, turn: cloneTurn(turn) })

      const later = (ms: number, fn: () => void): void => {
        run.timers.push(
          setTimeout(() => {
            if (activeRuns.get(chat.projectId) !== run) return
            fn()
          }, ms)
        )
      }
      const emitTurn = (): void => emit({ type: 'turn', chatId: chat.id, turn: cloneTurn(turn) })
      const pushMessage = (from: string, to: string, text: string): void => {
        turn.messages = [
          ...(turn.messages ?? []),
          { id: `demo-msg-${sequence++}`, from, to, text, createdAt: new Date().toISOString() }
        ]
      }
      const setBoard = (id: string, patch: Partial<BoardItem>): void => {
        turn.board = (turn.board ?? []).map((item) => (item.id === id ? { ...item, ...patch } : item))
      }

      const startProgression = (): void => {
      later(550, () => {
        turn.checks = structuredClone(checks)
        turn.phase = 'routing'
        turn.tasks = AGENT_IDS.map((agent) => {
          const check = checks.find((item) => item.agent === agent)!
          if (!check.available) {
            return {
              agent,
              state: 'skipped',
              stateReason: check.skipReason,
              output: '',
              usageAtStart: structuredClone(check.usage)
            }
          }
          return {
            agent,
            state: 'pending',
            stateReason: 'Ready for the router.',
            output: '',
            usageAtStart: structuredClone(check.usage)
          }
        })
        emitTurn()
      })

      later(1500, () => {
        turn.phase = 'running'
        turn.router = {
          label: `Codex · ${codexModel} · ${settings.router.effort || 'medium'}`,
          summary:
            'OpenCode checks the project first, Codex makes the change, and Freebuff reviews the result.',
          durationMs: 1900,
          logId: 'demo-router-log'
        }
        const board: BoardItem[] = [
          { id: 'T1', title: 'Inspect the request against the project', owner: 'opencode', status: 'working', note: 'Checking files first.' },
          { id: 'T2', title: 'Make the requested change', owner: 'codex', status: 'open', note: '' },
          { id: 'T3', title: 'Review the changed files', owner: 'freebuff', status: 'open', note: '' }
        ]
        if (withChecks) {
          board.push({
            id: 'T4',
            title: 'Run local checks and a short sanity review',
            owner: 'checker',
            status: 'open',
            note: ''
          })
        }
        turn.board = board
        turn.tasks = turn.tasks.map((task): TurnTask => {
          if (task.state !== 'pending') return task
          if (task.agent === 'opencode') {
            return {
              ...task,
              role: 'research',
              title: 'Inspect the request against the project',
              difficulty: 'light',
              routingWhy: 'Light research: OpenCode is fast for file lookups and short summaries.',
              state: 'working',
              stateReason: undefined,
              logId: 'demo-opencode-log',
              startedAt: new Date().toISOString(),
              model: opencodeModel
            }
          }
          if (task.agent === 'codex') {
            return {
              ...task,
              role: 'work',
              title: 'Make the requested change',
              difficulty: 'deep',
              routingWhy: 'Deep code work: Codex is the strongest ready agent for hard reasoning and risky edits.',
              worktree: turn.worktrees?.[0]?.branch,
              worktreePath: turn.worktrees?.[0]?.path,
              state: 'waiting',
              stateReason: 'Waiting for research notes.',
              logId: 'demo-codex-log',
              model: codexModel,
              effort: codexEffort
            }
          }
          if (task.agent === 'freebuff') {
            return {
              ...task,
              role: 'review',
              title: 'Review the changed files',
              difficulty: 'deep',
              routingWhy: 'Review: Freebuff is your preferred reviewer and was free for this run. It did not write the work, so it can check it fresh.',
              state: 'waiting',
              stateReason: 'Waiting for the change.',
              logId: 'demo-freebuff-log',
              model: reviewerModel
            }
          }
          return { ...task, state: 'not_needed', stateReason: 'The router did not assign work to this agent.' }
        })
        emitTurn()
      })

      later(3000, () => {
        const opencode = turn.tasks.find((task) => task.agent === 'opencode')
        const codex = turn.tasks.find((task) => task.agent === 'codex')
        if (opencode) {
          opencode.state = 'done'
          opencode.durationMs = Math.max(400, Date.now() - new Date(opencode.startedAt ?? new Date().toISOString()).getTime())
          opencode.output =
            'I checked the request against the project folder. The next agent has a clear target and no conflicting edits are needed.'
        }
        if (codex) {
          codex.state = 'working'
          codex.stateReason = undefined
          codex.startedAt = new Date().toISOString()
        }
        addDemoNote(chat.projectId, 'opencode', 'App.tsx holds the composer send path; the change is local and small.')
        setBoard('T1', { status: 'done', note: 'Found the target files and left a note for Codex.' })
        setBoard('T2', { status: 'working', note: 'Editing files.' })
        pushMessage('opencode', 'codex', 'Start in src/renderer/src/App.tsx. The change is small and local.')
        emitTurn()
      })

      later(4400, () => {
        const codex = turn.tasks.find((task) => task.agent === 'codex')
        const freebuff = turn.tasks.find((task) => task.agent === 'freebuff')
        if (codex) {
          codex.state = 'done'
          codex.durationMs = Math.max(600, Date.now() - new Date(codex.startedAt ?? new Date().toISOString()).getTime())
          turn.worktrees = (turn.worktrees ?? []).map((tree) =>
            tree.agent === 'codex'
              ? {
                  ...tree,
                  state: 'done',
                  commitSha: 'sample01',
                  files: ['src/renderer/src/App.tsx'],
                  note: 'Committed one sample commit to the agent branch (sample data).',
                  finishedAt: new Date().toISOString()
                }
              : tree
          )
          codex.output =
            'Done in the sample run.\n\n- The work task completed.\n- The board has a note for the reviewer.\n\nThis is sample data for the browser preview. Run the desktop app to use your real agents.'
        }
        addDemoNote(chat.projectId, 'codex', 'Requested change saved in App.tsx; ready for check.')
        setBoard('T2', { status: 'done', note: 'Change ready in the working tree.' })
        pushMessage('codex', 'freebuff', 'Change is ready. Please review the diff.')
        if (freebuff) {
          if (withChecks) {
            freebuff.state = 'waiting'
            freebuff.stateReason = 'Waiting for the local checker.'
            setBoard('T3', { status: 'blocked', note: 'Waiting for the local checker.' })
            setBoard('T4', { status: 'working', note: 'Running typecheck, lint, test and build.' })
            turn.checker = {
              state: 'working',
              model: checkerModel,
              note: 'Running the project scripts, then a short sanity review.',
              commands: [],
              logId: 'demo-live-checker-log',
              startedAt: new Date().toISOString()
            }
          } else {
            freebuff.state = 'working'
            freebuff.stateReason = undefined
            freebuff.startedAt = new Date().toISOString()
            setBoard('T3', { status: 'working', note: 'Reviewing the diff.' })
          }
        }
        turn.router = {
          ...turn.router!,
          summary: withChecks
            ? 'OpenCode mapped the project, Codex made the change, and the local checker is running the scripts before Freebuff reviews.'
            : 'OpenCode mapped the project, Codex made the change, and Freebuff is reviewing the result.'
        }
        emitTurn()
      })

      if (withChecks) {
        later(5600, () => {
          const freebuff = turn.tasks.find((task) => task.agent === 'freebuff')
          const codex = turn.tasks.find((task) => task.agent === 'codex')
          turn.checker = {
            state: 'done',
            model: checkerModel,
            note: '4 scripts found. 3 passed, 1 failed. The model review names one stale test.',
            output:
              'Short sanity review:\n\nThe failing test expects the old branch label. Update the expected value in the fixture and re-run the tests. Nothing else in the diff looks risky.',
            startedAt: turn.checker?.startedAt,
            durationMs: Math.max(500, Date.now() - new Date(turn.checker?.startedAt ?? new Date().toISOString()).getTime()),
            logId: 'demo-live-checker-log',
            commands: [
              { name: 'typecheck', command: 'npm run typecheck --silent', code: 0, durationMs: 1400, output: '' },
              { name: 'lint', command: 'npm run lint --silent', code: 0, durationMs: 900, output: '' },
              {
                name: 'test',
                command: 'npm run test --silent',
                code: 1,
                durationMs: 2300,
                output: 'FAIL src/renderer/src/format.test.ts > routerLabel > adds the effort level\nExpected: Codex · gpt-5.3-codex · high\nReceived: Codex · default model\n\nTests  1 failed | 11 passed (12)'
              },
              { name: 'build', command: 'npm run build --silent', code: 0, durationMs: 1500, output: '' }
            ]
          }
          setBoard('T4', { status: 'done', note: 'One failing test and one small fix suggested.' })
          setBoard('T3', { status: 'blocked', note: 'Waiting on fix round 1.' })
          addDemoNote(chat.projectId, 'checker', 'Local check: test failed in format.test.ts; a stale expected label.')
          addDemoNote(chat.projectId, 'freebuff', 'Fault: format.test.ts expects the old branch label; update the fixture and rerun tests.', {
            pinned: true,
            pinnedBy: 'freebuff'
          })
          pushMessage('freebuff', 'codex', 'The local checker found one failing test. Fix round 1: update the fixture it names, then re-run the tests.')
          fixStartedAt = Date.now()
          if (codex) {
            codex.state = 'working'
            codex.title = 'Fix round 1: update the test fixture'
            codex.stateReason = undefined
            codex.startedAt = new Date().toISOString()
          }
          if (freebuff) {
            freebuff.state = 'waiting'
            freebuff.stateReason = 'Waiting to verify the fix.'
          }
          turn.fixRounds = [
            {
              round: 1,
              from: 'freebuff',
              to: 'codex',
              instructions: 'Fix the stale expected label in src/renderer/src/format.test.ts, then re-run the test script.',
              state: 'working',
              logId: 'demo-fix-log',
              startedAt: new Date().toISOString()
            }
          ]
          emitTurn()
        })

        later(6800, () => {
          const codex = turn.tasks.find((task) => task.agent === 'codex')
          const freebuff = turn.tasks.find((task) => task.agent === 'freebuff')
          if (codex) {
            codex.state = 'done'
            codex.title = 'Make the requested change and apply fix round 1'
            codex.output = `${codex.output}\n\n### Fix round 1\n\nUpdated the expected label in \`format.test.ts\`. Re-ran the tests: **12 passed, 0 failed**.`
          }
          if (freebuff) {
            freebuff.state = 'done'
            freebuff.stateReason = undefined
            freebuff.durationMs = 1400
            freebuff.output =
              'Reviewed the diff and the local checker output.\n\n### Fix round 1\n\nVerified the one-line test fix. The test passes and the change is limited to the fixture. Fix accepted.'
          }
          const verifyStart = new Date(Date.now() - 800).toISOString()
          turn.fixRounds = (turn.fixRounds ?? []).map((round) =>
            round.round === 1
              ? {
                  ...round,
                  state: 'done',
                  result: 'Updated the expected value in the test fixture. All tests pass now.',
                  reviewNote:
                    'Verified the fixture change. The re-run test passes and the diff is limited to the test. Fix accepted.',
                  reviewLogId: 'demo-verify-log',
                  fixDurationMs: Math.max(300, Date.now() - fixStartedAt - 800),
                  verifyStartedAt: verifyStart,
                  verifyDurationMs: 800
                }
              : round
          )
          addDemoNote(chat.projectId, 'codex', 'Fix round 1 updated the expected label in format.test.ts; tests now pass.')
          addDemoNote(chat.projectId, 'freebuff', 'Verified fix round 1; the fix is accepted.')
          setBoard('T3', { status: 'done', note: 'Reviewer verified the fix in round 1.' })
          pushMessage('codex', 'freebuff', 'Fixture updated. Ready for your check.')
          pushMessage('freebuff', 'codex', 'Fix round 1 verified. Accepted.')
          turn.router = {
            ...turn.router!,
            summary: 'OpenCode mapped the project, Codex made the change, the checker found a stale test, and Freebuff verified the fix.'
          }
          finish(chat, turn)
        })
      } else {
        later(5600, () => {
          const freebuff = turn.tasks.find((task) => task.agent === 'freebuff')
          if (freebuff) {
            freebuff.state = 'done'
            freebuff.durationMs = Math.max(500, Date.now() - new Date(freebuff.startedAt ?? new Date().toISOString()).getTime())
            freebuff.output =
              'Reviewed the result in sample mode. No blocking issues found.\n\nSwitch to **Edit files** and send again to see the local checker and a fix round.\n\nThis is sample data for the browser preview.'
          }
          addDemoNote(chat.projectId, 'freebuff', 'Reviewed the sample result; no blocking issues found.')
          setBoard('T3', { status: 'done', note: 'Review complete with no blocking issues.' })
          pushMessage('freebuff', 'opencode', 'Review complete. No blocking issues.')
          finish(chat, turn)
        })
      }

      }

      const briefEntry = {
        turn,
        emitTurn,
        start: (): void => {
          briefWaiters.delete(turn.id)
          startProgression()
        }
      }
      briefWaiters.set(turn.id, briefEntry)
      const effort = runOptions?.effort || (settings.router.kind === 'codex' ? settings.router.effort : '') || ''
      const plannedBrief = demoBrief(message, effort)
      const autoStart = (): void => {
        later(1600, () => {
          if (briefWaiters.get(turn.id) !== briefEntry) return
          if (turn.intentState !== 'ready') return
          if (heldBriefs.has(turn.id)) {
            autoStart()
            return
          }
          turn.intentState = 'running'
          emitTurn()
          briefEntry.start()
        })
      }
      later(300, () => {
        turn.intent = plannedBrief
        turn.intentState = plannedBrief.question ? 'needs_answer' : 'ready'
        emitTurn()
        if (!plannedBrief.question) autoStart()
      })

      return { turnId: turn.id, chatId: chat.id, projectId: chat.projectId }
    },
    async resolveBrief(turnId, response) {
      const apply = (target: Turn): void => {
        if (!target.intent) throw new Error('The brief is still being read.')
        if (response.action === 'answer') {
          target.intent = answerBrief(target.intent, response.answer || target.intent.defaultAnswer || '')
        } else if (response.action === 'edit' && response.brief) {
          target.intent = applyBriefEdit(target.intent, response.brief)
        } else if (target.intent.question) {
          target.intent = answerBrief(target.intent, target.intent.defaultAnswer || '')
        }
        target.intentState = 'running'
      }
      const waiter = briefWaiters.get(turnId)
      if (waiter) {
        briefWaiters.delete(turnId)
        heldBriefs.delete(turnId)
        apply(waiter.turn)
        waiter.emitTurn()
        waiter.start()
        return cloneTurn(waiter.turn)
      }
      // Static sample turn (the question case on load): update it in place.
      for (const chat of chats.values()) {
        const found = chat.turns.find((item) => item.id === turnId)
        if (!found) continue
        apply(found)
        const chatMeta = chatMetas.find((item) => item.id === chat.id)
        emit({
          type: 'done',
          chatId: chat.id,
          turn: cloneTurn(found),
          chat: chatMeta
            ? structuredClone(chatMeta)
            : { id: chat.id, projectId: chat.projectId, title: chat.title, createdAt: chat.createdAt, updatedAt: chat.updatedAt }
        })
        return cloneTurn(found)
      }
      throw new Error('This run is no longer waiting for a brief.')
    },
    async holdBrief(turnId, held) {
      if (held) heldBriefs.add(turnId)
      else heldBriefs.delete(turnId)
    },
    async cancelRun(turnId: string) {
      let found: DemoRun | undefined
      for (const run of activeRuns.values()) {
        if (run.turn.id === turnId) found = run
      }
      if (!found) return
      for (const timer of found.timers) clearTimeout(timer)
      found.timers = []
      const { chat, turn } = found
      turn.tasks = turn.tasks.map((task) =>
        task.state === 'working' || task.state === 'waiting' || task.state === 'pending'
          ? { ...task, state: 'skipped', stateReason: 'Stopped by you.' }
          : task
      )
      turn.fixRounds = (turn.fixRounds ?? []).map((round) =>
        round.state === 'working' ? { ...round, state: 'skipped', error: 'Stopped by you.' } : round
      )
      if (turn.checker && turn.checker.state === 'working') {
        turn.checker = { ...turn.checker, state: 'skipped', note: 'Stopped by you.' }
      }
      turn.error = 'Run stopped by you.'
      finish(chat, turn)
    },
    async saveSettings(input) {
      if (input.router.kind !== 'codex' && !input.router.model.trim()) {
        throw new Error(
          input.router.kind === 'ollama'
            ? 'Choose an Ollama model or type its name before saving.'
            : 'Enter a model name for the OpenAI-compatible router.'
        )
      }
      try {
        const url = new URL(input.checker.baseUrl.trim() || OLLAMA_BASE_URL)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol')
      } catch {
        throw new Error('Enter a valid Ollama base URL for the local checker, for example http://localhost:11434.')
      }
      settings = {
        ...settings,
        router: { ...input.router },
        agentPaths: { ...input.agentPaths },
        models: { ...input.models },
        efforts: { ...input.efforts },
        reviewer: { ...input.reviewer },
        checker: { ...input.checker },
        taskHourCap: Number.isFinite(input.taskHourCap) && input.taskHourCap >= 0 ? input.taskHourCap : settings.taskHourCap,
        autoGitInit: input.autoGitInit !== false,
        enabledAgents: [...settings.enabledAgents]
      }
      if (input.clearApiKey) hasRouterKey = false
      if (input.apiKey?.trim()) hasRouterKey = true
      return { state: state(), checks: structuredClone(checks) }
    },
    async setQuickSettings(input) {
      if (input.enabledAgents) settings.enabledAgents = AGENT_IDS.filter((id) => input.enabledAgents!.includes(id))
      if (input.routerKind) {
        settings.router.kind = input.routerKind
        if (input.routerKind === 'ollama' && !settings.router.baseUrl.trim()) settings.router.baseUrl = OLLAMA_BASE_URL
      }
      if (typeof input.taskHourCap === 'number' && Number.isFinite(input.taskHourCap) && input.taskHourCap >= 0) {
        settings.taskHourCap = Math.min(168, Math.round(input.taskHourCap * 100) / 100)
      }
      return state()
    },
    async freebuffPoolToday(): Promise<FreebuffPool> {
      return {
        date: dayKey(),
        limitHours: 30,
        measuredHours: 7.4,
        reportedHours: null,
        rateLabel: '1.5×',
        rateModel: 'deepseek-v3.1',
        note: 'Sample data for the preview. Freebuff does not report pool usage; the meter shows task time that Nucleus measured today.',
        sample: true
      }
    },
    async archiveNotes(projectId: string, noteIds?: string[]) {
      const ids = noteIds ? new Set(noteIds) : null
      const stamp = new Date().toISOString()
      for (const note of demoNotes) {
        if (note.projectId !== projectId || note.archived) continue
        if (ids && !ids.has(note.id)) continue
        note.archived = true
        note.archivedAt = stamp
      }
      return notesFor(projectId)
    },
    async restoreNote(projectId: string, noteId: string) {
      const note = demoNotes.find((item) => item.projectId === projectId && item.id === noteId)
      if (note) {
        note.archived = false
        note.archivedAt = undefined
      }
      return notesFor(projectId)
    },
    async mergeWorktree(turnId: string, agent: AgentId) {
      for (const chat of chats.values()) {
        const turn = chat.turns.find((item) => item.id === turnId)
        if (!turn) continue
        const tree = turn.worktrees?.find((item) => item.agent === agent)
        if (!tree) throw new Error('This turn has no worktree branch for that agent.')
        if (tree.state === 'undone') throw new Error('This agent turn was undone. There is nothing to merge.')
        tree.state = 'merged'
        tree.note = `Merged ${tree.branch} into the project branch (sample data).`
        return { turn: cloneTurn(turn), message: tree.note }
      }
      throw new Error('Turn not found.')
    },
    async undoWorktree(turnId: string, agent: AgentId) {
      for (const chat of chats.values()) {
        const turn = chat.turns.find((item) => item.id === turnId)
        if (!turn) continue
        const tree = turn.worktrees?.find((item) => item.agent === agent)
        if (!tree) throw new Error('This turn has no worktree branch for that agent.')
        tree.state = 'undone'
        tree.commitSha = undefined
        tree.files = []
        tree.note = `Rolled back ${tree.branch} to before the agent's turn (sample data).`
        return { turn: cloneTurn(turn), message: tree.note }
      }
      throw new Error('Turn not found.')
    },
    async retryPairMerge(turnId: string) {
      for (const chat of chats.values()) {
        const turn = chat.turns.find((item) => item.id === turnId)
        if (!turn) continue
        const pair = turn.pair
        if (!pair?.mainAgent || !pair?.partner) throw new Error('This turn has no paired branches to merge.')
        const agents = [pair.mainAgent, pair.partner]
        const trees = (turn.worktrees ?? []).filter((item) => agents.includes(item.agent) && item.state === 'done')
        if (trees.length === 0) throw new Error('There are no finished paired branches left to merge.')
        for (const tree of trees) {
          tree.state = 'merged'
          tree.mergedIntoProject = true
          tree.note = `Merged ${tree.branch} into the project branch (sample data).`
        }
        const branches = trees.map((tree) => tree.branch)
        const note = `Retried and merged ${branches.join(' and ')} into the project branch with no conflict (sample data).`
        turn.pair = { ...pair, state: 'merged', mergedBranches: branches, mergedNote: note, conflictFiles: undefined, conflictMessage: undefined, reason: undefined }
        return { turn: cloneTurn(turn), message: note }
      }
      throw new Error('Turn not found.')
    },
    async listSkills() {
      return structuredClone(demoSkills)
    },
    async addSkill(repo: string) {
      const parsed = repoFromInput(repo)
      const id = parsed.fullName.toLowerCase()
      if (!demoSkills.some((skill) => skill.id === id)) {
        demoSkills = [
          ...demoSkills,
          {
            id,
            owner: parsed.owner,
            repo: parsed.repo,
            url: `https://github.com/${parsed.fullName}`,
            name: parsed.repo,
            description: 'Sample skill saved from a GitHub link in the preview.',
            path: `sample-${parsed.repo}`,
            files: ['SKILL.md'],
            enabledFor: [...AGENT_IDS],
            addedAt: new Date().toISOString()
          }
        ]
      }
      return structuredClone(demoSkills)
    },
    async removeSkill(skillId: string) {
      demoSkills = demoSkills.filter((skill) => skill.id !== skillId)
      return structuredClone(demoSkills)
    },
    async toggleSkillAgent(skillId: string, agent: AgentId) {
      demoSkills = demoSkills.map((skill) =>
        skill.id === skillId
          ? {
              ...skill,
              enabledFor: skill.enabledFor.includes(agent)
                ? skill.enabledFor.filter((item) => item !== agent)
                : AGENT_IDS.filter((item) => item === agent || skill.enabledFor.includes(item))
            }
          : skill
      )
      return structuredClone(demoSkills)
    },
    async getLog(logId: string) {
      const content = logs[logId]
      if (!content) throw new Error('No log was saved for this step.')
      return {
        logId,
        path: `C:\\Users\\dajin\\AppData\\Roaming\\Nucleus\\logs\\${logId}.log`,
        content,
        truncated: false
      }
    },
    onRunEvent(callback) {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }
  }
}
