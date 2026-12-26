import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SkillEntry } from '@shared/types'
import { findSkillFiles, loadSkillsForAgent, parseSkillMarkdown, skillsFolder, skillsPromptBlock } from './skills'

const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('SKILL.md parsing', () => {
  it('reads YAML front matter name and description plus the body', () => {
    const parsed = parseSkillMarkdown(
      ['---', 'name: Ponytail', 'description: "Lazy senior dev mode"', '---', '# Ponytail', '', 'Use the smallest change.'].join('\n'),
      'fallback'
    )
    expect(parsed.name).toBe('Ponytail')
    expect(parsed.description).toBe('Lazy senior dev mode')
    expect(parsed.instructions).toContain('Use the smallest change.')
  })

  it('falls back to the heading and first paragraph when there is no front matter', () => {
    const parsed = parseSkillMarkdown('\uFEFF# Windows build\r\n\r\nCheck path case before a build.\r\n\r\nMore text.', 'repo')
    expect(parsed.name).toBe('Windows build')
    expect(parsed.description).toBe('Check path case before a build.')
    expect(parsed.instructions).not.toContain('FEFF')
  })

  it('uses the fallback name for an empty file', () => {
    const parsed = parseSkillMarkdown('', 'my-skill')
    expect(parsed.name).toBe('my-skill')
    expect(parsed.instructions).toBe('')
  })
})

describe('skill folders', () => {
  function makeSkillFolder(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-skills-'))
    temps.push(dir)
    const skill = path.join(dir, 'sample-skill')
    fs.mkdirSync(path.join(skill, 'checklists'), { recursive: true })
    fs.mkdirSync(path.join(skill, '.git'), { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: Sample\ndescription: Does one thing.\n---\nDo the thing.\n')
    fs.writeFileSync(path.join(skill, 'checklists', 'SKILL.md'), '# Checklist\n\nCheck one item.\n')
    fs.writeFileSync(path.join(skill, 'notes.md'), 'not a skill file\n')
    return skill
  }

  it('finds SKILL.md files up to three folders deep and skips .git', () => {
    const root = makeSkillFolder()
    expect(findSkillFiles(root)).toEqual(['SKILL.md', 'checklists/SKILL.md'])
  })

  it('loads only the skills switched on for one agent and builds the prompt block', () => {
    const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-store-'))
    temps.push(storeDir)
    const folder = path.join(skillsFolder(storeDir), 'sample')
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: Sample\ndescription: Does one thing.\n---\nDo the thing.\n')
    const entry: SkillEntry = {
      id: 'dajin/sample',
      owner: 'dajin',
      repo: 'sample',
      url: 'https://github.com/dajin/sample',
      name: 'Sample',
      description: 'Does one thing.',
      path: 'sample',
      files: ['SKILL.md'],
      enabledFor: ['codex'],
      addedAt: '2026-01-01T00:00:00.000Z'
    }
    const forCodex = loadSkillsForAgent(storeDir, [entry], 'codex')
    expect(forCodex).toHaveLength(1)
    expect(forCodex[0].instructions).toBe('Do the thing.')
    expect(loadSkillsForAgent(storeDir, [entry], 'opencode')).toEqual([])
    const block = skillsPromptBlock(forCodex)
    expect(block).toContain('Skills available to you')
    expect(block).toContain('Skill: Sample')
    expect(block).toContain('Do the thing.')
    expect(skillsPromptBlock([])).toBe('')
  })

  it('skips a skill whose file was deleted instead of throwing', () => {
    const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-store-'))
    temps.push(storeDir)
    const entry: SkillEntry = {
      id: 'dajin/missing',
      owner: 'dajin',
      repo: 'missing',
      url: '',
      name: 'Missing',
      description: '',
      path: 'missing',
      files: ['SKILL.md'],
      enabledFor: ['codex'],
      addedAt: '2026-01-01T00:00:00.000Z'
    }
    expect(loadSkillsForAgent(storeDir, [entry], 'codex')).toEqual([])
  })
})
