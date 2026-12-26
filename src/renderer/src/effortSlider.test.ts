import { describe, expect, it } from 'vitest'
import { EFFORT_LEVELS } from '@shared/runOptions'
import {
  EFFORT_SLIDER_MAX,
  EFFORT_SLIDER_STOPS,
  effortSliderFill,
  effortSliderGlow,
  effortSliderIndex,
  effortSliderLabel,
  effortSliderValue
} from './effortSlider'

describe('Deep think effort slider', () => {
  it('keeps Auto as the default stop and the effort levels in their order', () => {
    expect(EFFORT_SLIDER_STOPS[0]).toEqual({ value: '', label: 'Auto' })
    expect(EFFORT_SLIDER_STOPS.slice(1).map((stop) => stop.value)).toEqual([...EFFORT_LEVELS])
    expect(EFFORT_SLIDER_MAX).toBe(EFFORT_LEVELS.length)
  })

  it('maps an effort value to a slider position and back without changes', () => {
    expect(effortSliderIndex('')).toBe(0)
    for (const level of EFFORT_LEVELS) {
      const index = effortSliderIndex(level)
      expect(effortSliderValue(index)).toBe(level)
      expect(effortSliderLabel(level)).toBe(level)
    }
    expect(effortSliderValue(effortSliderIndex(''))).toBe('')
  })

  it('falls back to Auto for unknown or missing values and clamps the index', () => {
    expect(effortSliderIndex('unknown')).toBe(0)
    expect(effortSliderLabel('unknown')).toBe('Auto')
    expect(effortSliderLabel('')).toBe('Auto')
    expect(effortSliderValue(-3)).toBe('')
    expect(effortSliderValue(99)).toBe('max')
  })

  it('grows the fill and the glow as effort goes up', () => {
    expect(effortSliderFill('')).toBe('0%')
    expect(effortSliderFill('max')).toBe('100%')
    expect(parseFloat(effortSliderFill('high'))).toBeGreaterThan(0)
    expect(parseFloat(effortSliderFill('high'))).toBeLessThan(100)
    expect(effortSliderGlow('')).toBe('0.000')
    expect(effortSliderGlow('max')).toBe('1.000')
    expect(parseFloat(effortSliderGlow('xhigh'))).toBeGreaterThan(parseFloat(effortSliderGlow('low')))
  })
})
