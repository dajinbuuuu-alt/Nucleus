import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  agyAllowRules,
  agyDeniedCommand,
  agyPermissionMessage,
  agySettingsOverride,
  detectPackageManager,
  isAgyPermissionDenied,
  mergeAgyPermissions,
  suggestAgyRule
} from './agyPermissions'
import { buildAgyArgs } from './agents/parsers'

const temps: string[] = []
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('Antigravity headless allow rules', () => {
  it('builds narrow rules for git, node and the package manager, not a blanket allow', () => {
    const rules = agyAllowRules()
    expect(rules).toContain('command(regex:git( .*)?)')
    expect(rules).toContain('command(regex:node( .*)?)')
    expect(rules).toContain('command(regex:npm( .*)?)')
    expect(rules).toContain('command(regex:npx( .*)?)')
    expect(rules).toContain('command(regex:python( .*)?)')
    expect(rules).toContain('command(regex:ffmpeg( .*)?)')
    expect(rules.some((rule) => rule.includes('command(*)'))).toBe(false)
    expect(rules.some((rule) => /read_file|write_file/.test(rule))).toBe(false)
    expect(agySettingsOverride(rules)).toEqual({ permissions: { allow: rules } })
  })

  it('keeps the user\'s own allow, ask and deny rules in the session override', () => {
    const user = {
      permissions: {
        allow: ['command(regex:make( .*)?)'],
        ask: ['command(regex:rm( .*)?)'],
        deny: ['command(regex:curl( .*)?)']
      }
    }
    const merged = mergeAgyPermissions(user, ['command(regex:git( .*)?)', 'command(regex:make( .*)?)'])
    expect(merged.allow).toEqual(['command(regex:make( .*)?)', 'command(regex:git( .*)?)'])
    expect(merged.ask).toEqual(['command(regex:rm( .*)?)'])
    expect(merged.deny).toEqual(['command(regex:curl( .*)?)'])
    expect(agySettingsOverride([], user)).toEqual({
      permissions: { allow: ['command(regex:make( .*)?)'], ask: user.permissions.ask, deny: user.permissions.deny }
    })
    expect(agySettingsOverride([], null)).toEqual({ permissions: { allow: [] } })
  })

  it('adds the project package manager and keeps the list scoped', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nucleus-agy-'))
    temps.push(dir)
    expect(detectPackageManager(dir)).toBe('npm')
    expect(agyAllowRules(dir)).not.toContain('command(regex:aws( .*)?)')
    fs.writeFileSync(path.join(dir, 'yarn.lock'), '')
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: { build: 'vite build', test: 'vitest run', deploy: 'aws s3 sync' } })
    )
    expect(detectPackageManager(dir)).toBe('yarn')
    const rules = agyAllowRules(dir)
    expect(rules).toContain('command(regex:yarn( .*)?)')
    expect(rules).toContain('command(regex:vite( .*)?)')
    expect(rules).toContain('command(regex:vitest( .*)?)')
    expect(rules.some((rule) => rule.includes('pnpm'))).toBe(false)
    expect(rules.some((rule) => rule.includes('aws'))).toBe(false)
  })

  it('passes --settings only for edit work runs', () => {
    const edit = buildAgyArgs({ role: 'work', accessMode: 'edit', settingsFile: 'C:\\tmp\\agy.json' })
    expect(edit).toContain('--settings')
    expect(edit[edit.indexOf('--settings') + 1]).toBe('C:\\tmp\\agy.json')
    const readOnly = buildAgyArgs({ role: 'work', accessMode: 'read-only', settingsFile: 'C:\\tmp\\agy.json' })
    expect(readOnly).not.toContain('--settings')
    expect(readOnly).toContain('plan')
  })

  it('turns a denied command into plain words that name the command and the rule to add', () => {
    expect(isAgyPermissionDenied('a tool required the "command" permission that headless mode cannot prompt for')).toBe(true)
    expect(isAgyPermissionDenied('all good')).toBe(false)

    const notice =
      'agy: no output produced - a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. denied command: git status'
    expect(agyDeniedCommand(notice)).toBe('git status')
    const message = agyPermissionMessage(notice)
    expect(message).toContain('git status')
    expect(message).toContain('permissions.allow')
    expect(message).toContain('command(regex:git( .*)?)')

    const jsonNotice = JSON.stringify({
      event: 'step_update',
      step_update: { tool_info: { name: 'run_command', parameters: { CommandLine: 'node scripts/test.js' } } }
    })
    const jsonMessage = agyPermissionMessage(`auto-denied\n${jsonNotice}`)
    expect(jsonMessage).toContain('node scripts/test.js')
    expect(jsonMessage).toContain('command(regex:node( .*)?)')
  })

  it('still explains what to add when the notice does not name the command', () => {
    const notice =
      'Antigravity finished without an answer. agy: no output produced - a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)).'
    const message = agyPermissionMessage(notice)
    expect(message).toContain('headless mode cannot ask for permission')
    expect(message).toContain('permissions.allow')
    expect(message).toContain('command(regex:')
    expect(suggestAgyRule('git status')).toBe('command(regex:git( .*)?)')
    expect(suggestAgyRule('"C:\\Program Files\\nodejs\\node.exe" app.js')).toBe('command(regex:node( .*)?)')
    expect(agyPermissionMessage('all good')).toBeNull()
  })
})
