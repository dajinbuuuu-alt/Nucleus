import type { NucleusBridge } from '@shared/types'
import { createDemoBridge } from './demo'

/**
 * The desktop preload bridge is always present in Electron.
 * A plain browser (used only for design previews) gets sample data instead.
 */
export const bridge: NucleusBridge = window.nucleus ?? createDemoBridge()
