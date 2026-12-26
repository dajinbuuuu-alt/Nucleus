import { useEffect, useState } from 'react'
import { AGENT_IDS, AGENT_META, type AgentId, type SkillEntry, type Turn } from '@shared/types'
import { bridge } from './api'
import { cleanError, cx } from './format'

interface WorktreePanelProps {
  turn: Turn | null
  onTurnUpdated: (turn: Turn) => void
}

const PART_STATUS: Record<string, string> = {
  working: 'Working',
  waiting: 'Waiting',
  pending: 'Ready',
  done: 'Done',
  failed: 'Failed',
  skipped: 'Skipped',
  not_needed: 'Not needed'
}

/**
 * Shows the split and the two parts for a paired edit run: agent name, Part A
 * or B, owned files or areas and live state. Also shows the merge result, a
 * plain-word fallback reason, and Retry or Undo on a conflict.
 */
export function PairPanel({ turn, onTurnUpdated }: WorktreePanelProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    setNote(null)
  }, [turn?.id])

  if (!turn || (!turn.split && !turn.pair)) return null
  const split = turn.split
  const pair = turn.pair
  const paired = pair?.state === 'paired' || pair?.state === 'merged' || pair?.state === 'conflict' || pair?.state === 'undone' || Boolean(pair?.mergedBranches?.length)
  const partRows = split?.state === 'ready'
    ? split.parts.map((part) => ({
        part,
        task: turn.tasks.find((task) => task.part === part.id && task.role !== 'review')
      }))
    : []

  const retry = async (): Promise<void> => {
    if (!turn) return
    setBusy('retry')
    setNote(null)
    try {
      const result = await bridge.retryPairMerge(turn.id)
      onTurnUpdated(result.turn)
      setNote(result.message)
    } catch (error) {
      setNote(cleanError(error))
    } finally {
      setBusy(null)
    }
  }

  const undoBoth = async (): Promise<void> => {
    if (!turn) return
    setBusy('undo')
    setNote(null)
    try {
      const agents = [pair?.mainAgent, pair?.partner].filter((agent): agent is AgentId => Boolean(agent))
      let latest: Turn = turn
      for (const agent of agents) {
        const tree = turn.worktrees?.find((item) => item.agent === agent)
        if (!tree || tree.state === 'undone' || tree.mergedIntoProject) continue
        const result = await bridge.undoWorktree(turn.id, agent)
        latest = result.turn
      }
      onTurnUpdated(latest)
      setNote(agents.length > 0 ? 'Rolled both paired agent turns back.' : 'Nothing to undo.')
    } catch (error) {
      setNote(cleanError(error))
    } finally {
      setBusy(null)
    }
  }

  const stateLabel = pair?.state === 'fallback' ? 'Working alone' : pair?.state === 'incomplete' ? 'Half missing' : pair?.state === 'conflict' ? 'Merge stopped' : pair?.state === 'merged' ? 'Merged' : paired ? 'Two agents at once' : 'One agent'

  return (
    <section className="v2-panel pair-panel" aria-label="Paired work">
      <div className="v2-panel-head">
        <div>
          <div className="eyebrow">Paired work</div>
          <h3>{paired && split?.state === 'ready' ? 'Two parts, side by side' : 'How this task is split'}</h3>
        </div>
        <span className="v2-panel-cap">{stateLabel}</span>
      </div>
      {split?.state !== 'ready' && split?.reason ? <p className="v2-panel-copy">{split.reason}</p> : null}
      {partRows.length > 0 ? (
        <ul className="pair-list">
          {partRows.map(({ part, task }) => {
            const agent = task?.agent ?? (part.id === 'A' ? pair?.mainAgent : pair?.partner)
            const status = task ? (PART_STATUS[task.state] ?? task.state) : 'Not started'
            return (
              <li key={part.id} className={cx('pair-row', task && `is-${task.state}`)}>
                <div className="pair-row-head">
                  <span className="v2-badge">Part {part.id}</span>
                  <span className="pair-agent">{agent ? AGENT_META[agent].name : 'No agent yet'}</span>
                  <span className={cx('pair-status', task?.state === 'working' && 'is-live')}>
                    <span className="status-dot" aria-hidden="true" />
                    {status}
                  </span>
                </div>
                <div className="pair-owns">Owns: {part.owns.join(', ')}</div>
                {task?.stateReason && task.state !== 'done' && task.state !== 'working' ? (
                  <div className="pair-note-line">{task.stateReason}</div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
      {pair?.state === 'none' && pair.reason && split?.state === 'ready' ? (
        <p className="pair-note-line">Working alone: {pair.reason}</p>
      ) : null}
      {pair?.state === 'paired' && pair.reason ? <p className="pair-note-line">{pair.reason}</p> : null}
      {pair?.state === 'fallback' ? (
        <p className="pair-note-line">
          {pair.reason ?? 'The partner could not pair, so the main agent did the whole task alone.'}
          {pair.mergedNote ? ` ${pair.mergedNote}` : ''}
        </p>
      ) : null}
      {pair?.state === 'incomplete' ? (
        <p className="pair-note-line is-warn" role="alert">
          {pair.reason ?? 'One half is missing. This run is not complete.'}
        </p>
      ) : null}
      {pair?.state === 'merged' && pair.mergedNote ? <p className="pair-ok">{pair.mergedNote}</p> : null}
      {pair?.state === 'undone' && pair.reason ? <p className="pair-note-line">{pair.reason}</p> : null}
      {pair?.state === 'conflict' ? (
        <div className="pair-conflict" role="alert">
          <p className="pair-note-line is-warn">{pair.conflictMessage ?? 'The two parts touched the same file, so the merge stopped.'}</p>
          {pair.conflictFiles && pair.conflictFiles.length > 0 ? (
            <div className="pair-owns">Shared file{pair.conflictFiles.length === 1 ? '' : 's'}: {pair.conflictFiles.join(', ')}</div>
          ) : null}
          <div className="v2-row-actions">
            <button type="button" className="v2-btn" disabled={busy !== null} onClick={() => void retry()}>
              {busy === 'retry' ? 'Retrying…' : 'Retry merge'}
            </button>
            <button type="button" className="v2-btn is-quiet" disabled={busy !== null} onClick={() => void undoBoth()}>
              {busy === 'undo' ? 'Undoing…' : 'Undo both turns'}
            </button>
          </div>
        </div>
      ) : null}
      {note ? <p className="v2-note" role="status">{note}</p> : null}
    </section>
  )
}

/**
 * Shows each editing agent's own worktree branch for the selected run. Dajin can
 * merge a branch into the project folder, or undo the agent's turn back to the
 * commit before it started.
 */
export function WorktreePanel({ turn, onTurnUpdated }: WorktreePanelProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    setNote(null)
  }, [turn?.id])

  const trees = turn?.worktrees ?? []
  if (!turn || trees.length === 0) return null

  const act = async (kind: 'merge' | 'undo', agent: AgentId): Promise<void> => {
    if (!turn) return
    setBusy(`${kind}-${agent}`)
    setNote(null)
    try {
      const result =
        kind === 'merge' ? await bridge.mergeWorktree(turn.id, agent) : await bridge.undoWorktree(turn.id, agent)
      onTurnUpdated(result.turn)
      setNote(result.message)
    } catch (error) {
      setNote(cleanError(error))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="v2-panel" aria-label="Agent branches">
      <div className="v2-panel-head">
        <div>
          <div className="eyebrow">Parallel work</div>
          <h3>Agent branches</h3>
        </div>
        <span className="v2-panel-cap">{trees.length} branch{trees.length === 1 ? '' : 'es'}</span>
      </div>
      <p className="v2-panel-copy">
        Each editing agent worked in its own Git worktree branch. Paired runs merge both branches into the project
        branch by themselves when both halves finish cleanly. You can still merge or undo any branch here.
      </p>
      <ul className="v2-list">
        {trees.map((tree) => (
          <li key={`${tree.agent}-${tree.branch}`} className="v2-row">
            <div className="v2-row-main">
              <div className="v2-row-title">
                <span className="v2-badge">{AGENT_META[tree.agent].name}</span>
                {tree.part ? <span className="v2-badge">Part {tree.part}</span> : null}
                <code className="v2-mono">{tree.branch}</code>
                <span className={cx('v2-state', `is-${tree.state}`)}>{tree.state.replace('_', ' ')}</span>
              </div>
              <div className="v2-row-sub">
                {tree.files.length > 0 ? `${tree.files.length} file${tree.files.length === 1 ? '' : 's'} changed: ${tree.files.join(', ')}` : tree.note || 'No file changes.'}
              </div>
              {tree.note && tree.files.length > 0 ? <div className="v2-row-sub">{tree.note}</div> : null}
            </div>
            <div className="v2-row-actions">
              <button
                type="button"
                className="v2-btn"
                disabled={busy !== null || tree.state === 'merged' || tree.state === 'undone'}
                onClick={() => void act('merge', tree.agent)}
              >
                {busy === `merge-${tree.agent}` ? 'Merging…' : 'Merge branch'}
              </button>
              <button
                type="button"
                className="v2-btn is-quiet"
                disabled={busy !== null || tree.state === 'undone'}
                onClick={() => void act('undo', tree.agent)}
              >
                {busy === `undo-${tree.agent}` ? 'Undoing…' : 'Undo agent turn'}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {note ? <p className="v2-note" role="status">{note}</p> : null}
    </section>
  )
}

const SAMPLE_SKILLS: SkillEntry[] = [
  {
    id: 'dajin/ponytail',
    owner: 'dajin',
    repo: 'ponytail',
    url: 'https://github.com/dajin/ponytail',
    name: 'Ponytail',
    description: 'Lazy senior dev mode: smallest change that fully solves the task.',
    path: 'sample-ponytail',
    files: ['SKILL.md'],
    enabledFor: [...AGENT_IDS],
    addedAt: new Date().toISOString()
  }
]

/**
 * GitHub skills list. Paste a GitHub repo link that holds a SKILL.md file.
 * Nucleus saves the skill and gives its text to each agent that is switched on.
 */
export function SkillsPanel() {
  const [skills, setSkills] = useState<SkillEntry[] | null>(null)
  const [repo, setRepo] = useState('')
  const [busy, setBusy] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    bridge
      .listSkills()
      .then((list) => {
        if (alive) setSkills(list)
      })
      .catch((error: unknown) => {
        if (alive) setNote(cleanError(error))
      })
    return () => {
      alive = false
    }
  }, [])

  const add = async (): Promise<void> => {
    if (!repo.trim() || busy) return
    setBusy(true)
    setNote(null)
    try {
      const list = await bridge.addSkill(repo.trim())
      setSkills(list)
      setNote(`Saved ${repo.trim()}. Agents with the switch on get it in their prompt.`)
      setRepo('')
    } catch (error) {
      setNote(cleanError(error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (skillId: string): Promise<void> => {
    setBusyKey(`remove-${skillId}`)
    setNote(null)
    try {
      setSkills(await bridge.removeSkill(skillId))
      setNote('Skill removed. Its saved folder is deleted.')
    } catch (error) {
      setNote(cleanError(error))
    } finally {
      setBusyKey(null)
    }
  }

  const toggle = async (skillId: string, agent: AgentId): Promise<void> => {
    setBusyKey(`toggle-${skillId}-${agent}`)
    setNote(null)
    try {
      setSkills(await bridge.toggleSkillAgent(skillId, agent))
    } catch (error) {
      setNote(cleanError(error))
    } finally {
      setBusyKey(null)
    }
  }

  const list = skills ?? SAMPLE_SKILLS

  return (
    <section className="v2-panel" aria-label="GitHub skills">
      <div className="v2-panel-head">
        <div>
          <div className="eyebrow">GitHub skills</div>
          <h3>Skills list</h3>
        </div>
        <span className="v2-panel-cap">{list.length} skill{list.length === 1 ? '' : 's'}</span>
      </div>
      <p className="v2-panel-copy">
        Paste a GitHub repo link of a skill. A skill is a folder with a SKILL.md file of instructions. Nucleus saves
        a copy and adds the text to the prompt of each agent you switch on.
      </p>
      <div className="v2-add-row">
        <input
          className="text-input mono"
          value={repo}
          onChange={(event) => setRepo(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void add()
            }
          }}
          placeholder="https://github.com/owner/skill-repo"
          aria-label="GitHub skill repo link"
          spellCheck={false}
          disabled={busy || skills === null}
        />
        <button type="button" className="v2-btn" onClick={() => void add()} disabled={busy || !repo.trim() || skills === null}>
          {busy ? 'Saving…' : 'Add skill'}
        </button>
      </div>
      {skills === null ? <p className="v2-row-sub">Loading skills…</p> : null}
      {list.length === 0 && skills !== null ? <p className="v2-row-sub">No skills saved yet.</p> : null}
      <ul className="v2-list">
        {list.map((skill) => (
          <li key={skill.id} className="v2-row is-column">
            <div className="v2-row-main">
              <div className="v2-row-title">
                <span className="v2-badge">{skill.name}</span>
                <code className="v2-mono">{skill.id}</code>
              </div>
              {skill.description ? <div className="v2-row-sub">{skill.description}</div> : null}
              <div className="v2-row-sub">{skill.files.join(', ') || 'SKILL.md'}</div>
            </div>
            <div className="v2-row-actions is-wrap">
              <span className="v2-row-sub">Give to:</span>
              {AGENT_IDS.map((agent) => {
                const on = skill.enabledFor.includes(agent)
                return (
                  <button
                    type="button"
                    key={agent}
                    className={cx('v2-chip', on && 'is-on')}
                    aria-pressed={on}
                    disabled={busyKey !== null || skills === null}
                    title={on ? `${AGENT_META[agent].name} gets this skill. Click to turn it off.` : `${AGENT_META[agent].name} does not get this skill. Click to turn it on.`}
                    onClick={() => void toggle(skill.id, agent)}
                  >
                    {AGENT_META[agent].name}
                  </button>
                )
              })}
              <button
                type="button"
                className="v2-btn is-quiet"
                disabled={busyKey !== null || skills === null}
                onClick={() => void remove(skill.id)}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
      {note ? <p className="v2-note" role="status">{note}</p> : null}
    </section>
  )
}
