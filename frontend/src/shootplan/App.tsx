import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { LayoutGrid, Sparkles } from 'lucide-react'
import { fetchCanvas } from '../shootexpo/data.ts'
import type { Canvas } from '../creative-canvas/editor/api.ts'
import { newShot, planType, post, type Doc, type OrderKey, type Plan, type Shot } from '../shootdemo/data.ts'
import { boardFor } from '../shootdemo/board.ts'
import { usePlan } from '../shootdemo/usePlan.ts'
import type { PreviewPatch } from '../shootdemo/editions.ts'
import { useSources, type Sources } from './sources.ts'
import { ordersOf, orderedShots, withOrder } from './plan.ts'
import { PlanDesk } from './PlanDesk.tsx'
import { PrevisRoom } from './PrevisRoom.tsx'
import { FieldSheet } from './FieldSheet.tsx'
import { Button, Segmented, cx } from './ui/components.tsx'

export type Mode = 'desk' | 'previs' | 'field'
const modes: { value: Mode; label: string }[] = [
  { value: 'desk', label: '策划台' },
  { value: 'previs', label: '预演室' },
  { value: 'field', label: '现场单' },
]
const orderKeys: OrderKey[] = ['story', 'delivery', 'field']
const isOrder = (v: string | null): v is OrderKey => !!v && (orderKeys as string[]).includes(v)

export type WorkspaceProps = {
  canvas: Canvas
  doc: Doc
  plan: Plan
  board: ReturnType<typeof boardFor>
  sources: Sources
  missing: string[]
  error: string
  sync: string
  edit: (next: Plan) => void
  update: (patch: Partial<Plan>) => void
  change: (shot: Shot, patch: Partial<Shot>) => void
  add: (patch?: Partial<Shot>) => Shot
  remove: (shot: Shot) => void
  savePreviews: (updates: PreviewPatch[]) => Promise<boolean>
  flush: () => Promise<boolean>
  reload: () => Promise<void>
  go: (mode: Mode, extra?: { shot?: string; view?: string; order?: OrderKey }) => void
  openCanvas: () => void
}

async function ensurePlanNode(c: Canvas): Promise<{ canvas: Canvas; planId: string }> {
  const node = c.nodes.find((n) => String(n.metadata.type_key) === planType && n.data.document_id)
  if (node?.data.document_id) return { canvas: c, planId: node.data.document_id }
  const x = Math.max(0, ...c.nodes.map((n) => n.metadata.x + n.metadata.width))
  await post('/canvases/' + c.id + '/commands', {
    type: 'batch',
    expected_topology_revision: c.topology_revision,
    read_set: [],
    actions: [
      {
        type: 'add_node',
        type_key: planType,
        title: '拍摄计划',
        node_id: 'cwnode_' + crypto.randomUUID(),
        x: x + 100,
        y: 180,
      },
    ],
  })
  const fresh = await fetchCanvas(c.id)
  const created = fresh.nodes.find((n) => String(n.metadata.type_key) === planType && n.data.document_id)
  if (!created?.data.document_id) throw Error('无法建立拍摄计划，请回到画布重试')
  return { canvas: fresh, planId: created.data.document_id }
}

export default function PlanApp() {
  const { canvasID = '' } = useParams()
  const [state, setState] = useState<{ canvas?: Canvas; planId?: string; error?: string }>({})
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    setState({})
    fetchCanvas(canvasID)
      .then(ensurePlanNode)
      .then(({ canvas, planId }) => {
        if (alive) setState({ canvas, planId })
      })
      .catch((e) => {
        if (alive) setState({ error: (e as Error).message || '读取画布失败' })
      })
    return () => {
      alive = false
    }
  }, [canvasID, tick])
  if (state.error)
    return (
      <div className="sp-workspace sp-app sp-loading">
        <strong>打不开这份策划</strong>
        <span role="alert">{state.error}</span>
        <Button onClick={() => setTick((t) => t + 1)}>重试</Button>
      </div>
    )
  if (!state.canvas || !state.planId)
    return (
      <div className="sp-workspace sp-app sp-loading">
        <span role="status">正在打开拍摄策划…</span>
      </div>
    )
  return <PlanWorkspace key={state.canvas.id + '/' + state.planId} canvas={state.canvas} planId={state.planId} />
}

function PlanWorkspace({ canvas, planId }: { canvas: Canvas; planId: string }) {
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const { view, edit, savePreviews, error, sync, flush, reload, changed } = usePlan(planId)
  const sceneDocs = useMemo(
    () =>
      canvas.nodes
        .filter((n) => n.metadata.type_key === 'core.scene' && n.data.document_id)
        .map((n) => n.data.document_id!),
    [canvas],
  )
  const { sources, missing } = useSources(view?.plan, sceneDocs, changed)
  const rawMode = search.get('mode')
  const mode: Mode = rawMode === 'previs' || rawMode === 'field' ? rawMode : 'desk'
  const shotId = search.get('shot') ?? ''
  const performer = search.get('view') === 'performer'
  const orderParam = search.get('order')
  const order: OrderKey = isOrder(orderParam) ? orderParam : 'story'

  const go: WorkspaceProps['go'] = (next, extra) => {
    const p = new URLSearchParams()
    if (next !== 'desk') p.set('mode', next)
    if (extra?.shot) p.set('shot', extra.shot)
    if (extra?.view) p.set('view', extra.view)
    if (extra?.order && extra.order !== 'story') p.set('order', extra.order)
    const q = p.toString()
    navigate('/creative/canvases/' + canvas.id + (q ? '?' + q : ''))
  }
  const openCanvas = () => navigate('/creative/canvases/' + canvas.id + '/canvas')

  if (!view)
    return (
      <div className="sp-workspace sp-app sp-loading">
        <span role="status">{error || '读取策划…'}</span>
      </div>
    )
  const plan = view.plan
  const board = boardFor(view)
  const update: WorkspaceProps['update'] = (patch) => edit({ ...plan, ...patch })
  const change: WorkspaceProps['change'] = (s, patch) =>
    update({ shots: plan.shots.map((item) => (item.id === s.id ? { ...s, ...patch } : item)) })
  const add: WorkspaceProps['add'] = (patch = {}) => {
    const s = {
      ...newShot('新镜头 ' + (plan.shots.length + 1)),
      priority: 'plus',
      duration: 10,
      ...patch,
    } as Shot
    const orders = ordersOf(plan)
    const next = {
      story: [...orders.story, s.id],
      delivery: [...orders.delivery, s.id],
      field: [...orders.field, s.id],
    }
    edit({ ...plan, shots: [...plan.shots, s], order: next.field, orders: next })
    return s
  }
  const remove: WorkspaceProps['remove'] = (s) => {
    const orders = ordersOf(plan)
    const drop = (list: string[]) => list.filter((id) => id !== s.id)
    const next = { story: drop(orders.story), delivery: drop(orders.delivery), field: drop(orders.field) }
    edit({
      ...plan,
      shots: plan.shots.filter((item) => item.id !== s.id),
      order: next.field,
      orders: next,
    })
  }
  const props: WorkspaceProps = {
    canvas,
    doc: view,
    plan,
    board,
    sources,
    missing,
    error,
    sync,
    edit,
    update,
    change,
    add,
    remove,
    savePreviews,
    flush,
    reload,
    go,
    openCanvas,
  }

  if (mode === 'field')
    return (
      <div className="sp-paper sp-app">
        <FieldSheet {...props} shotId={shotId} performer={performer} />
      </div>
    )

  return (
    <div className="sp-workspace sp-app">
      <header className="sp-top">
        <Button variant="ghost" size="sm" icon={<LayoutGrid size={15} />} onClick={openCanvas} title="打开自由画布与创作助手">
          画布与助手
        </Button>
        <strong className="sp-top__title" title={canvas.project_name}>
          {canvas.project_name || view.title}
        </strong>
        <nav className="sp-top__modes">
          <Segmented
            label="工作模式"
            value={mode}
            options={modes}
            onChange={(next) => go(next, { order, shot: next === 'previs' ? shotId : undefined })}
          />
        </nav>
        <span className="sp-top__spacer" />
        <span className={cx('sp-saved', error && 'is-error')} role="status">
          {error || sync || '已保存'}
        </span>
        <Button
          variant="ghost"
          size="sm"
          icon={<Sparkles size={15} />}
          onClick={openCanvas}
          title="请创作助手补口令、出方案，或让助手全程完成"
        >
          助手
        </Button>
      </header>
      {missing.length > 0 && (
        <div className="sp-alert" role="alert">
          部分预演来源暂不可读，画面可能显示为占位。
          <Button size="sm" variant="ghost" onClick={() => void reload()}>
            重新读取
          </Button>
        </div>
      )}
      {mode === 'previs' ? (
        <PrevisRoom {...props} shotId={shotId} />
      ) : (
        <PlanDesk
          {...props}
          order={order}
          setOrder={(next) => go('desk', { order: next })}
          fieldOrder={orderedShots(plan, 'field')}
          setFieldOrder={(ids) => update(withOrder(plan, 'field', ids))}
        />
      )}
    </div>
  )
}
