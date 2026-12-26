export type MainViewMode = 'thread' | 'table'
export type WorkTab = 'table' | 'pool' | 'notes'

export const WORK_TABS: WorkTab[] = ['table', 'pool', 'notes']

const WORK_TAB_LABEL: Record<WorkTab, string> = {
  table: 'Table',
  pool: 'Pool',
  notes: 'Notes'
}

/** Maps the saved main view value to the view shown at startup. Unknown values fall back to Chat. */
export function parseViewMode(stored: string | null | undefined): MainViewMode {
  return stored === 'table' ? 'table' : 'thread'
}

export function workTabLabel(tab: WorkTab): string {
  return WORK_TAB_LABEL[tab]
}

/** The note count shown as a small badge, or null when there is nothing to show. */
export function noteBadge(activeNoteCount: number): string | null {
  return activeNoteCount > 0 ? String(activeNoteCount) : null
}
