import { useEffect, useState } from 'react'
import { AGENT_IDS, AGENT_META, type AgentId, type SkillEntry, type Turn } from '@shared/types'
import { bridge } from './api'
import { cleanError, cx } from './format'
import './v2.css'

interface WorktreePanelProps {
  turn: Turn | null
  onTurnUpdated: (turn: Turn) => void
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
        Each editing agent worked in its own Git worktree branch. Merge a branch when you want it in the project
        folder, or keep it for later. Undo rolls that agent's turn back to before it started. Nothing merges by
        itself.
      </p>
      <ul className="v2-list">
        {trees.map((tree) => (
          <li key={`${tree.agent}-${tree.branch}`} className="v2-row">
            <div className="v2-row-main">
              <div className="v2-row-title">
                <span className="v2-badge">{AGENT_META[tree.agent].name}</span>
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
