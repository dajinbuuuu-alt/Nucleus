import type { NucleusBridge } from '@shared/types'

declare global {
  interface Window {
    nucleus: NucleusBridge
  }
}

export {}
