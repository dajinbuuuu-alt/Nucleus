import { describe, expect, it } from 'vitest'
import {
  ROUTER_JSON_SCHEMA,
  RouterError,
  buildRouterCodexArgs,
  parsePlanText,
  routerFailureMessage,
  routerLabel,
  validatePlan
} from './router'
import { INVALID_SCHEMA_MESSAGE } from './agents/parsers'

const ready = ['codex', 'opencode', 'antigravity'] as const

describe('validatePlan', () => {
  it('keeps valid tasks in order and fills a missing summary', () => {
    const plan = validatePlan(
      {
        tasks: [
          { agent: 'opencode', role: 'research', title: ' Map states ', instructions: ' Read the drawer. ' },
          { agent: 'codex', role: 'work', title: 'Add button', instructions: 'Add the copy button.' }
        ]
      },
      [...ready],
      'edit'
    )
    expect(plan.tasks.map((task) => [task.agent, task.role, task.title])).toEqual([
      ['opencode', 'research', 'Map states'],
      ['codex', 'work', 'Add button']
    ])
    expect(plan.summary).toContain('OpenCode')
    expect(plan.tasks[0].instructions).toBe('Read the drawer.')
  })

  it('drops agents that are not ready, unknown ids, duplicates and malformed tasks', () => {
    const plan = validatePlan(
      {
        summary: 'Only Codex can run.',
        tasks: [
          { agent: 'freebuff', role: 'work', title: 'Not ready', instructions: 'x' },
          { agent: 'gpt', role: 'work', title: 'Unknown', instructions: 'x' },
          { agent: 'codex', role: 'research', title: '', instructions: 'x' },
          { agent: 'codex', role: 'research', title: 'No instructions', instructions: '  ' },
          { agent: 'opencode', role: 'plan', title: 'Bad role', instructions: 'x' },
          { agent: 'codex', role: 'work', title: 'First', instructions: 'Do it.' },
          { agent: 'codex', role: 'review', title: 'Duplicate', instructions: 'Again.' }
        ]
      },
      [...ready],
      'edit'
    )
    expect(plan.tasks).toHaveLength(1)
    expect(plan.tasks[0]).toMatchObject({ agent: 'codex', role: 'work', title: 'First' })
    expect(plan.summary).toBe('Only Codex can run.')
  })

  it('turns a work assignment into read-only research in read-only mode', () => {
    const plan = validatePlan(
      { tasks: [{ agent: 'codex', role: 'work', title: 'Fix it', instructions: 'Change the file.' }] },
      ['codex'],
      'read-only'
    )
    expect(plan.tasks[0].role).toBe('research')
    expect(plan.tasks[0].instructions).toMatch(/^Do not change any files\./)
    expect(plan.tasks[0].instructions).toContain('Change the file.')
    expect(plan.summary).toContain('Codex')
  })

  it('rejects a plan with nothing usable', () => {
    expect(() => validatePlan({ tasks: [] }, ['codex'], 'edit')).toThrow(RouterError)
    expect(() => validatePlan({ tasks: 'none' }, ['codex'], 'edit')).toThrow(/no task list/)
    expect(() => validatePlan([], ['codex'], 'edit')).toThrow(/not a JSON plan/)
  })

  it('caps overly long text fields', () => {
    const plan = validatePlan(
      {
        tasks: [
          {
            agent: 'codex',
            role: 'research',
            title: 'T'.repeat(200),
            instructions: 'I'.repeat(7000)
          }
        ]
      },
      ['codex'],
      'edit'
    )
    expect(plan.tasks[0].title).toHaveLength(120)
    expect(plan.tasks[0].instructions).toHaveLength(6000)
  })
})

describe('parsePlanText', () => {
  it('accepts JSON wrapped in prose or a code fence', () => {
    const text = 'Here is the plan:\n```json\n{"summary":"Go","tasks":[{"agent":"codex","role":"research","title":"Look","instructions":"Inspect."}]}\n```'
    const plan = parsePlanText(text, ['codex'], 'edit')
    expect(plan.summary).toBe('Go')
    expect(plan.tasks).toHaveLength(1)
  })

  it('throws a router error for non-JSON text', () => {
    expect(() => parsePlanText('I cannot help with that.', ['codex'], 'edit')).toThrow(RouterError)
  })
})

describe('router helpers', () => {
  it('labels the router by kind', () => {
    expect(routerLabel({ kind: 'codex', codexModel: '', baseUrl: '', model: '', effort: '' })).toBe('Codex · default model')
    expect(routerLabel({ kind: 'codex', codexModel: 'gpt-5-codex-mini', baseUrl: '', model: '', effort: 'high' })).toBe(
      'Codex · gpt-5-codex-mini · high'
    )
    expect(
      routerLabel({ kind: 'openai-compatible', codexModel: '', baseUrl: 'http://localhost:11434/v1', model: 'qwen', effort: '' })
    ).toBe('qwen · localhost:11434')
    expect(routerLabel({ kind: 'ollama', codexModel: '', baseUrl: 'http://localhost:11434', model: 'dolphin3:8b', effort: '' })).toBe(
      'Ollama · dolphin3:8b'
    )
  })

  it('keeps the schema strict for Codex structured output', () => {
    expect(ROUTER_JSON_SCHEMA.additionalProperties).toBe(false)
    expect(ROUTER_JSON_SCHEMA.required).toEqual(['summary', 'tasks'])
    expect(ROUTER_JSON_SCHEMA.properties.tasks.items.required).toEqual([
      'agent',
      'role',
      'difficulty',
      'title',
      'instructions'
    ])
    expect(ROUTER_JSON_SCHEMA.properties.tasks.items.properties.agent.enum).toEqual([
      'codex',
      'opencode',
      'antigravity',
      'freebuff'
    ])
  })

  it('lists every property in required and uses valid types for every object in every schema', () => {
    const validTypes = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
    const walk = (node: unknown, path: string): void => {
      expect(node, path).toBeTruthy()
      if (!node || typeof node !== 'object' || Array.isArray(node)) return
      const schema = node as Record<string, unknown>
      if (schema.type !== undefined) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type]
        for (const type of types) {
          expect(validTypes.has(String(type)), `${path}.type`).toBe(true)
        }
      }
      if (schema.enum !== undefined) {
        expect(Array.isArray(schema.enum), `${path}.enum`).toBe(true)
        expect((schema.enum as unknown[]).length, `${path}.enum`).toBeGreaterThan(0)
      }
      const properties = schema.properties as Record<string, unknown> | undefined
      if (properties) {
        expect(schema.type, `${path}.type`).toBe('object')
        expect(Array.isArray(schema.required), `${path}.required`).toBe(true)
        expect([...(schema.required as string[])].sort(), `${path}.required`).toEqual(
          Object.keys(properties).sort()
        )
        for (const [key, child] of Object.entries(properties)) walk(child, `${path}.properties.${key}`)
      }
      if (schema.items !== undefined) {
        expect(schema.type, `${path}.type`).toBe('array')
        walk(schema.items, `${path}.items`)
      }
    }
    for (const [name, schema] of Object.entries({ ROUTER_JSON_SCHEMA })) {
      walk(schema, name)
    }
  })

  it('passes the non-interactive approval policy to the Codex router', () => {
    const args = buildRouterCodexArgs({
      schemaFile: '/tmp/schema.json',
      outputFile: '/tmp/plan.json',
      model: 'gpt-5-codex',
      effort: 'high'
    })
    const config = args.reduce<string[]>((list, arg, index) => {
      if (arg === '-c') list.push(args[index + 1])
      return list
    }, [])
    expect(config).toContain('approval_policy="never"')
    expect(args).toContain('--output-schema')
    expect(args).toContain('-m')
    expect(args[0]).toBe('exec')
  })

  it('turns a Codex schema rejection into a plain sentence', () => {
    const message = routerFailureMessage(
      'Codex router failed: Invalid schema for response_format \'codex_output_schema\': Missing \'difficulty\'.'
    )
    expect(message).toBe(INVALID_SCHEMA_MESSAGE)
    const json = JSON.stringify({
      type: 'error',
      error: { message: "Invalid schema for response_format 'codex_output_schema'", code: 'invalid_json_schema' },
      status: 400
    })
    expect(routerFailureMessage('The router endpoint returned HTTP 400.', json)).toBe(INVALID_SCHEMA_MESSAGE)
  })
})
