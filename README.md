# Nucleus

Nucleus is a local Windows desktop cockpit for coding agents. You connect a real folder or clone a GitHub repo, write one message, and a router model splits the work across up to four local CLIs: Codex, OpenCode, Antigravity and Freebuff. Each agent has a real sign-in, a status card, parsed output and its own log.

This is the eighth pass, on branch `feat/agent-fidelity` from `feat/pair-freebuff` (0fffb11). It makes a working agent get what it gets when you ask it directly: edit mode by default, no silent model or effort cut, the exact user message with a short brief, a tighter split rule, and the real project folder for a single editing agent.

## What is new on feat/agent-fidelity

1. **Edit mode by default.** A new chat starts in `Edit files`, so a build request lets the agent edit and run. Codex edit runs get network access inside the workspace sandbox. Antigravity edit runs use `--mode auto` (the CLI default where it is available). The per-run Antigravity settings file now keeps the user's own allow, ask and deny rules and adds python and ffmpeg rules.
2. **No silent model or effort cut.** Auto leaves model and effort empty, so each CLI uses its own default. The per-provider and slider choices still apply when you pick them. A work run now has 60 minutes instead of 15.
3. **The agent gets the real request.** The worker prompt puts the user's exact message first, then the short brief, then the team plan. The instructions from the team plan are marked as a guide. The long limiting rules are gone, and the role line says to build, run and check the result and use the agent's own tools, skills and project rules.
4. **Tighter split rule.** A single creative deliverable (motion video, animation, logo, poster, image, song and the like) is never split. Two requirements alone are not enough: the task must name separate files or clear separate parts. The router is told the same rule.
5. **Real folder for one editing agent.** A worktree is made only when editing runs in parallel (a split or a pair). One editing agent runs in the project folder, so its project rules, config, skills and output are there when it finishes.

## What is new on feat/pair-freebuff

1. **Why there was no parallel work before.** One coding task went to one work task in the router plan. In edit mode each work task got a worktree, but a single work task is one agent, so the other agents stayed idle. The router also tells the model to use one work task, and old merges waited for a click. Nothing sent the same coding task to two agents at the same time.
2. **Split step.** After the brief is ready and the run starts in `Edit files`, a split step cuts the main edit task into Part A and Part B. Each part names the files or areas it owns, and the two parts never share a file. The app splits by the brief requirements only when the task names separate files or clear separate parts, or by the file list when the brief has no requirements. A single creative deliverable is never split. A model proposal is also checked: a file claimed by both parts is dropped from both, the rest is kept, and an empty part or a missing part is rejected and the app falls back to the requirement split. Code is in `src/main/split.ts`.
3. **Pairing rule.** The partner is picked in `src/main/pairing.ts`:
   - **Codex or Antigravity** as the chosen coding agent pairs with **Freebuff** when Freebuff is ready. The chosen agent takes Part A in its own worktree, Freebuff takes Part B in its own worktree, and both start at the same time.
   - **Freebuff** as the chosen agent pairs with **OpenCode** only when OpenCode is ready. Otherwise it works alone.
   - OpenCode as the chosen agent does not pair.
   Each agent gets only its own part plus the shared brief and chat context. The whole task is never sent to both agents.
4. **What it will not split.** A one-file task, or one clear change that names no files, is not split. The split card in `Work` says why, and the main agent does it alone.
5. **Fallback.** When Freebuff is at a usage limit, not signed in or not ready, or when it fails to start its half, the main agent does the whole task alone in its worktree and the UI says why. When the main agent fails and Freebuff finishes Part B, the run is marked incomplete and says the other half is missing. A run with a missing half is never shown as done.
6. **Work view.** The `Work` → `Table` view has a `Paired work` panel with both parts side by side: agent name, `Part A` or `Part B`, the files or areas it owns, and its live state. The agent seats also show the part and its owned files.
7. **Auto-merge.** When a paired run ends with both halves done and the merge is clean, Nucleus merges both worktree branches into the project's current branch by itself, with no click, and the `Paired work` panel says what was merged. It never pushes to GitHub. On a real shared-file conflict the merge stops, nothing is merged, and the panel shows the file in plain words with `Retry merge` or `Undo both turns`. The existing manual `Merge branch` and `Undo agent turn` buttons still work for single-agent runs.
8. **Antigravity headless permissions.** `agy` cannot ask for permission in headless mode and auto-denies commands. For edit work runs, Nucleus now writes a per-run settings file and passes it with `--settings` (session only, never saved to disk). It allows only narrow command rules for `git`, `node`, `npm`, `npx`, the project's package manager, and the first tool of the project's own `build`, `test`, `lint` and `typecheck` scripts. It does not use `--dangerously-skip-permissions` or `command(*)`. If `agy` still denies a command, the error names the command and the exact rule to add under `permissions.allow` in `~/.gemini/antigravity-cli/settings.json`. Code is in `src/main/agyPermissions.ts`.

## What is new on v3 (intent brief)

The intent brief work is on top of the sixth pass, branch `feat/v3-all` (the v3 intent brief step merged with `feat/router-fix`). Before any agent gets work, Nucleus now reads the message and writes a short intent brief of what you really want, then runs from that brief. The router fix is included: `difficulty` is in the router schema `required` list, the router, the intent read and every Codex run pass `-c approval_policy="never"`, agent and intent failures show plain-word errors, and stdin errors are guarded. All v2 features and the new interface below stay in place.

1. **An intent step at the start of every message.** A small planning call reads your message, recent chat, the notes board, the README start and the last five git commits. It writes a brief card at the top of the turn: **What you want** (one line), **Requirements** (3 to 5 concrete items), **Done looks like**, the **Assumptions** it made, and at most one question. Code is in `src/shared/intent.ts` and `src/main/intent.ts`.
2. **The whole run works from the brief.** The router, main worker prompt, fix prompt, verify prompt, reviewer, and local checker all get the brief as plain text (`briefForPrompt`). Routing rules and agent prompts are otherwise unchanged.
3. **One question at most.** If something is truly unclear and the guess would change the work, the run stops and asks one short question in the card, with a default answer (`Use default`) or a typed answer. If the message is clear enough, Nucleus shows the brief and goes on.
4. **Edit before work starts.** The brief card has `Let it run` and `Edit brief`. In edit mode, change the line, requirements, done line and assumptions, then press `Send it`; the run uses the edited brief and drops the question. If you do nothing while the card says it is ready, the run starts on its own from the brief (about 3 seconds). The card also opens the `Intent log`.
5. **Deep think.** The overall effort control under the message box is now a slider labelled `Deep think`, with the current level shown beside it. Auto is the default; low/instant gives a **Quick read** (one line only, no lists, no question); medium gives the normal brief; high/xhigh/max gives a **Deep read** with more requirements, risks and edge cases.
6. **A failed intent read never blocks the run.** If the planning call fails or times out, Nucleus uses your message as a one-line brief, writes the plain-word error in the intent log, and continues. The intent read uses the same never-approval Codex call as the router, so it cannot hang on an approval prompt.


## What is new on v2 (kept in the new layout)

1. **Routing that shares the work.** The router model still reads the request and writes the tasks. A routing policy then hands each task to the agent that fits it: deep work and deep review to Codex or Freebuff, light work and research to OpenCode or Antigravity, and small checks to the local 8B checker. A plan that sends every task to Codex is spread across the ready agents. Each task shows a plain `Why:` line in the work table, and each skipped agent shows its reason (usage limit, not signed in, no fit model, turned off, and so on).
2. **Parallel work with Git worktrees.** In `Edit files` mode, each editing agent gets its own Git worktree folder and branch (`nucleus/<agent>-<turn>`) from the project HEAD. Editing agents then run at the same time without touching the same files. Nucleus commits each agent turn to its branch. The `Agent branches` panel shows each branch and its changed files, with `Merge branch` and `Undo agent turn`. `Undo agent turn` rolls that agent's branch back to the commit before its turn. A single-agent branch stays unmerged until you click `Merge branch`; a paired run merges both branches by itself when both halves finish cleanly (see the seventh pass above). When the folder is not a Git repository with a commit, agents share the project folder and run one at a time, and the run says why.
3. **Effort slider in the chat.** Under the message box: one «Deep think» slider for the whole task, a «Budget» in minutes, a «Pool» limit in measured pool hours, and «Models per provider» to pick a model and effort for each provider. Provider values win over the overall effort; empty fields fall back to Settings. The choice is kept between app runs.
4. **Task budget.** A task stops after X minutes or X measured pool hours, set per task in the chat. Pool hours come only from time Nucleus measured; no provider number is invented. The stop reason is written on the turn and the work table.
5. **Automatic fallback.** When an agent fails or hits a usage limit, the next best ready free agent takes the task. The failed agent keeps its row with the reason, the new row says `Switched from …`, and a message is added to the transcript. A task switches at most once.
6. **GitHub skills.** Paste a GitHub repo link of a skill (a folder with a `SKILL.md` file) in the `Skills list` panel. Nucleus clones a copy into its data folder, reads the name and description, and adds the skill text to the prompt of each agent you switch on. You can turn each skill on or off per agent and remove it.

This is the fourth pass: a full interface redesign on top of the first three passes (folders as projects, Git, model and effort pickers, routing, the team thread, the local checker and fix rounds, the work table, the pool meter with a soft task cap and the shared notes board). No feature was removed.

**Sample-data preview (public, no install):** https://nucleus-sample-preview-3-vub9yt-preview.freebuff.site

The preview uses sample data only and the header shows `SAMPLE DATA`. The `Make the app start faster` chat opens in `Chat` with the question case: a brief card and one question with a default answer. The `Fix the Windows build and have it verified` chat shows a full brief card (`Deep read`) above its run. Under the message box in `Chat` are the `Deep think`, `Budget`, `Pool` and `Models per provider` controls. Send a message with `Edit files` in the sample to see a live brief: a clear message shows the brief with `Let it run` and `Edit brief` and starts on its own; a message such as `Make the tests faster` shows the question case. In sample mode, click `Connect folder` to see the auto-git message, and open `Settings` → `Git and GitHub` for the switch. Click `Work` in the chat header for three tabs: `Table` (six seats with `Why:` and `Branch:` lines, a moving handoff card, the last four cards passed, and the `Agent branches` panel), `Pool` (Freebuff pool meter, task total and soft-cap warning) and `Notes` (shared notes board with `Archive`, `Clear board` and `Show archived`, plus the GitHub `Skills list` panel). Choose `Edit files` in `Chat` and send a message to watch a live run. Folder pickers, clone and Git actions are simulated in the preview.

## What changed in the auto-git follow-up

When you connect a folder that is not a Git repository, Nucleus now makes it one on its own: it runs `git init` in that folder, writes a safe `.gitignore` (`node_modules/`, `dist/`, `out/`, `build`, logs, `.env`, `.nucleus-worktrees/` and other common junk) and saves a first commit of the current files. The toast and the run log say: `Made this folder a git repo and saved a first commit, so agents can work in parallel.` A folder that is already a repo is not changed. If Git is missing or a step fails, Nucleus shows the reason in plain words and the run continues in shared-folder, one-at-a-time mode. Nucleus never pushes, never adds or changes a remote, never rewrites history and never touches a folder outside the one you connected. The switch `Set up git automatically in new folders` is in `Settings` → `Git and GitHub` and is on by default.

## What changed in the fourth pass

1. **New look.** A calm ink palette with one seafoam accent, flat cards instead of nested boxes, a clear type scale and more space between things. Small uppercase labels, repeated badges and monograms on every block are gone. The Nucleus mark and wordmark stay ours; no other product's assets or logos are used.
2. **One place for the main thing.** The main pane is now `Chat` or `Work`, switched by a segmented control in the chat header. `Chat` holds the run plan, team thread, agent cards, agent rail and the prompt box, centered in a column with room around it. The prompt box lives only in `Chat` and no longer floats over other views. A chat with no runs yet always opens in `Chat`.
3. **Where the secondary things went.** `Work` has three tabs: `Table` (work table seats and passed cards), `Pool` (Freebuff pool meter, `This task`, `Soft cap per task` and the per-step table) and `Notes` (shared notes board). A note count badge sits on `Notes` and on `Work` in the chat header. Settings stays at the bottom of the sidebar and now has a section list on the left (Router, Agents, Reviewer, Local checker, Pool and budget, Connected folders, Git and GitHub, Agent paths) with the save bar always at the bottom. Git stays behind the branch chip in the chat header; logs stay behind each `Log` link. The right agent rail is hidden on narrow windows; the agent picker in the prompt box still lists every agent and its status.
4. **Same data and behavior.** Routing, folders, Git, models, thinking levels, routing rules, the work table, the pool meter, the notes board, logs and settings work as before. The saved `Chat` or `Work` choice is kept between app runs (older saved values still map correctly). A small helper test covers the view and tab labels; the suite now runs 102 tests.

## What changed in the third pass

1. **Work table view.** In `Work` → `Table` (in the third pass: the `Table` button next to `Thread`), six seats show the agent name, status (`Idle`, `Working`, `Waiting`) and current task. Seats that ran show measured hours used; seats with no measured time show `not measured`. Each step sits at one seat: research, work and fix attempts at the worker seat, review and fix verification at the Reviewer seat (agent name in its subtitle), scripts and the local model at the Local checker seat. A card moves seat to seat when work or a note passes: `Note OpenCode → Codex`, `Fix Reviewer · Freebuff → Codex · Fix round 1`. In the sample preview the cards loop; in a real run each card moves once. Clicking a seat with a log opens that log; seats with no log show `No log`. The chosen view is kept between app runs.
2. **Pool meter.** In `Work` → `Pool`, the meter shows the Freebuff daily free pool for today: measured hours of Freebuff tasks today out of the 30 h US daily free plan, a bar, the model rate when known (`Rate not known` otherwise), and `Reported by Freebuff: not measured` because Freebuff does not report pool usage. Sample hours are sample values and the rate is marked `(sample)`. Below it, `This task` adds the measured hours of every step of the run; a step with no usable duration or provider number says `not measured`. A per-step table lists step, agent, pool (`Freebuff daily free pool`, `ChatGPT sign-in (Codex)`, `OpenCode free models`, `Antigravity`, `Local Ollama · no pool`), measured hours and provider usage. `Soft cap per task` sets an hours cap (default `1`, `0` turns the warning off); the UI warns at 80% and past the cap and never stops the run. The same cap is in `Settings` → `Pool and task budget`.
3. **Shared notes board.** In `Work` → `Notes`, one-line notes with agent name and time belong to the project and are stored in `state.json`, so they survive restarts. Agents write notes with a `NOTE:` line; the reviewer pins a fault note with a `FAULT:` line, and a `FIX:` request without `FAULT:` creates a pinned fault note automatically. Duplicate notes (same text after normalizing case, spacing and punctuation) are skipped. Every task starts with the newest notes (pinned included) in the agent digest. `Archive` moves one note to the archive; `Clear board` archives all active notes after a confirm; `Show archived` lists archived notes with `Restore`. Notes from other projects are never shown or given to an agent. The sample build chat has seven active notes, one pinned fault, and a pre-archived note.
4. **Sample preview and source zip.** The sample preview was updated with each pass; the current link is at the top of this file.

## What changed in the second pass

1. **Connected folders.** `Connect folder` opens the native Windows folder picker. Each folder becomes a project; chats belong to it, and every agent runs with that folder as its working directory. Folders are stored in `state.json`. The sidebar and Settings show the full path. A moved or deleted folder is marked `Folder missing`; `Locate folder` re-points the project and keeps its chats.
2. **GitHub repos.** Paste `owner/repo` or a full GitHub link in the sidebar. Nucleus clones it with the `git` and `gh` already on the PC into a folder you pick, then adds it as a project. The sidebar and chat header show the branch and changed-file count. The `Git…` panel lists changed files, creates a branch, and commits and pushes that branch. Commits and pushes to `main` or `master` are refused. Nucleus never stores a GitHub token; see [Git and credentials](#git-and-credentials).
3. **Thinking levels.** The router and each agent have a thinking-level picker. Codex levels come from its model list and pass as `-c model_reasoning_effort=<level>`. Antigravity takes `low` to `max` and gets `--effort <level>`. OpenCode shows the picker disabled; use `#variant` on the model name. Freebuff, Ollama and other local models send no effort value.
4. **Model pickers.** The router, workers, reviewer and checker each have a model slot. Nucleus asks each CLI for its real list where it can: Codex uses its app-server `model/list`, OpenCode uses `opencode models`, Antigravity uses `agy models`. When no list is available, type a name and Nucleus shows the exact value it will use. Ollama is a router and checker option with base URL `http://localhost:11434`. Suggested models: `qwen3-coder-30b-a3b-colibri`, `dolphin3:8b`, `dolphin-mistral:7b`, `qwen3-abliterated:8b`. The separate **local checker** slot runs a small model for build, tests, lint and a short sanity review instead of a full code review.
5. **Routing and parallelism.** The router sends hard reasoning, tricky debugging and deep review to Freebuff (DeepSeek) and Codex (ChatGPT); light work goes to OpenCode and Antigravity. Agents out of usage are skipped. Research and review run at the same time. Work tasks edit one at a time per folder. Two projects in different folders run at the same time.
6. **Shared team thread.** Every agent gets the shared conversation plus a digest of the task board, findings, files touched, changed files and open questions. Agents read and write the board (id, title, owner, status, note), leave messages to a named agent or `all`, and get a handoff chain: research writes notes, the worker acts on them, then the reviewer checks the result and changed files and can send a fix back. The loop stops after **2 fix rounds**. The UI shows the board, messages, local check and fix rounds in one thread.
7. **Local checker.** After an edit run with at least one completed work task, the checker runs the `typecheck`, `lint`, `test`, `build` scripts that exist in the project's `package.json` in that order. Then the local Ollama model reads the results and writes a short sanity review. A failed command or an unreachable model is reported and never fails the run.
8. **Sample preview and source zip.** The second pass published its own sample preview and source zip; each pass keeps its fresh links in the chat message that came with it.

## Requirements

- Windows 11 (target is `C:\Users\dajin`).
- Node.js 20.19+ or 22.12+ with npm.
- The four CLIs you want to use, installed and signed in. Nucleus does not bundle them.
- A Codex sign-in for the default router, or an OpenAI-compatible endpoint, or Ollama.
- Git for Windows and GitHub CLI (`gh`) for repo clone, branch, commit and push.
- Ollama, for the local checker and the local router. Install from https://ollama.com, then pull a model, for example `ollama pull dolphin3:8b`.

## Start the app

The source is on GitHub at https://github.com/dajinbuuuu-alt/Nucleus. Open PowerShell or Command Prompt and clone it first:

```bat
git clone https://github.com/dajinbuuuu-alt/Nucleus.git
cd Nucleus
```

Then install and start:

```bat
npm install
npm run dev
```

`npm install` may warn that install scripts for `node-pty` and `electron-winstaller` are not covered. That is expected: `node-pty` ships Windows prebuilds, and `npmRebuild` is off. The Electron binary downloads on first use.

The browser preview is optional and uses sample data only:

```bat
npm run dev:web
```

Open `http://localhost:3000`. The header shows `SAMPLE DATA`. To rebuild the static sample preview into `site\public`, run `npx vite build --config vite.web.config.ts`.

## Build the Windows installer

Run this on Windows in the project folder:

```bat
npm run dist:win
```

The installer is written to `dist\Nucleus-Setup-1.0.0.exe`. It is not code-signed, so Windows SmartScreen may warn: choose More info, then Run anyway. The build also writes `dist\win-unpacked\Nucleus.exe`.

Checks:

```bat
npm run typecheck
npm test
npm run build
```

`npm test` runs 233 tests in 24 files. The Git and worktree tests use a temporary repository and need `git` on PATH; they skip themselves if Git is not found.

## What to test on Windows

Use a small test folder such as `C:\Users\dajin\Projects\nucleus-smoke`, not an important project. Do these in order.

### 1. Connect a real folder

1. Click `Connect folder` (sidebar or empty state). Pick your test folder.
2. Check the project row shows the name, the full path and (if it is a repo) the branch and changed-file count.
3. Click `New chat`, send a small read-only request such as `List the files in this folder and describe the project in two sentences.`, and send it.
4. Open the agent `Log`. Confirm the working folder is your picked folder.
5. Open `Settings` and scroll to `Connected folders`. Confirm the path is listed.
6. Close and reopen Nucleus. Confirm the project and its chats are still there.
7. In Explorer, rename or delete that folder. Reopen Nucleus. The project row should say `Folder missing`, and the chat pane should explain the problem. Click `Locate folder`, choose the new location, and confirm the project and chats work again.

### 2. Connect a GitHub repo and test Git

First check `git` and `gh` in a terminal:

```bat
git --version
gh --version
gh auth status
```

If `gh auth status` fails, run `gh auth login` once. If a later `git push` asks for a login, run `gh auth setup-git`.

1. In the sidebar, click the GitHub repo icon, paste `owner/repo` or `https://github.com/owner/repo`, and click `Clone repo`.
2. Pick a parent folder when the picker opens. Nucleus clones into `<parent>\<repo>` and selects the new project.
3. Check the sidebar and chat header show the branch and changed-file count. If the clone failed, the toast shows the `gh` error; check `gh auth status` and repo access.
4. Click the Git bar in the chat header to open the `Git…` panel. Check the branch, protected badge (if on `main` or `master`), changed files, and origin.
5. **Refusal test:** on `main` or `master`, the panel shows `Nucleus will not commit and push to main. Create and switch to a branch first.` and disables `Commit and push`. The main process also refuses even if the button were bypassed.
6. In the Git panel, type a branch name such as `fix/smoke-test`, click `Create branch`. Confirm the branch changes and is no longer protected.
7. Make a small edit in a file, open the Git panel, enter a commit message, click `Commit and push`. Confirm the changed count returns to 0 after a successful push, and check the commit on GitHub. A failed push shows the `git` error and a hint to check `gh auth status` / `gh auth setup-git`.

### 3. Models and thinking levels

Open `Settings`.

1. **Router model:** try `Codex CLI`, `Local Ollama` and `OpenAI-compatible endpoint`.
   - Codex: click `Load models`. Check the real model list and the thinking-level choices. Leave the model empty to use your Codex default.
   - Local Ollama: keep `http://localhost:11434` (or type your Ollama URL), click `Load models`, and pick a model such as `qwen3-coder-30b-a3b-colibri` or `dolphin3:8b`. If Ollama is not running, the panel says so; type a model name and check the typed value is shown. Thinking level is disabled with a note.
   - OpenAI-compatible endpoint: enter the base URL and model. The API key is optional for local endpoints and encrypted with Windows credential protection. Take care not to use the key field for GitHub.
2. **Worker models and thinking levels:** for each agent, click `Load models` and try picking a model. Type a custom name and check the line `Using <name> (typed)` shows the exact value.
   - Codex: thinking levels appear from its model list; save one and confirm the agent log shows `-m <model>` and `-c model_reasoning_effort=<level>`.
   - OpenCode: the model list comes from `opencode models`. Thinking level is disabled and the note explains `#variant` on the model name.
   - Antigravity: the model list comes from `agy models`; effort is passed as `--effort <level>`.
   - Freebuff: model and effort are disabled; it chooses inside its own terminal.
3. **Reviewer:** pick a preferred reviewer. It gets the review task when it can run and has no other role in the run; otherwise the router's review choice stays. The reviewer model is separate from the worker model; if empty, it reuses the worker model.
4. **Local checker:** keep `Run the local checker after edit runs` on, set the Ollama URL (default `http://localhost:11434`), click `Load models` and pick a small model such as `dolphin3:8b` or `qwen3-abliterated:8b`.
5. Click `Save settings`. Check the router label in the composer updates.
6. Run an `Edit files` request in a Node project that has some of `typecheck`, `lint`, `test`, `build` scripts. After the work task, the thread should show `Local check` with each script result and a short sanity review from the local model. If a command fails or Ollama is down, the run still finishes and the thread explains what happened.
7. Without a checker model, scripts still run and the model review is skipped with a note. With the checker disabled, no local check block appears.

### 4. Routing, parallelism and the shared thread

1. Turn on `Edit files` and send a request that needs work and a review, for example: `Add a short note file called hello.txt, run the tests if they exist, and have the reviewer check the change.`
2. Watch the thread: the task board fills in as the router assigns tasks, research reports and messages appear, the worker updates the board, the checker runs (edit runs only), the reviewer reads the result, and a fix round appears when the reviewer writes a `FIX:` line.
3. Agents write to the shared thread by ending their report with a block like this (Nucleus removes the block from the shown report):

```text
<<<NUCLEUS
SUMMARY: One or two sentences about what you found or changed.
FILES: relative/path.ts, other.ts
QUESTION: An optional open question.
MESSAGE codex: A short note for a named agent, or MESSAGE all: for everyone.
BOARD: T2 | done | Short note for the board item.
BOARD NEW: Title for a new item | open | Short note.
NOTE: One-line note for the project notes board (do not repeat an existing note).
FAULT: One-line pinned fault note (reviewer only).
FIX: Concrete fix instructions for the worker (reviewer in edit mode only).
NUCLEUS>>>
```

4. Check that messages named for an agent reach the next agent's prompt digest. Check that the fix loop stops after 2 rounds even if the reviewer keeps asking.
5. **Parallel edits rule:** start a run in project A, then send a message in project B while A is still running. Both runs should continue. Sending a second message in the same folder while a run is active is refused with a message that a run is already active in that folder. The top bar shows `Open active run` for any run you are not looking at.
6. **Read-only mode:** research tasks run in parallel, no files change, and the checker and fix rounds do not run.

### 5. Check one agent at a time

In the composer, click the agent pill (`Codex · … · 4 agents`) and turn off every agent except the one you are testing. Use a terminal and small requests.

| Agent | Access | Suggested request | What to check |
| --- | --- | --- | --- |
| Codex | `Edit files` | `Create hello.txt with the word hello, then report what changed.` | Card shows `Done`, the reply names the file, and `hello.txt` exists in the folder. |
| OpenCode | `Read only` | `List the files in this folder and describe the project in two sentences.` | Card shows `Done`; the log shows `opencode run --format json` and `--model` if set. |
| Antigravity | `Read only` | `List the files in this folder and describe the project in two sentences.` | Card shows `Done`; reply is the agent's own answer. |
| Freebuff | `Read only` | `List the files in this folder in one short sentence.` | Card shows `Done`; log shows the prompt typed and a transcript path. If it asks to confirm a paid session, Nucleus stops instead of spending. |

For each run, click `Log` on the turn, the agent card, the checker or a fix round to see the exact command, working folder, stdout and stderr. Logs live in `%APPDATA%\Nucleus\logs`. If Freebuff fails, open its log, choose `Copy log`, and send that text.

### 6. Work table, pool meter and notes board

1. Open a finished edit run and click `Work` in the chat header, then the `Table` tab. Check the six seats (Codex, OpenCode, Antigravity, Freebuff, Reviewer, Local checker). Each status should be `Idle` after the run, and each task line should match the run. Confirm `Chat` still shows the old thread unchanged; switch back and forth and reopen the app to confirm your chosen view is kept.
2. Click a seat that ran (for example Codex, Reviewer or Local checker) and confirm its log opens; close it. A seat that did not run shows `No log` and is disabled.
3. Start an `Edit files` run in a Node test project and watch the table while it runs. Check that seats change between `Working`, `Waiting` and `Idle`, that a card moves from seat to seat when a note or fix passes, and that the `Last 4` list fills with new cards. Click the seat of a running or finished agent to read its log.
4. Open the `Pool` tab of `Work`. Check `Freebuff daily free pool · today` shows measured Freebuff task hours for today against `30.00 h` and says `Reported by Freebuff: not measured`. With no Freebuff task today it should show `0.00 h`; it must never show a made-up reported number. In a real app the rate line shows `Rate not known` unless a rate is known.
5. Check `This task` adds up the step hours in the table. Confirm any step with no duration or no provider usage says `not measured`. Check the per-step pool rows: Codex `ChatGPT sign-in (Codex)`, OpenCode `OpenCode free models`, Freebuff `Freebuff daily free pool`, Antigravity `Antigravity`, local checker `Local Ollama · no pool`.
6. In `Soft cap per task`, set `0.5` and click `Apply`. A run that already used more than `0.5 h` should show `Soft cap crossed`; a run between 80% and 100% should show `Nearing the soft cap`; `0` should turn the warning off. Confirm the run itself is never stopped. Repeat from `Settings` → `Pool and task budget` → `Save settings` and confirm the value follows.
7. Open the `Notes` tab of `Work`. Read the notes and check each shows the agent name, time and one line. Confirm a reviewer fault note is pinned. Archive one note, open `Show archived` and restore it; use `Clear board` and confirm, then check the board is empty and the notes are in the archive. Restart Nucleus and confirm the notes belong to the project and are still there.
8. Run two edit tasks in the same project. Check that agents read the newest notes (the prompt digest includes `Shared notes board`) and that a note already on the board is not added a second time. Check that notes from one project never appear in another project's board.

### 7. CLI sign-in checks

Run these in a normal terminal, not inside Nucleus:

```bat
codex --version
codex login status
opencode --version
opencode auth list
agy --version
agy login --status
agy usage --json
freebuff --version
freebuff login
ollama --version
ollama list
```

- Codex usage is readable only with a ChatGPT sign-in; an API-key account shows `Usage unknown`.
- OpenCode usage may be unknown; the agent still runs.
- Antigravity marks `Out of usage` only when every quota pool has a used-up window.
- Freebuff usage is always unknown; Nucleus skips it cleanly when its screen does not match, or when its output reports a limit.
- Ollama is needed for the local router and checker. If it is not running, those calls fail with a clear message; Codex routing and the other agents still work.

### 8. Intent brief (v3)

1. In `Chat` with `Edit files`, send a clear message such as `Add a small help note under the settings page`. A card shows `Thinking about what you want before any agent starts…`, then the brief with `Let it run` and `Edit brief`. If you do nothing, the run starts by itself after about 3 seconds. Open `Intent log` on the card to see the prompt and the model reply.
2. Send again and press `Edit brief`. Change the requirements, then press `Send it`. The run uses the edited text, the card shows `Edited by you`, and the question (if any) is gone.
3. Send an unclear message such as `Make the app start faster`. The card asks one short question with a default. Press `Use default` or type an answer and press `Send answer`; no agent starts before you answer. Check that only one question is shown. In the sample preview, this case is open on the first chat.
4. Set `Deep think` to `low` and send again: the brief is one line only (`Quick read`). Set it to `high`: the brief is a `Deep read` with more requirements and assumptions.
5. Turn off the router model or use a bad base URL and send: the run still starts from a one-line brief of your message, and the intent log shows the error.

## Git and credentials

- Nucleus calls `git` and `gh` directly. It never asks for a GitHub token and never writes one to the repo, settings, chats or logs.
- `gh repo clone` and GitHub calls use the login saved by `gh auth login` (GitHub CLI config and Windows Credential Manager).
- `git push` uses the credential helper configured for Git on this PC, usually Git Credential Manager for Windows. If a push asks for a login, run `gh auth login` and `gh auth setup-git` once.
- `Settings` → `Git and GitHub` shows whether `git` and `gh` are found and whether `gh` is signed in. Reopen Settings after signing in to refresh this status.
- `main` and `master` are protected. Nucleus refuses to create a branch with those names, and refuses to commit or push on them.
- The OpenAI-compatible router API key is separate from Git. It is encrypted with Windows credential protection and stored in `%APPDATA%\Nucleus\router-key.bin`.

## Router, models and agent paths

- **Codex CLI** uses `codex exec` in a temporary router folder and your Codex sign-in. Optional model and effort are passed with `-m` and `-c model_reasoning_effort=…`.
- **Local Ollama** uses `http://localhost:11434` (or your URL), adds `/v1` for chat, and reads models from `/api/tags` for `Load models`. It needs a model and no API key.
- **OpenAI-compatible endpoint** calls `/chat/completions` under the base URL. An API key is optional.
- **Agent paths** are optional full paths per CLI. Leave empty for automatic detection. On Windows, point to the `.cmd` or `.exe` file or its folder. With an empty field, Nucleus searches PATH, `%APPDATA%\npm`, `%LOCALAPPDATA%\agy\bin`, `%LOCALAPPDATA%\Programs\agy\bin`, `%USERPROFILE%\.opencode\bin`, `%USERPROFILE%\.bun\bin`, Volta, Scoop, Chocolatey, `%ProgramFiles%\Git\cmd`, `%ProgramFiles%\GitHub CLI`, and similar folders.
- **Checker scripts:** Nucleus runs `npm run typecheck --silent`, then `lint`, `test`, `build` only when that script exists in the project's `package.json`. Each command has a 120-second timeout. Output is saved in the checker log.
- **Reviewer preference:** the router is told your preferred reviewer. Nucleus moves the review task to that agent only when it is ready and has no other role in the run.

## Where data lives

- `%APPDATA%\Nucleus\state.json`: projects (including remote and saved paths), chats list, settings (router, models, efforts, reviewer, checker, enabled agents, agent paths, `taskHourCap`), and `notes` (project notes, including pinned and archived notes).
- `%APPDATA%\Nucleus\chats\`: one JSON file per chat, including turns, task board, messages, findings, fix rounds and checker results.
- `%APPDATA%\Nucleus\logs\`: one log per router, agent attempt, checker and fix round.
- `%APPDATA%\Nucleus\router-work\`: temporary router schema and plan files, removed after use.
- `%APPDATA%\Nucleus\router-key.bin`: encrypted router API key, if you saved one.

## Limits and notes

- **Parallel edits use Git worktrees, and paired runs merge by themselves.** New plain folders become local Git repos with a first commit when connected (switch in `Settings` → `Git and GitHub`). In `Edit files` mode, each editing agent gets its own worktree branch (`nucleus/<agent>-<turn>`). A paired run (Codex or Antigravity with Freebuff, or Freebuff with OpenCode) starts both parts at the same time and merges both branches into the project's current branch by itself when both halves finish cleanly. A real shared-file conflict stops the merge and offers `Retry merge` or `Undo both turns`. Single-agent branches stay unmerged until you click `Merge branch` in the `Agent branches` panel under `Work` → `Table`. Nucleus never pushes these merges to GitHub. Paired work needs a Git worktree for each half; without one, the main agent does the whole task alone. A one-file task or one clear change is not split. Without a Git repo with a commit, work tasks run one at a time in the project folder. Different folders can run at the same time. Read-only research and review run together.
- **Fix rounds are capped at 2** per run. A reviewer only asks for a fix when it writes a `FIX:` line in its coordination block; the agent prompt explains the block.
- **Local checker is Node-only and best-effort.** It reads `package.json` scripts. It does not guess how to build other project types. A checker failure never fails the run.
- **Freebuff is experimental.** It is interactive only. Nucleus runs it in a pseudo-terminal, types the prompt, and reads its saved chat file. Its saved-chat format can change; send its log if it breaks. Its CLI gives no pool usage number, so the meter uses measured Freebuff task time for today and marks the provider number `not measured`.
- **Meter numbers are measured task time, not provider billing.** Hours come from wall time that Nucleus timed for each step; a missing duration is shown as `not measured`. The soft cap warns and never stops a run.
- **Sample preview is not the desktop app.** Folders, clone, Git, agent checks, checker output, the Freebuff pool numbers and the model rate in the preview are simulated, and the badge says `SAMPLE DATA`.
- **Not yet tested on Windows.** This pass was built and tested on Linux: typecheck, 233 unit tests, and the Electron build. The paired run, real `agy --settings` permission rules, real Freebuff pairing, auto-merge on real projects, the new `Paired work` panel, real Electron windows and the work table during real runs must be tested on Windows with the steps above.
- **Installer signing.** Local builds are unsigned and may trigger SmartScreen.
- **Linux cross-build.** Packaging can produce `dist\win-unpacked` on Linux, but the NSIS installer step needs Wine. Run `npm run dist:win` on Windows for the installer.

## Project layout

- `src/main/`: Electron main process, agent detection, adapters, router, runner, store, Git tools, local checker, coordination parser, model lists, notes and pool helpers.
  - `worktrees.ts`: Git worktree create, per-turn commit, undo and merge for parallel agents.
  - `skills.ts`: SKILL.md parsing, GitHub skill clone, per-agent skill text for prompts.
  - `fallback.ts`: next best ready agent when an agent fails or hits a limit.
  - `autoGit.ts`: makes a newly connected plain folder a local Git repo with a safe `.gitignore` and a first commit.
- `src/shared/`: types, pool helpers, plus `routing.ts` (affinity and explanation text), `budget.ts` (per-task budget) and `runOptions.ts` (chat effort and per-provider options).
  - `models.ts`: real model lists, Ollama/OpenAI base URL helpers, Codex effort lookup, model and effort selection per slot.
  - `git.ts`: repo link parser, `git`/`gh` lookup, clone, status, branch creation, protected-branch refusal, commit and push.
  - `checker.ts`: project script detection, script runner, checker prompt and local model call.
  - `coordination.ts`: `<<<NUCLEUS` block parser, shared board, messages, findings, digest, notes, faults and fix requests.
  - `orchestrator.ts`: multiple runs across folders, task phases, checker, fix loop, streaming turn updates, notes and handoffs.
  - `notes.ts`: project note keys, deduplication, sorting, archiving and digest selection.
  - `pool.ts`: Freebuff pool measurement for today from saved chats and the running turn.
- `src/preload/`: the narrow `window.nucleus` bridge.
- `src/renderer/`: React interface, including `GitDrawer.tsx`, settings in `SettingsView.tsx` with `SlotField.tsx` (model and effort fields) and `SettingsConnections.tsx` (folders, Git and agent paths), the shared team thread in `TurnView.tsx`, the `Chat | Work` views in `ChatPane.tsx` (`workTabs.ts`), the work view in `WorkTable.tsx` (`worktableModel.ts`, `worktable.css`) with the `Table`, `Pool` and `Notes` tabs, `PoolMeter.tsx`, `NotesBoard.tsx`, `V2Panels.tsx` (the `Agent branches` and GitHub `Skills list` panels; its styles are in `worktable.css`), the styles in `styles.css` plus `styles-base.css`, `styles-chat.css`, `styles-views.css` (v2 prompt-box controls are at its end) and `styles-sheets.css`, and sample-data `demo.ts`.
- `src/shared/types.ts`: shared types and defaults.
- `src/shared/pool.ts`: pool labels, seat and task hours, live time, soft-cap state, usage text and Freebuff meter helpers.
- `site/worker.mjs` and `deploy.json`: static sample preview for Sites.
- `site-info.json`: preview site ID and URL. `site/public` is generated by the static build and is not in the source zip.
- `build/`: app icon.
- `vite.web.config.ts`: browser-only preview with sample data; also builds the static preview into `site/public`.
