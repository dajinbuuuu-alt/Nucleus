import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { assertCommandLineSafe } from './process'
import { buildIntentCodexArgs, planIntent, planIntentSafely } from './intent'
import { createPlan } from './router'
import { buildWorkerPrompt } from './turnLogic'

const temps: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-windows-'))
  temps.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function workFiles(folder: string): string[] {
  try {
    return fs.readdirSync(folder)
  } catch {
    return []
  }
}

describe('Windows command-line limits and temp files', () => {
  it('keeps a big brief out of Codex arguments', () => {
    const bigBrief = 'B'.repeat(20_000)
    const prompt = buildWorkerPrompt({
      agent: 'codex',
      role: 'work',
      title: 'Fix the build',
      instructions: 'Read the brief.',
      message: 'Fix the build.',
      projectName: 'Project',
      projectPath: 'C:\\Users\\dajin\\LocalAI',
      accessMode: 'edit',
      planSummary: 'Fix the build.',
      brief: bigBrief,
      team: [],
      history: ''
    })
    expect(prompt.length).toBeGreaterThan(20_000)
    const args = buildIntentCodexArgs({
      schemaFile: 'C:\\Users\\dajin\\AppData\\Roaming\\Nucleus\\router-work\\intent-schema.json',
      outputFile: 'C:\\Users\\dajin\\AppData\\Roaming\\Nucleus\\router-work\\intent.json',
      model: 'gpt-6-luna'
    })
    expect(args.join(' ')).not.toContain('BBBBBBBB')
    expect(args.join(' ').length).toBeLessThan(1000)
    // If anyone puts a big brief on the command line, this fails with a plain error.
    expect(() =>
      assertCommandLineSafe('C:\\Program Files\\nodejs\\npx.cmd', ['--prompt', bigBrief], 'win32')
    ).toThrow('too long for Windows')
  })

  it('cleans the intent temp files after a failed or cancelled Codex read', async () => {
    const dir = tempDir()
    const lines: string[] = []
    const errors: string[] = []
    const log = {
      line: (stream: string, text: string) => {
        lines.push(text)
        if (stream === 'error') errors.push(text)
      }
    }
    const controller = new AbortController()
    controller.abort()
    const out = await planIntentSafely(
      () =>
        planIntent(
          {
            message: 'Fix the build',
            history: '',
            notes: '',
            projectName: 'Project',
            projectPath: dir,
            accessMode: 'edit',
            effort: 'deep',
            settings: DEFAULT_SETTINGS,
            apiKey: null,
            codexExecutable: path.join(dir, 'missing folder', 'codex.cmd'),
            userDataDir: dir,
            log: log as never,
            signal: controller.signal
          },
          'deep'
        ),
      'Fix the build',
      'deep',
      log
    )
    expect(out.failed).toBe(true)
    expect(out.brief.whatYouWant).toBe('Fix the build')
    expect(out.brief.question).toBeUndefined()
    expect(errors.length).toBeGreaterThan(0)
    expect(errors.every((line) => !/[{}]/.test(line))).toBe(true)
    expect(errors.some((line) => line.includes('stopped before the intent read finished'))).toBe(true)
    expect(workFiles(path.join(dir, 'router-work'))).toEqual([])
  })

  it('gives one plain sentence for a missing Codex path and still cleans the temp files', async () => {
    const dir = tempDir()
    const errors: string[] = []
    const log = {
      line: (stream: string, text: string) => {
        if (stream === 'error') errors.push(text)
      }
    }
    const out = await planIntentSafely(
      () =>
        planIntent(
          {
            message: 'Fix the build',
            history: '',
            notes: '',
            projectName: 'Project',
            projectPath: dir,
            accessMode: 'edit',
            effort: 'deep',
            settings: DEFAULT_SETTINGS,
            apiKey: null,
            codexExecutable: path.join(dir, 'missing folder', 'codex.cmd'),
            userDataDir: dir,
            log: log as never,
            signal: new AbortController().signal
          },
          'deep'
        ),
      'Fix the build',
      'deep',
      log
    )
    expect(out.failed).toBe(true)
    expect(out.brief.whatYouWant).toBe('Fix the build')
    expect(errors).toContain('Codex was not found at the path in Settings.')
    expect(errors.every((line) => !/[{}]/.test(line))).toBe(true)
    expect(workFiles(path.join(dir, 'router-work'))).toEqual([])
  })

  it('cleans the router schema temp files after a failed Codex call', async () => {
    const dir = tempDir()
    const log = { line: () => undefined }
    await expect(
      createPlan({
        message: 'Fix the build',
        projectName: 'Project',
        projectPath: dir,
        accessMode: 'edit',
        readyAgents: ['codex'],
        history: '',
        settings: DEFAULT_SETTINGS,
        apiKey: null,
        codexExecutable: path.join(dir, 'missing folder', 'codex.cmd'),
        userDataDir: dir,
        log: log as never,
        signal: new AbortController().signal
      })
    ).rejects.toThrow('Codex was not found at the path in Settings.')
    expect(workFiles(path.join(dir, 'router-work'))).toEqual([])
  })
})
