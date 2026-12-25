import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { askLocalModel, buildCheckerPrompt, detectProjectChecks } from './checker'

const temps: string[] = []

function tempProject(packageJson?: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-checker-'))
  temps.push(dir)
  if (packageJson !== undefined) {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(packageJson), 'utf8')
  }
  return dir
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('detectProjectChecks', () => {
  it('finds the four supported scripts in a fixed order and ignores the rest', () => {
    const dir = tempProject({
      scripts: {
        build: 'electron-vite build',
        dev: 'electron-vite dev',
        test: 'vitest run',
        lint: 'eslint .',
        typecheck: 'tsc --noEmit',
        empty: '   '
      }
    })
    expect(detectProjectChecks(dir)).toEqual([
      { name: 'typecheck', script: 'tsc --noEmit' },
      { name: 'lint', script: 'eslint .' },
      { name: 'test', script: 'vitest run' },
      { name: 'build', script: 'electron-vite build' }
    ])
  })

  it('returns an empty list for a missing or invalid package.json', () => {
    expect(detectProjectChecks(tempProject())).toEqual([])
    const dir = tempProject({})
    expect(detectProjectChecks(dir)).toEqual([])
    fs.writeFileSync(path.join(dir, 'package.json'), 'not json', 'utf8')
    expect(detectProjectChecks(dir)).toEqual([])
  })
})

describe('buildCheckerPrompt', () => {
  it('lists changed files, work reports and each command result with pass and fail labels', () => {
    const prompt = buildCheckerPrompt({
      userMessage: 'Fix the build.',
      planSummary: 'Codex edits; Freebuff reviews.',
      findings: [
        {
          id: 'f1',
          agent: 'codex',
          role: 'work',
          title: 'Fix the test fixture',
          summary: 'Updated the expected label.',
          files: ['src/renderer/src/format.test.ts'],
          questions: []
        }
      ],
      changedFiles: ['src/renderer/src/format.test.ts'],
      checks: [
        { name: 'typecheck', command: 'npm run typecheck --silent', code: 0, durationMs: 1000, output: '' },
        {
          name: 'test',
          command: 'npm run test --silent',
          code: 1,
          durationMs: 2000,
          output: 'FAIL format.test.ts > routerLabel'
        }
      ]
    })
    expect(prompt).toContain('You are the local checker in Nucleus.')
    expect(prompt).toContain('You are not the full code reviewer.')
    expect(prompt).toContain('- src/renderer/src/format.test.ts')
    expect(prompt).toContain('codex (work): Fix the test fixture')
    expect(prompt).toContain('### typecheck: PASS')
    expect(prompt).toContain('### test: FAIL (exit 1)')
    expect(prompt).toContain('FAIL format.test.ts > routerLabel')
    expect(prompt).toContain('at most 160 words')
  })

  it('says when no scripts ran', () => {
    const prompt = buildCheckerPrompt({
      userMessage: 'Small task.',
      planSummary: 'Plan.',
      findings: [],
      changedFiles: [],
      checks: [],
      checkerNote: 'No scripts exist.'
    })
    expect(prompt).toContain('Note: No scripts exist.')
    expect(prompt).toContain('- None reported.')
    expect(prompt).toContain('No work report was recorded.')
    expect(prompt).toContain('No build, test, typecheck or lint script ran.')
  })
})

describe('askLocalModel input checks', () => {
  it('refuses to call Ollama when no checker model is set', async () => {
    await expect(
      askLocalModel({ enabled: true, baseUrl: 'http://localhost:11434', model: '  ' }, 'prompt', new AbortController().signal)
    ).rejects.toThrow('No local checker model is set.')
  })
})
