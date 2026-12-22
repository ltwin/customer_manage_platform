import { useDeferredValue, useMemo, useState } from 'react'
import { blank } from '../../creative-canvas/assets/query.ts'
import { useAssetList } from '../../creative-canvas/assets/useLibrary.ts'
import type { CanvasNode } from '../../creative-canvas/editor/api.ts'
import { fromAsset, fromNode, matchesMaterial } from '../state/materials.ts'

// Both pickers resolve the exact same immutable image, including card views.
export function useMaterialCandidates(tab: 'project' | 'canvas' | 'assets' | 'cards' | 'local',
  query: string, canvas: string, nodes: readonly CanvasNode[], visible = true) {
  const text = useDeferredValue(query)
  const [refresh, setRefresh] = useState(0)
  const library = tab === 'assets' || tab === 'cards'
  const params = useMemo(() => ({ ...blank(), kind: tab === 'assets' ? 'image' as const : 'character' as const,
    q: text.trim() }), [tab, text])
  const list = useAssetList(params, refresh, library && visible)
  const candidates = useMemo(() => library ? (list.page?.items ?? []).flatMap(fromAsset) :
    tab === 'canvas' ? nodes.flatMap(n => fromNode(canvas, n)).filter(m => matchesMaterial(m, text)) : [],
    [library, list.page, nodes, canvas, tab, text])
  const reload = () => setRefresh(n => n + 1)
  return { candidates, text, library, reload, loading: library && list.loading, error: library && list.error,
    next: library && list.page?.next_cursor ? {
      load: list.stale ? reload : list.loadMore, busy: list.more === 'loading' || list.refreshing,
      title: list.stale ? '资产已更新，重新加载' : '加载更多',
    } : undefined }
}
