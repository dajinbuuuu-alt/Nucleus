import { describe, expect, it } from 'vitest'
import { WORK_TABS, noteBadge, parseViewMode, workTabLabel } from './workTabs'

describe('work view helpers', () => {
  it('opens Chat for missing or unknown saved values and Work only for table', () => {
    expect(parseViewMode('table')).toBe('table')
    expect(parseViewMode('thread')).toBe('thread')
    expect(parseViewMode(null)).toBe('thread')
    expect(parseViewMode('pool')).toBe('thread')
  })

  it('labels the three Work tabs in order', () => {
    expect(WORK_TABS).toEqual(['table', 'pool', 'notes'])
    expect(WORK_TABS.map(workTabLabel)).toEqual(['Table', 'Pool', 'Notes'])
  })

  it('shows a note badge only when active notes exist', () => {
    expect(noteBadge(0)).toBeNull()
    expect(noteBadge(-1)).toBeNull()
    expect(noteBadge(7)).toBe('7')
  })
})
