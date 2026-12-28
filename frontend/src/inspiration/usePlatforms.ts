import { useState, useEffect } from 'react'
import { read } from '../creative-canvas/editor/api.ts'
import { inspirationStudio } from '../shootbinding/version.ts'

// Only report configured sources. Opening the controls never sends a keyword.
export function usePlatforms(enabled = true) {
  const [platforms, set] = useState<string[]>([])
  useEffect(() => {
    if (!enabled || !inspirationStudio) return
    const ctl = new AbortController()
    void read<{ platforms: string[] | null }>('/v29/social/platforms', ctl.signal)
      .then((r) => {
        if (!ctl.signal.aborted) set(r.platforms ?? [])
      })
      .catch(() => {})
    return () => ctl.abort()
  }, [enabled])
  return platforms
}
