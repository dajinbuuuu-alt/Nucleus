import fs from 'node:fs'
import path from 'node:path'

/**
 * Antigravity CLI (`agy`) cannot prompt for permission in headless mode. A
 * command that needs approval is auto-denied. `agy` accepts a per-session
 * `--settings <file>` override that is never saved to disk, so Nucleus writes
 * a small JSON file for one edit run with narrow allow rules for the commands
 * a coding run needs in its worktree: git, node, the package manager and its
 * scripts. It is not a blanket allow of every command.
 */

export const AGY_SETTINGS_HINT = '~/.gemini/antigravity-cli/settings.json'

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function suggestAgyRule(command: string): string {
  const trimmed = command.trim()
  let first = ''
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1)
    first = end > 0 ? trimmed.slice(1, end) : trimmed.slice(1)
  } else if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1)
    first = end > 0 ? trimmed.slice(1, end) : trimmed.slice(1)
  } else {
    first = trimmed.split(/\s+/)[0] ?? ''
  }
  const token = first.replace(/^["']|["']$/g, '')
  const name = path.basename(token.replace(/\\/g, '/')).replace(/\.(cmd|exe|bat|ps1)$/i, '') || token
  if (!name) return 'command(regex:<command>( .*)?)'
  return `command(regex:${escapeRegex(name)}( .*)?)`
}

export function detectPackageManager(projectPath: string): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  for (const [file, kind] of [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lockb', 'bun'],
    ['bun.lock', 'bun']
  ] as const) {
    if (fs.existsSync(path.join(projectPath, file))) return kind
  }
  return 'npm'
}

/** First tool name from the project's own build, test, lint and typecheck scripts. */
function projectScriptTools(projectPath: string): string[] {
  let scripts: Record<string, unknown>
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectPath, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> }
    scripts = pkg.scripts ?? {}
  } catch {
    return []
  }
  const tools: string[] = []
  for (const name of ['build', 'test', 'lint', 'typecheck']) {
    const value = scripts[name]
    if (typeof value !== 'string') continue
    const first = value.trim().split(/\s+/)[0] ?? ''
    if (!/^[A-Za-z0-9_.-]+$/.test(first)) continue
    tools.push(first)
  }
  return tools
}

/** Narrow allow rules for one edit run in a project. Uses regex form so they also match on Windows shells. */
export function agyAllowRules(projectPath?: string): string[] {
  const pm = projectPath ? detectPackageManager(projectPath) : 'npm'
  const covered = new Set(['git', 'node', 'npm', 'npx'])
  const rules = [
    'command(regex:git( .*)?)',
    'command(regex:node( .*)?)',
    'command(regex:npm( .*)?)',
    'command(regex:npx( .*)?)'
  ]
  if (pm === 'pnpm') {
    rules.push('command(regex:pnpm( .*)?)')
    covered.add('pnpm')
  }
  if (pm === 'yarn') {
    rules.push('command(regex:yarn( .*)?)')
    covered.add('yarn')
  }
  if (pm === 'bun') {
    rules.push('command(regex:bun( .*)?)', 'command(regex:bunx( .*)?)')
    covered.add('bun').add('bunx')
  }
  if (projectPath) {
    for (const tool of projectScriptTools(projectPath)) {
      if (covered.has(tool)) continue
      covered.add(tool)
      rules.push(`command(regex:${escapeRegex(tool)}( .*)?)`)
    }
  }
  return rules
}

export function agySettingsOverride(rules: string[] = agyAllowRules()): { permissions: { allow: string[] } } {
  return { permissions: { allow: [...rules] } }
}

const DENIED_RE =
  /permission that headless mode cannot prompt|auto-denied|soft-denying|required the "?(?:command|unsandboxed)"? permission|permissions\.allow/i

export function isAgyPermissionDenied(text: string): boolean {
  return DENIED_RE.test(text)
}

/** Find the command `agy` says it was denied, when the notice names it. */
export function agyDeniedCommand(text: string): string | null {
  const patterns = [
    /CommandLine"?\s*:\s*"([^"]+)"/i,
    /denied (?:the )?command[:\s]+["']?([^"'\n.;]+)/i,
    /command[:\s]+["']([^"']+)["']/i,
    /allow-rule[^.\n]*?(?:e\.g\.|for example,?)\s*([A-Za-z0-9_.-]+(?:\s+[^\n.)]+)?)/i
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (!match) continue
    const value = match[1].replace(/\s+/g, ' ').trim()
    if (!value || /^<.*>$/.test(value) || /^command/.test(value)) continue
    return value.slice(0, 160)
  }
  return null
}

/**
 * Plain-words error for a denied Antigravity command. It names the command and
 * the exact rule to add when `agy` still denies it.
 */
export function agyPermissionMessage(text: string, rules: string[] = agyAllowRules()): string | null {
  if (!isAgyPermissionDenied(text)) return null
  const command = agyDeniedCommand(text)
  const rule = command ? suggestAgyRule(command) : 'command(regex:<command>( .*)?)'
  const added = rules.map((item) => item.replace(/^command\(regex:|\]$/g, '').replace(/\)$/, '')).length
  const list = rules.map((item) => item.replace(/^command\(/, '').replace(/\)$/, '')).join(', ')
  if (command) {
    return `Antigravity was denied the command "${command}" because headless mode cannot ask for permission. Nucleus sent ${added} narrow allow rule${added === 1 ? '' : 's'} for this run (${list}). If the command is still denied, add this rule under permissions.allow in ${AGY_SETTINGS_HINT}: ${rule}`
  }
  return `Antigravity was denied a command because headless mode cannot ask for permission. Nucleus sent ${added} narrow allow rule${added === 1 ? '' : 's'} for this run (${list}). If agy still denies, open the agent log for the denied command, then add a rule like ${rule} under permissions.allow in ${AGY_SETTINGS_HINT}.`
}
