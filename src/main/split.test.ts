import { describe, expect, it } from 'vitest'
import { splitTask, validateSplitProposal } from './split'

const brief = (requirements: string[]) => ({
  whatYouWant: 'Change the app',
  requirements,
  doneLooksLike: 'It works.',
  assumptions: []
})

describe('task split', () => {
  it('splits a normal task into two parts with no shared files', () => {
    const result = splitTask({
      title: 'Update two pages',
      instructions: 'Change src/a.ts and src/b.ts.',
      message: 'Update src/a.ts and src/b.ts.',
      brief: brief(['Update src/a.ts with the new button', 'Update src/b.ts with a test']),
      projectFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts']
    })
    expect(result.split.state).toBe('ready')
    expect(result.split.source).toBe('requirements')
    expect(result.split.parts).toHaveLength(2)
    const [a, b] = result.split.parts
    expect(a.id).toBe('A')
    expect(b.id).toBe('B')
    const ownsA = a.owns.map((item) => item.toLowerCase())
    const ownsB = b.owns.map((item) => item.toLowerCase())
    expect(ownsA.some((item) => ownsB.includes(item))).toBe(false)
    expect(ownsA).toContain('src/a.ts')
    expect(ownsB).toContain('src/b.ts')
    expect(a.instructions).toContain('new button')
    expect(b.instructions).toContain('a test')
  })

  it('drops a file claimed by both parts in a model split and keeps the rest', () => {
    const checked = validateSplitProposal({
      parts: [
        { title: 'Part one', instructions: 'Edit the button.', owns: ['src/a.ts', 'src/shared.ts'] },
        { title: 'Part two', instructions: 'Edit the test.', owns: ['src/b.ts', 'src/shared.ts'] }
      ]
    })
    expect(checked.ok).toBe(true)
    expect(checked.dropped).toEqual(['src/shared.ts'])
    expect(checked.parts[0].owns).toEqual(['src/a.ts'])
    expect(checked.parts[1].owns).toEqual(['src/b.ts'])
    expect(checked.parts[0].owns).not.toContain('src/shared.ts')
    expect(checked.parts[1].owns).not.toContain('src/shared.ts')
  })

  it('rejects a model split with an empty part or a missing part', () => {
    const empty = validateSplitProposal({
      parts: [
        { title: 'Part A', instructions: 'Do the first half.', owns: ['src/a.ts'] },
        { title: 'Part B', instructions: '   ', owns: ['src/b.ts'] }
      ]
    })
    expect(empty.ok).toBe(false)
    expect(empty.reason).toMatch(/empty/i)

    const missing = validateSplitProposal({
      parts: [{ title: 'Part A', instructions: 'Do the first half.', owns: ['src/a.ts'] }]
    })
    expect(missing.ok).toBe(false)
    expect(missing.reason).toMatch(/two parts/i)

    const oneOwnsNothing = validateSplitProposal({
      parts: [
        { title: 'Part A', instructions: 'Do the first half.', owns: ['src/shared.ts'] },
        { title: 'Part B', instructions: 'Do the second half.', owns: ['src/shared.ts'] }
      ]
    })
    expect(oneOwnsNothing.ok).toBe(false)
  })

  it('repairs a bad model split by falling back to the brief requirements', () => {
    const result = splitTask({
      title: 'Two changes',
      instructions: 'Change src/a.ts and src/b.ts.',
      message: 'Change src/a.ts and src/b.ts.',
      brief: brief(['Change src/a.ts', 'Change src/b.ts']),
      projectFiles: ['src/a.ts', 'src/b.ts'],
      proposal: {
        parts: [{ title: 'Only one', instructions: 'Everything.', owns: ['src/a.ts', 'src/b.ts'] }]
      }
    })
    expect(result.usedProposal).toBe(false)
    expect(result.split.state).toBe('ready')
    expect(result.split.source).toBe('requirements')
    expect(result.split.parts).toHaveLength(2)
  })

  it('does not split a one-file task, even when a proposal asks to', () => {
    const result = splitTask({
      title: 'Fix one file',
      instructions: 'Change src/only.ts to add the flag.',
      message: 'Change src/only.ts to add the flag.',
      brief: brief(['Add the flag to src/only.ts', 'Keep the tests passing for src/only.ts']),
      projectFiles: ['src/only.ts', 'src/other.ts'],
      proposal: {
        parts: [
          { title: 'A', instructions: 'Add the flag.', owns: ['src/only.ts'] },
          { title: 'B', instructions: 'Run tests.', owns: ['src/only.ts'] }
        ]
      }
    })
    expect(result.split.state).toBe('not_split')
    expect(result.split.reason).toContain('one file')
    expect(result.split.parts).toEqual([])
  })

  it('does not split one clear change that names no files', () => {
    const result = splitTask({
      title: 'Small fix',
      instructions: 'Make the button blue.',
      message: 'Make the button blue.',
      brief: brief(['Make the button blue.'])
    })
    expect(result.split.state).toBe('not_split')
    expect(result.split.reason).toMatch(/one clear change/i)
  })

  it('never splits a motion video or another single creative deliverable', () => {
    const video = splitTask({
      title: 'Make a motion video',
      instructions: 'Create a 30 second motion video with title cards and music.',
      message: 'Make a motion video for the product launch.',
      brief: brief(['Write the scenes', 'Add the music', 'Render the final video']),
      projectFiles: ['scenes/scene1.html', 'scenes/scene2.html', 'src/render.ts', 'package.json'],
      proposal: {
        parts: [
          { title: 'Scenes', instructions: 'Write the scenes.', owns: ['scenes/scene1.html'] },
          { title: 'Render', instructions: 'Render the video.', owns: ['src/render.ts'] }
        ]
      }
    })
    expect(video.split.state).toBe('not_split')
    expect(video.split.reason).toMatch(/creative deliverable/i)
    expect(video.usedProposal).toBe(false)
  })

  it('does not split two requirements that name no separate files', () => {
    const result = splitTask({
      title: 'Improve the app',
      instructions: 'Make the app faster and nicer.',
      message: 'Make the app faster and nicer.',
      brief: brief(['Make the app faster.', 'Make the app nicer.'])
    })
    expect(result.split.state).toBe('not_split')
    expect(result.split.reason).toMatch(/separate files|clear separate parts/i)
  })

  it('splits by the file list when the brief has no requirements', () => {
    const result = splitTask({
      title: 'Edit files',
      instructions: 'Update src/a.ts and src/b.ts in the same way.',
      message: 'Update src/a.ts and src/b.ts.',
      projectFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts']
    })
    expect(result.split.state).toBe('ready')
    expect(result.split.source).toBe('files')
    expect(result.split.parts[0].owns).toEqual(['src/a.ts'])
    expect(result.split.parts[1].owns).toEqual(['src/b.ts'])
  })
})
