import { EFFORT_LEVELS } from '@shared/runOptions'

/**
 * Stops of the Deep think slider. The first stop is the current default
 * (empty effort = Auto, the model default). The rest keep EFFORT_LEVELS order.
 */
export const EFFORT_SLIDER_STOPS: readonly { value: string; label: string }[] = [
  { value: '', label: 'Auto' },
  ...EFFORT_LEVELS.map((level) => ({ value: level, label: level }))
]

export const EFFORT_SLIDER_MAX = EFFORT_SLIDER_STOPS.length - 1

/** Slider position for an effort value. Unknown values fall back to Auto. */
export function effortSliderIndex(value: string): number {
  const index = EFFORT_SLIDER_STOPS.findIndex((stop) => stop.value === value)
  return index < 0 ? 0 : index
}

/** Effort value sent with the turn options for a slider position. */
export function effortSliderValue(index: number): string {
  const clamped = Math.min(Math.max(Math.round(index), 0), EFFORT_SLIDER_MAX)
  return EFFORT_SLIDER_STOPS[clamped].value
}

/** Visible level name beside the slider. */
export function effortSliderLabel(value: string): string {
  return EFFORT_SLIDER_STOPS[effortSliderIndex(value)].label
}

/** Filled part of the track, as a CSS percentage. */
export function effortSliderFill(value: string): string {
  const pct = EFFORT_SLIDER_MAX === 0 ? 0 : (effortSliderIndex(value) / EFFORT_SLIDER_MAX) * 100
  return `${pct}%`
}

/** Glow strength from 0 (Auto) to 1 (max). */
export function effortSliderGlow(value: string): string {
  const strength = EFFORT_SLIDER_MAX === 0 ? 0 : effortSliderIndex(value) / EFFORT_SLIDER_MAX
  return strength.toFixed(3)
}
