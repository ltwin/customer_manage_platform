import { useState, useEffect } from 'react'
import { version } from '../shootbinding/version.ts'
import { read } from '../creative-canvas/editor/api.ts'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'
import type { Selection } from './choices.ts'
import { pictures, type Sheet, type Reference } from './research.ts'
import type { SocialPage } from './social.ts'
const path = '/' + version + '/reference-choice'
export function useStudies(blocks: AgentBlock[], active: boolean) {
  const key = active
    ? blocks.map((b) => new URLSearchParams({ run: b.run_id, block: b.id }).toString()).join('|')
    : ''
  const [state, set] = useState<{
    key: string
    items: Reference[]
    selections: Selection[]
    pages: SocialPage[]
    failed: boolean
  }>()
  const [reload, bump] = useState(0)
  useEffect(() => {
    if (!key) return
    const ctl = new AbortController()
    void Promise.allSettled(
      key.split('|').map(async (q) => {
        const detail = await read<{ result: string }>(path + '?' + q, ctl.signal)
        const data = JSON.parse(detail.result) as Sheet | Selection | SocialPage
        if ('search_id' in data) {
          const params = new URLSearchParams(q)
          data.run = params.get('run') ?? ''
          data.block = params.get('block') ?? ''
        }
        return data
      }),
    ).then((all) => {
      if (!ctl.signal.aborted)
        set({
          key,
          items: pictures(
            all.flatMap((r) => (r.status === 'fulfilled' && 'cells' in r.value ? [r.value] : [])),
          ),
          pages: all.flatMap((r) => (r.status === 'fulfilled' && 'search_id' in r.value ? [r.value] : [])),
          selections: all.flatMap((r) =>
            r.status === 'fulfilled' && 'selection_id' in r.value ? [r.value] : [],
          ),
          failed: all.some((r) => r.status === 'rejected'),
        })
    })
    return () => ctl.abort()
  }, [key, reload])
  return {
    pages: state?.key === key ? state.pages : [],
    items: state?.key === key ? state.items : [],
    selections: state?.key === key ? state.selections : [],
    failed: state?.key === key && state.failed,
    retry: () => bump((x) => x + 1),
  }
}
