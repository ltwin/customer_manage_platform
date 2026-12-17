import { useCallback, useEffect, useState } from 'react'
import { onCanvasInvalidate } from '../../creative-canvas/editor/canvasEvents.ts'
import { type ImageManifest, type ImageRunPage, type ImageState, readImageRevision, decodeRunImage,
  readRunPage, batchGetImageManifests } from '../api.ts'
import { collectRunPages } from '../state/runChanges.ts'

export function useImageRun(doc: string, run: string | null, revision?: string) {
  const [plan, setPlan] = useState<ImageRunPage>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const refresh = useCallback(() => setRetry(n => n + 1), [])
  useEffect(() => {
    setError('')
    if (!run) return
    const controller = new AbortController()
    const { signal } = controller
    let loading = false, again = false
    const load = async () => {
      if (loading) { again = true; return }
      loading = true
      try {
        const first = await readRunPage(doc, run, signal)
        const next = await collectRunPages(first, cursor => readRunPage(doc, run, signal, { cursor }))
        if (!signal.aborted) {
          setPlan(old => old?.plan_id === next.plan_id ? old : next)
          setError('')
        }
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : '无法读取本轮改动')
      } finally {
        loading = false
        if (again && !signal.aborted) { again = false; void load() }
      }
    }
    void load()
    const off = onCanvasInvalidate(() => void load())
    return () => { controller.abort(); off() }
  }, [doc, run, revision, retry])
  return { plan: plan?.run_id === run && plan.document_id === doc ? plan : undefined, error, refresh }
}

export async function comparisonImage(plan: ImageRunPage, key: string, known: ReadonlyMap<string, ImageManifest>, signal: AbortSignal) {
  let image: ImageState
  if (key === 'before' && plan.before_revision) {
    const revision = await readImageRevision(plan.document_id, plan.before_revision, undefined, signal)
    const state = (revision.view as { image?: ImageRunPage['preview'] }).image
    if (!state) throw new Error('运行前版本不可用')
    image = decodeRunImage(state)
  } else {
    const result = await readRunPage(plan.document_id, plan.run_id, signal, { preview_key: key, plan_id: plan.plan_id })
    if (result.plan_id !== plan.plan_id || !result.preview) throw new Error('清单已变化，请重新对比')
    image = decodeRunImage(result.preview)
  }
  const missing = image.layers.flatMap(l => [
    l.manifest_root_id, l.mask?.manifest_root_id, l.transform_source?.manifest_root_id,
  ]).filter((id): id is string => !!id && !known.has(id))
  const manifests = new Map(known)
  for (const [id, manifest] of Object.entries(await batchGetImageManifests(missing, signal))) manifests.set(id, manifest)
  return { image, manifests }
}
