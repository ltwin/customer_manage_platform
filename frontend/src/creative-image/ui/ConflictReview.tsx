import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { ApiError } from '../../api/transport.ts'
import {
  batchGetImageManifests, decideResolution, getResolution, decodeRunImage, isTransientImageError, issueImageTileTickets, startResolution,
  type ImageManifest, type ImageResolution, type ImageResolutionRequest, type ImageResolutionResult,
  type ImageResolutionStart, type ImageResolutionStartRequest, type ImageState,
} from '../api.ts'
import { ImageCompositor, type CompositorScene, type ViewportCamera } from '../engine/compositor.ts'
import type { ImageGpuDevice } from '../engine/device.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { collectManifestRootIDs } from '../state/apply.ts'
import { zoomComparison } from '../state/runChanges.ts'
import type { ImageSession } from '../state/session.ts'
import type { HistoryBlock } from '../state/undo.ts'
import type { ConflictDraft, ConflictPlan } from '../../creative-canvas/editor/imageComposer.ts'
import type { LocalReviewPreview } from '../state/pixelReviewSession.ts'
import type { Selection } from '../state/selection.ts'
import { PixelReview } from './PixelReview.tsx'

type Version = 'base' | 'current' | 'proposal'
type Mode = Version | 'diff' | 'manual'
type Device = { account: string; gpu: ImageGpuDevice; pool: TileWorkerPool }
type Props = Device & {
  doc: string
  canvasID: string
  nodeID: string
  session: ImageSession
  start: ImageResolutionStart | ConflictPlan
  selection?: Selection | null
  onAsk?: (draft: ConflictDraft) => void
  blocked?: HistoryBlock
  original: ViewportCamera
  epoch: number
  ready: boolean
  build: (image: ImageState, manifests: ReadonlyMap<string, ImageManifest>, epoch: number, move: null) => CompositorScene
  onClose: () => void
}

const captions = { base: '共同基线', current: '当前', proposal: '候选', diff: '差异', manual: '局部合并' }
const modes: Mode[] = ['base', 'current', 'proposal', 'diff', 'manual']

async function loadReview(account: string, doc: string, session: ImageSession,
  request: ImageResolutionStartRequest | ConflictPlan, signal: AbortSignal) {
  const review = 'resolution_id' in request
    ? await getResolution(account, doc, request.resolution_id, request.at_revision, signal)
    : await startResolution(account, doc, request, signal)
  if ('resolution_id' in request &&
      (!['open', 'proposed'].includes(review.state) || !review.pixel || !review.strategies.includes('manual')))
    throw new Error('此方案已处理或无法局部合并，请重新核对')
  const images = {
    base: decodeRunImage(review.base), current: decodeRunImage(review.current), proposal: decodeRunImage(review.proposal),
  }
  const manifests = new Map(session.snapshot().manifests)
  const required = new Set(Object.values(images).flatMap(image => [...collectManifestRootIDs(image)]))
  const missing = [...required].filter(root => !manifests.has(root))
  for (const [id, manifest] of Object.entries(await batchGetImageManifests(missing, signal))) manifests.set(id, manifest)
  if (missing.some(id => !manifests.has(id))) throw new Error('未能取得完整图像，请重新查看')
  return { review, images, manifests }
}

type Loaded = Awaited<ReturnType<typeof loadReview>>

// The live editor keeps its own camera, selection, history and GPU scene.
// Only the difference view needs a second comparison compositor.
function ReviewCanvas({ account, gpu, pool, scene, camera, blocks, onReady }: Device & {
  scene: CompositorScene; camera: ViewportCamera; blocks?: LocalReviewPreview['blocks']; onReady?: (ready: boolean) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<ImageCompositor | null>(null)
  useLayoutEffect(() => {
    const instance = new ImageCompositor({ gpu, pool, accountID: account, canvas: canvas.current!,
      onTelemetry: onReady && (t => onReady(t.previewMode === 'hd')),
      resolveTickets: async (ids, signal) => new Map((await issueImageTileTickets(ids, signal)).map(t => [t.tile_id, t.url])) })
    if (blocks) for (const [id, tile] of blocks) instance.adoptImportedTile(id, tile)
    renderer.current = instance
    const observer = new ResizeObserver(() => instance.scheduleRender())
    observer.observe(canvas.current!)
    return () => {
      observer.disconnect()
      instance.dispose()
      renderer.current = null
    }
  }, [account, gpu, pool, blocks, onReady])
  useLayoutEffect(() => { renderer.current!.setScene(scene) }, [scene, account, gpu, pool, blocks, onReady])
  useLayoutEffect(() => { renderer.current!.setCamera(camera) }, [camera, account, gpu, pool, blocks, onReady])
  return <canvas ref={canvas} className="cc-review-image" />
}

function versionLabel(images: Loaded['images'], review: ImageResolution, mode: Mode) {
  const text = captions[mode]
  if (mode === 'diff' || mode === 'manual') return text
  const target = (v: Version) => images[v].layers.find(l => l.id === review.layer_id)
  const layer = target(mode)
  if (!layer) return text
  const change = (key: 'opacity' | 'fill_opacity' | 'offset_x' | 'offset_y' | 'name' | 'visible' | 'blend_mode') =>
    target('current')?.[key] !== target('proposal')?.[key] || target('base')?.[key] !== target('current')?.[key]
  if (change('opacity')) return text + ' · ' + Math.round(layer.opacity * 100) + '%'
  if (change('fill_opacity')) return text + ' · 填充 ' + Math.round(layer.fill_opacity * 100) + '%'
  if (change('offset_x') || change('offset_y')) return text + ' · ' + layer.offset_x + ', ' + layer.offset_y
  if (change('visible')) return text + (layer.visible ? ' · 可见' : ' · 隐藏')
  if (change('name')) return text + ' · ' + layer.name
  if (change('blend_mode')) return text + ' · ' + layer.blend_mode
  return text
}

type PixelChoice = { candidate_root_id: string | null; region_input_id?: string }
type Decision = 'apply_proposal' | 'keep_current' | 'manual' | 'save_copy'

function ReviewBody({ doc, start, onAsk, selection, account, canvasID, nodeID, session, gpu, pool, original, blocked, build, epoch, ready,
  loaded, onClose, busy, setBusy }: Props & { loaded: Loaded; busy: boolean; setBusy: (value: boolean) => void }) {
  const { review, images, manifests } = loaded
  const plan = 'resolution_id' in start ? start : undefined
  const [mode, setMode] = useState<Mode>(plan ? 'manual' : 'current')
  const [camera, setCamera] = useState(original)
  const [stale, setStale] = useState(false)
  const [failure, setFailure] = useState('')
  const [retry, setRetry] = useState<ImageResolutionRequest>()
  const confirmed = useRef<ImageResolutionResult | null>(null)
  const sending = useRef(false)
  const pan = useRef<{ id: number; x: number; y: number; camera: ViewportCamera } | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const scenes = useMemo(() => ({
    base: build(images.base, manifests, epoch, null),
    current: build(images.current, manifests, epoch, null),
    proposal: build(images.proposal, manifests, epoch, null),
  }), [images, manifests, epoch, build])
  const binding = useMemo(() => ({
    account, document: doc, canvasID, nodeID, revision: review.at_revision, sessionID: review.resolution_id,
    layerID: review.layer_id, face: review.face === 'mask' ? 'mask' as const : 'image' as const,
  }), [account, doc, canvasID, nodeID, review])
  useEffect(() => {
    const el = stage.current!
    const zoom = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      setCamera(c => zoomComparison(c, e.clientX - rect.left, e.clientY - rect.top,
        rect.width, rect.height, false, Math.exp(-e.deltaY * .004)))
    }
    el.addEventListener('wheel', zoom, { passive: false })
    return () => el.removeEventListener('wheel', zoom)
  }, [])

  const can = (action: Decision) => review.strategies.includes(action)
  const disabled = !ready || stale || busy || !!retry
  const send = async (request: ImageResolutionRequest): Promise<boolean> => {
    if (sending.current || session.isDisposed) return false
    sending.current = true
    setBusy(true)
    setFailure('')
    try {
      const receipt = confirmed.current ?? await decideResolution(account, doc, review.resolution_id, request)
      confirmed.current = receipt
      if (plan) {
        if (receipt.state !== 'delegated') throw new Error('未能取得代办确认')
        plan.onDelegated()
      } else {
        await session.finishResolution(receipt, blocked)
      }
      onClose()
      return true
    } catch (e) {
      if (confirmed.current || isTransientImageError(e)) {
        // One stable envelope across uncertain network failures. After an
        // acknowledgement, retries only synchronize the personal history.
        setRetry(request)
        setFailure(confirmed.current ? '决定已保存，个人历史尚未同步。' : '未收到确认，请联网后重试。')
      } else {
        setRetry(undefined)
        setStale(e instanceof ApiError && [403, 404, 409].includes(e.status))
        setFailure(e instanceof ApiError && e.status === 409 ? '方案已过期，请关闭后重新核对。' :
          e instanceof Error ? e.message : '无法确认本次决定')
      }
      return false
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  const decide = (action: Decision, pixels?: PixelChoice) => {
    if (disabled || !can(action)) return Promise.resolve(false)
    return send({ operation_id: crypto.randomUUID(), client_created_at: new Date().toISOString(),
      payload: plan
        ? { action: 'delegate', at_revision: review.at_revision, run_id: plan.run_id, strategy: 'apply_proposal', ...pixels }
        : { action, at_revision: review.at_revision, ...pixels } })
  }
  const manual = review.pixel && can('manual')
  const ask = () => {
    const layer = images.current.layers.find(l => l.id === review.layer_id)
    if (disabled || !onAsk || !layer || plan) return
    onAsk({
      context: { document_id: doc, revision: review.at_revision, resolution_id: review.resolution_id,
        layer_ids: [review.layer_id], target: binding.face },
      label: layer.name + (binding.face === 'mask' ? ' · 蒙版' : '') + ' · v' + review.at_revision,
      canDelegate: !!manual,
    })
    onClose()
  }
  const version = mode === 'diff' || mode === 'manual' ? 'current' : mode
  return <>
    <div className="cc-review-tools">
      <div role="group" aria-label="对比方式">
        {modes.map(key => key === 'manual' && !manual ? null :
          <button key={key} type="button" className={'btn is-compact' + (mode === key ? ' is-active' : '')}
            disabled={busy} aria-pressed={mode === key} onClick={() => setMode(key)}>{versionLabel(images, review, key)}</button>)}
      </div>
      <button type="button" className="btn is-compact" onClick={() => setCamera(original)} title="复原视口">
        {Number((camera.zoom * 100).toFixed(1))}%</button>
    </div>
    <p role="status">{review.reason}{review.alignment_risk && ' 图层位置与后续绘制可能不再对齐，请检查轮廓、光影等细节。'}</p>
    <div className="cc-review-stage" ref={stage}>
      <ReviewCanvas {...{ account, gpu, pool, camera }} scene={scenes[version]} />
      {mode === 'diff' && <ReviewCanvas {...{ account, gpu, pool, camera }} scene={scenes.proposal} />}
      {mode !== 'manual' && <div className="cc-run-pan" onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId)
        pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY, camera }
      }} onPointerMove={e => {
        const p = pan.current
        if (p?.id === e.pointerId) setCamera({ ...p.camera, panX: p.camera.panX + e.clientX - p.x, panY: p.camera.panY + e.clientY - p.y })
      }} onLostPointerCapture={() => { pan.current = null }} />}
      {manual && review.pixel && mode === 'manual' &&
        <PixelReview delegate={!!plan} selection={selection} tabID={session.tabSessionID} manifests={manifests} pixel={review.pixel} state={images.current} binding={binding} pool={pool} camera={camera}
          renderPreview={(result, onReady) => <ReviewCanvas {...{ account, gpu, pool, camera, onReady }} blocks={result.blocks}
            scene={build(result.image, result.manifests, epoch, null)} />}
          disabled={disabled} onApply={pixels => decide('manual', pixels)} />}
    </div>
    {(failure || !ready) && <p role="alert">{failure || '画面已变化，请关闭后重新核对。'}
      {retry && <button className="btn is-compact" disabled={busy} onClick={() => void send(retry)}>重试</button>}
    </p>}
    <footer>
      <span>{busy ? '正在核对…' : mode === 'diff' ? '当前与候选的差异，黑色表示画面相同' :
        mode === 'manual' ? (plan ? '授权仅对本轮、此版本和确认的范围有效' : '涂抹仅影响本次合并') : '拖动平移 · 滚轮缩放'}</span>
      <button type="button" className="btn is-compact" disabled={busy} onClick={onClose}>取消</button>
      {onAsk && !plan && <button type="button" className="btn is-compact" disabled={disabled}
        title="只附上冲突引用，发送前可修改问题" onClick={ask}>询问助手</button>}
      {!plan && can('save_copy') && <button className="btn is-compact" title="将候选另存为隐藏图层"
        disabled={disabled} onClick={() => void decide('save_copy')}>另存为图层</button>}
      {!plan && can('keep_current') && <button className="btn is-compact" disabled={disabled}
        onClick={() => void decide('keep_current')}>保留当前</button>}
      {!plan && can('apply_proposal') && mode !== 'manual' && <button className="btn btn-primary is-compact"
        disabled={disabled || mode === 'base' || mode === 'current'} title="请先查看候选或差异"
        onClick={() => void decide('apply_proposal')}>应用候选</button>}
    </footer>
  </>
}

export function ConflictReview(props: Props) {
  const { doc, account, session, start, onClose } = props
  // Effects may restart, but opening the same dialog records just one conflict.
  const [request] = useState(() => 'resolution_id' in start ? start : ({
    operation_id: crypto.randomUUID(), client_created_at: new Date().toISOString(), payload: start,
  }))
  const [loaded, setLoaded] = useState<Loaded>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const modal = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    void loadReview(account, doc, session, request, signal).then(result => {
      if (!signal.aborted) setLoaded(result)
    }).catch(e => {
      if (!signal.aborted) setError(e instanceof Error ? e.message : '无法读取对比')
    })
    return () => controller.abort()
  }, [doc, account, request, session])
  const name = loaded?.images.current.layers.find(l => l.id === loaded.review.layer_id)?.name
  return <dialog ref={modal} className="cc-review" aria-label="处理冲突" aria-modal="true"
    onCancel={e => { e.preventDefault(); if (!busy) onClose() }}>
    <header className="cc-image-drawer-head">
      <strong>{'resolution_id' in start ? '授权局部合并' : '处理冲突'}{name && ' · ' + name}</strong>
      <span>第 {start.at_revision} 版</span>
      <button type="button" aria-label="关闭对比" disabled={busy} className="btn is-icon" onClick={onClose}><X size={15} /></button>
    </header>
    {loaded ? <ReviewBody {...props} loaded={loaded} busy={busy} setBusy={setBusy} /> :
      <p role={error ? 'alert' : 'status'}>{error || '正在读取对比…'}</p>}
  </dialog>
}
