import { useState, useEffect } from 'react'
import { read } from '../creative-canvas/editor/api.ts'
import { inspirationStudio, socialApi } from '../shootbinding/version.ts'

type Capabilities = {
  platforms: string[] | null
  paging?: Record<string, 'native' | 'metered' | 'batch' | 'single'>
}
export function useSources(enabled = true) {
  const [sources, set] = useState<Capabilities>({ platforms: [] })
  useEffect(() => {
    if (!enabled || !inspirationStudio) return
    const ctl = new AbortController()
    void read<Capabilities>(socialApi + 'platforms', ctl.signal)
      .then((r) => {
        if (!ctl.signal.aborted) set(r)
      })
      .catch(() => {})
    return () => ctl.abort()
  }, [enabled])
  return { configured: sources.platforms ?? [], paging: sources.paging ?? {} }
}
export function usePlatforms(enabled = true) {
  return useSources(enabled).configured
}
