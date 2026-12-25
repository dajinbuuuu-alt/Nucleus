import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import {
  codexEffortsForModel,
  modelForTask,
  normalizeOpenAiBase,
  ollamaOrigin,
  openAiEndpoint,
  parseAgyModelLines,
  parseCodexModelList,
  parseOllamaModels,
  parseOpenAiModels,
  parseOpenCodeModelLines,
  routerEffort,
  routerModel
} from './models'

describe('OpenAI-compatible base URLs', () => {
  it('adds /v1 to an origin and keeps an explicit path', () => {
    expect(normalizeOpenAiBase('http://localhost:11434')).toBe('http://localhost:11434/v1')
    expect(normalizeOpenAiBase('http://localhost:11434/')).toBe('http://localhost:11434/v1')
    expect(normalizeOpenAiBase('http://localhost:11434/v1')).toBe('http://localhost:11434/v1')
    expect(normalizeOpenAiBase('http://127.0.0.1:1234/api/v1/')).toBe('http://127.0.0.1:1234/api/v1')
    expect(normalizeOpenAiBase('')).toBe('http://localhost:11434/v1')
  })

  it('builds the chat endpoint and the Ollama origin', () => {
    expect(openAiEndpoint('http://localhost:11434')).toBe('http://localhost:11434/v1/chat/completions')
    expect(openAiEndpoint('http://127.0.0.1:11434/v1/chat/completions')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions'
    )
    expect(ollamaOrigin('http://localhost:11434/v1')).toBe('http://localhost:11434')
    expect(ollamaOrigin('not a url')).toBe('http://localhost:11434')
  })
})

describe('model list parsers', () => {
  it('reads an OpenAI-compatible /v1/models reply and drops junk', () => {
    expect(
      parseOpenAiModels({
        data: [{ id: 'qwen3-coder' }, { id: 'llama3.3' }, { id: 'qwen3-coder' }, { nope: true }, null]
      }).map((model) => model.id)
    ).toEqual(['llama3.3', 'qwen3-coder'])
    expect(parseOpenAiModels({ models: ['x'] })).toEqual([])
  })

  it('reads Ollama /api/tags names and model fields', () => {
    const models = parseOllamaModels({
      models: [{ name: 'dolphin3:8b' }, { model: 'qwen3-abliterated:8b' }, { name: 'dolphin3:8b' }]
    })
    expect(models.map((model) => model.id)).toEqual(['dolphin3:8b', 'qwen3-abliterated:8b'])
  })

  it('reads OpenCode model lines and ignores warnings and URLs', () => {
    const stdout = [
      '\u001b[32mopencode/grok-code\u001b[0m',
      'anthropic/claude-sonnet-4-5',
      'Warning: cache is empty',
      'https://example.com/model',
      'opencode/grok-code',
      ''
    ].join('\r\n')
    expect(parseOpenCodeModelLines(stdout).map((model) => model.id)).toEqual([
      'anthropic/claude-sonnet-4-5',
      'opencode/grok-code'
    ])
  })

  it('reads Antigravity slugs with labels and plain slugs', () => {
    const stdout = ['gemini-3-pro    Gemini 3 Pro', 'claude-sonnet-4-5\tClaude Sonnet 4.5', 'gpt-5.3', 'header', ''].join('\n')
    expect(parseAgyModelLines(stdout)).toEqual([
      { id: 'gemini-3-pro', label: 'Gemini 3 Pro' },
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
      { id: 'gpt-5.3' }
    ])
  })

  it('reads the Codex model/list result with per-model reasoning levels', () => {
    const models = parseCodexModelList({
      data: [
        {
          id: 'gpt-5.3-codex',
          model: 'gpt-5.3-codex',
          displayName: 'GPT-5.3 Codex',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: 'fast' },
            { reasoningEffort: 'high' },
            { reasoningEffort: 'high' },
            'max'
          ],
          defaultReasoningEffort: 'medium'
        },
        { model: 'hidden-model', hidden: true },
        { id: 'plain-model' },
        { id: '' }
      ]
    })
    expect(models).toEqual([
      {
        id: 'gpt-5.3-codex',
        label: 'GPT-5.3 Codex',
        efforts: ['low', 'high', 'max'],
        defaultEffort: 'medium'
      },
      { id: 'plain-model' }
    ])
  })
})

describe('effort and model selection', () => {
  const models = [
    { id: 'gpt-5.3-codex', efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'medium' },
    { id: 'mini', efforts: ['low', 'high'] }
  ]

  it('uses a model-specific effort list with a fallback when no list is known', () => {
    expect(codexEffortsForModel(models, 'gpt-5.3-codex')).toEqual(['low', 'medium', 'high', 'max'])
    expect(codexEffortsForModel(models, 'mini')).toEqual(['low', 'high'])
    expect(codexEffortsForModel(models, '')).toEqual(['low', 'medium', 'high', 'max'])
    expect(codexEffortsForModel(models, 'unknown')).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(codexEffortsForModel([], '')).toEqual(['low', 'medium', 'high', 'xhigh'])
  })

  it('returns the router model and effort only for the matching router kind', () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      router: { kind: 'ollama', codexModel: 'ignored', baseUrl: 'http://localhost:11434', model: 'dolphin3:8b', effort: 'high' }
    }
    expect(routerModel(settings)).toBe('dolphin3:8b')
    expect(routerEffort(settings)).toBe('')
    const codexRouter: AppSettings = {
      ...settings,
      router: { ...settings.router, kind: 'codex', codexModel: 'gpt-5.3-codex', effort: 'xhigh' }
    }
    expect(routerModel(codexRouter)).toBe('gpt-5.3-codex')
    expect(routerEffort(codexRouter)).toBe('xhigh')
  })

  it('gives the reviewer its own model and effort and falls back to the worker slot', () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      models: { codex: 'worker-model', freebuff: '' },
      efforts: { codex: 'high' },
      reviewer: { agent: 'codex', model: 'review-model', effort: 'max' }
    }
    expect(modelForTask(settings, 'codex', 'work')).toEqual({ model: 'worker-model', effort: 'high' })
    expect(modelForTask(settings, 'codex', 'review')).toEqual({ model: 'review-model', effort: 'max' })
    expect(modelForTask(settings, 'opencode', 'review')).toEqual({ model: '', effort: '' })

    const fallback: AppSettings = { ...settings, reviewer: { agent: 'codex', model: '', effort: '' } }
    expect(modelForTask(fallback, 'codex', 'review')).toEqual({ model: 'worker-model', effort: '' })
  })
})
