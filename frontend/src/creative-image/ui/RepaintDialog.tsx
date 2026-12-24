import { BrushPicker } from '../../creative-canvas/editor/BrushPicker.tsx'
import { paintProgressText } from '../host/paintProgress.ts'
import { UsedBrushes } from '../state/borrow.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { readPaintSource, type ImageDocument, type PaintSource } from '../api.ts'
import type { ImageCompositor } from '../engine/compositor.ts'
import type { ImageOperation } from '../state/apply.ts'
import { copyAnchor, repaintBlock, snapParameter } from '../state/repaint.ts'
import type { ImageSession } from '../state/session.ts'
import { runTileTasks } from '../workers/tileTasks.ts'
import type { TileWorkerPool } from '../workers/pool.ts'
import { ValueControl } from './ValueControl.tsx'

export type RepaintTarget = { doc: ImageDocument; id: string; face: PaintSource['face'] }
type Props = RepaintTarget & {
  takeBrush: import('./useBrush.ts').BrushController['takeBrush']
  session: ImageSession
  gpu: ImageCompositor
  pool: TileWorkerPool
  device: GPUDevice
  ready: boolean
  close: () => void
}

type Sources = { active: PaintSource; group: PaintSource[] }
type Mode = 'group' | 'single' | 'copy'

async function load({ doc, id, face }: RepaintTarget, signal: AbortSignal): Promise<Sources> {
  const read = (layer: string, part: PaintSource['face']) => readPaintSource(doc.id, doc.revision, layer, part, signal)
  const active = await read(id, face)
  const { drawingInput } = await import('../host/codePainting.ts')
  try { drawingInput({ ...active }, active.canvas) }
  catch { throw new Error('当前版本无法重画此作品，已保留原始像素') }
  const targets: { key: string; layer_id: string; face: PaintSource['face'] }[] = []
  for (const { key, layer_id, mask } of active.outputs) {
    targets.push({ key, layer_id, face: 'image' })
    if (mask) targets.push({ key, layer_id, face: 'mask' })
  }
  // An incomplete group still permits an explicit, clean single-face edit.
  if (targets.some(t => {
    const layer = doc.image.layers.find(l => l.id === t.layer_id)
    return !(t.face === 'mask' ? layer?.mask : layer)?.paint_source
  })) return { active, group: [] }
  const group: PaintSource[] = []
  await runTileTasks(targets, 4, async (t, index) => {
    signal.throwIfAborted()
    group[index] = t.layer_id === id && t.face === face ? active : await read(t.layer_id, t.face)
  })
  const complete = group.includes(active) && group.every((s, i) =>
    s.output_group_id === active.output_group_id && s.output_key === targets[i]!.key)
  return { active, group: complete ? group : [] }
}

const errorText = (e: unknown) => e instanceof Error ? e.message : '绘画未完成，请重试'

export function RepaintDialog(props: Props) {
  const { doc, id, face, ready, close } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const [sources, setSources] = useState<Sources>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    const signal = controller.signal
    void load({ doc, id, face }, signal).then(result => {
      if (!signal.aborted) setSources(result)
    }).catch(err => { if (!signal.aborted) setError(errorText(err)) })
    return () => controller.abort()
  }, [doc, id, face, ready, attempt])
  return (
    <dialog ref={dialog} className="cc-image-modal cc-image-conflict cc-repaint" role="dialog" aria-modal="true"
      aria-label="绘画参数" onCancel={close} onKeyDown={e => e.stopPropagation()}>
      <header className="cc-image-modal-head">
        <h3>绘画参数 · {doc.image.layers.find(l => l.id === id)?.name}{face === 'mask' ? '（蒙版）' : ''}</h3>
        <button type="button" className="btn is-icon" aria-label="关闭" onClick={close}><X size={15}/></button>
      </header>
      {!ready || !sources ? (
        <div className="cc-image-modal-body" role="status">
          {!ready ? '文档状态已变化，请关闭后重新打开绘画参数' : error || '正在读取绘画参数…'}
          {ready && error && <button type="button" className="btn" onClick={() => { setError(''); retry(n => n + 1) }}>重新读取</button>}
        </div>
      ) : <Parameters {...props} {...sources}/>}
    </dialog>
  )
}

function Parameters({ takeBrush, session, doc, gpu, device, pool, close, active, group }: Props & Sources) {
  const state = doc.image
  const singleBlock = repaintBlock(state, active)
  const groupBlock = !group.length ? '原效果组缺少图层或蒙版' :
    group.map(s => repaintBlock(state, s)).find(Boolean)
  const groupParents = new Set(group.map(s => state.layers.find(l => l.id === s.layer_id)?.parent_id))
  const canCopy = groupParents.size === 1 || active.face === 'image'
  const [mode, setMode] = useState<Mode>(!groupBlock ? 'group' : !singleBlock ? 'single' : 'copy')
  const [params, setParams] = useState(active.params)
  const [attempt, retry] = useState(0)
  const [error, setError] = useState('')
  const [used, setUsed] = useState<ReturnType<UsedBrushes['receipt']>>()
  const [preview, setPreview] = useState<ImageOperation[]>()
  const [progress, setProgress] = useState('')
  const [saving, setSaving] = useState(false)
  const candidate = useRef<ImageOperation[] | undefined>(undefined)
  const canvas = useRef<HTMLCanvasElement>(null)
  const keys = Object.keys(active.params_schema)
  const blocked = mode === 'group' ? groupBlock : mode === 'single' ? singleBlock : !canCopy
  const copySingle = mode === 'copy' && groupParents.size !== 1
  const unchanged = mode !== 'copy' && (mode === 'single' ? [active] : group).every(s =>
    keys.every(key => s.params[key] === params[key]))
  const sameDocument = () => !session.isDisposed && !session.hasUnsaved && session.snapshot().base?.revision === doc.revision

  useLayoutEffect(() => {
    setPreview(undefined)
    setProgress('')
    setError('')
    if (blocked) return
    const controller = new AbortController()
    const signal = controller.signal
    const render = async () => {
      const { repaint, renderRepaintPreview } = await import('../host/repaint.ts')
      signal.throwIfAborted()
      const sources = mode === 'single' || copySingle ? [active] : group
      const brushes = new UsedBrushes()
      const ops = await repaint({ used: brushes, session, state, sources, params, mode, signal, gpu, pool, device,
        onProgress: p => { if (!signal.aborted) setProgress(paintProgressText(p)) } })
      try {
        const frame = await renderRepaintPreview(session, gpu, state, ops, signal)
        signal.throwIfAborted()
        const node = canvas.current!
        node.width = frame.width
        node.height = frame.height
        const ctx = node.getContext('2d')
        if (!ctx) throw new Error('暂时无法显示预览')
        ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.rgba), frame.width, frame.height), 0, 0)
        candidate.current = ops
        setUsed(brushes.receipt())
        setPreview(ops)
      } catch (err) {
        session.discardStaged(ops)
        throw err
      }
    }
    const timer = window.setTimeout(() => {
      void render().catch(err => { if (!signal.aborted) setError(errorText(err)) })
    }, 220)
    return () => {
      clearTimeout(timer)
      controller.abort()
      if (candidate.current) session.discardStaged(candidate.current)
      candidate.current = undefined
    }
  }, [active, group, state, params, mode, blocked, copySingle, session, gpu, pool, device, attempt])

  async function commit() {
    if (!preview || preview !== candidate.current || saving || blocked || unchanged) return
    if (!sameDocument()) return setError('文档状态已变化，请重新打开绘画参数')
    candidate.current = undefined
    setSaving(true)
    try {
      await session.commitOps({ label: mode === 'copy' ? (copySingle || group.length === 1 ? '另建图层' : '另建效果组') : '按参数重画', ops: preview, localEdit: true })
      close()
    } catch (err) {
      session.discardStaged(preview)
      setPreview(undefined)
      setError(errorText(err))
      setSaving(false)
    }
  }

  return <>
    <div className="cc-image-modal-body">
      <div className="cc-repaint-preview">
        <canvas ref={canvas} aria-label="本机预览" hidden={!preview}/>
        {!preview && <div role="status">{error || (blocked ? '无法重画此范围' : progress || '正在生成本机预览…')}
          {error && <button type="button" className="btn" onClick={() => retry(n => n + 1)}>重试</button>}
        </div>}
      </div>
      <section aria-label="重画选项">
        {preview && !saving && used && <BrushPicker preview hints={used.brush_hints ?? []}
          partial={used.brush_partial} take={hint => {
            if (!takeBrush(hint)) return false
            close()
            return true
          }} />}
        <strong>重画范围</strong>
        <div className="cc-repaint-options">
          {group.length > 1 && <button type="button" className="btn" disabled={!!groupBlock}
            aria-pressed={mode === 'group'} onClick={() => setMode('group')}>整组</button>}
          {(group.length !== 1 || singleBlock) && <button type="button" className="btn" disabled={!!singleBlock}
            aria-pressed={mode === 'single'} onClick={() => setMode('single')}>{active.face === 'mask' ? '仅此蒙版' : '仅此图层'}</button>}
          {group.length === 1 && !singleBlock && <button type="button" className="btn"
            aria-pressed={mode === 'group'} onClick={() => setMode('group')}>原图层</button>}
          <button type="button" className="btn" disabled={!canCopy}
            aria-pressed={mode === 'copy'} onClick={() => setMode('copy')}>{group.length > 1 && groupParents.size === 1 ? '另建效果组' : '另建图层'}</button>
        </div>
        {groupBlock && <span className="cc-image-hint">{groupBlock}，已保护原有修改。</span>}
        {mode === 'copy' && canCopy && <span className="cc-image-hint">原图层会保留。{preview && copyAnchor(state, preview)?.crossedLock
          ? '为保持锁定图层的位置，新效果将放在其剪贴链上方。' : '新效果将叠加在上方。'}</span>}
        {keys.map(key => {
          const spec = active.params_schema[key]!
          return <ValueControl key={key} layout="inline" label={key} className="cc-repaint-param"
            value={params[key]!} {...spec} disabled={saving || spec.min === spec.max}
            onChange={value => setParams(values => ({ ...values, [key]: snapParameter(value, spec) }))}/>
        })}
        {keys.length ? <button className="btn" type="button" onClick={() => setParams(active.initial_params)}>
          恢复助手初始参数</button> : <span className="cc-image-hint">这幅绘画没有可调整的参数。</span>}
        <details>
          <summary>查看绘画代码 · 种子 {active.seed}</summary>
          <pre>{active.code}</pre>
        </details>
      </section>
    </div>
    <footer className="cc-image-modal-foot">
      <span className="cc-image-hint">{error && preview ? error : unchanged ? '当前参数与已保存的结果一致' : '仅在本机预览，确认后可撤销'}</span>
      <button type="button" className="btn" onClick={close}>取消</button>
      <button type="button" className="btn btn-primary" disabled={!preview || saving || !!blocked || unchanged || !!error}
        onClick={() => void commit()}>按参数重画</button>
    </footer>
  </>
}
