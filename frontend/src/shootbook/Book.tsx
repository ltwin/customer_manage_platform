import { Gallery } from '../shootvisual/Gallery.tsx'
import { photographer, sharedStudio, visualDemo, outfitStudio } from '../shootbinding/version.ts'
import { useContext, useState, useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeft, Camera, Clapperboard, Plus, Sparkles, X } from 'lucide-react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { Ask } from '../shootdirector/studioTools.ts'
import { planType } from '../shootdemo/data.ts'
import { makePlan, prepareAdd, fetchCanvas, titleOf, projectList } from '../shootexpo/data.ts'
import { Button, IconButton } from '../shootplan/ui/components.tsx'
import { Workspace } from './Workspace.tsx'

export function Launcher(host: DocumentHost) {
  const { canvas, open } = host
  const { search } = useLocation()
  const navigate = useNavigate()
  const plans = canvas.nodes.filter((n) => String(n.metadata.type_key) === planType && n.data.document_id)
  const [busy, setBusy] = useState<'plan' | 'studio'>()
  const pending = useRef<{ id: string; create: ReturnType<typeof prepareAdd> } | null>(null)
  const [error, fail] = useState('')
  const [hide, setHide] = useState(false)
  const ask = useContext(Ask)
  const [example, remember] = useState('')
  useEffect(() => {
    if (photographer) return
    let live = true
    void projectList()
      .then((rows) => {
        const id = rows.find((p) => p.name === '近卫阿米娅 · 漫展场照')?.default_canvas_id
        if (live && id) remember(id)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  const requested = new URLSearchParams(search).get('plan') ?? new URLSearchParams(search).get('field')
  const missing = requested && requested !== 'first' && !plans.some((p) => p.data.document_id === requested)
  async function begin(kind: 'plan' | 'studio' = 'plan') {
    if (busy) return
    fail('')
    setBusy(kind)
    try {
      if (kind === 'studio') {
        // Reuse the canvas operation ID on retry. Only the scene editor
        // decides whether to add a set, and only after the user chooses.
        if (pending.current?.id !== canvas.id) {
          pending.current = {
            id: canvas.id,
            create: prepareAdd(canvas, [{ type: 'core.scene', title: '摄影现场' }]),
          }
        }
        const [node] = await pending.current.create()
        host.refresh([node.id])
        open(node, 'photo')
        return
      }
      const { node } = await makePlan(await fetchCanvas(canvas.id))
      host.refresh()
      open(node)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(undefined)
    }
  }
  const blank = !canvas.nodes.length && !hide && !host.agentOpen
  if (photographer && !blank) return null
  return (
    <section
      className={
        'sp-workspace bk-launch' +
        (photographer ? ' pc-intro' : '') +
        (sharedStudio ? ' bk-studio-intro' : '') +
        (blank ? ' bk-intro' : '') +
        (host.agentOpen ? ' split' : '')
      }
      aria-label="拍摄工作区"
    >
      {blank && (
        <>
          <IconButton label="自由探索" disabled={!!busy} onClick={() => setHide(true)}>
            <X size={17} />
          </IconButton>
          {sharedStudio ? (
            <>
              <h1>从第一镜开始</h1>
              <p>
                在 3D 场景中摆姿、取景和布光。
                <br />
                随时请助手一起调整。
              </p>
              <Button
                variant="primary"
                disabled={!!busy}
                icon={<Camera size={16} />}
                onClick={() => void begin('studio')}
              >
                {busy === 'studio' ? '正在创建…' : '新建摄影现场'}
              </Button>
            </>
          ) : (
            <>
              <Clapperboard size={28} strokeWidth={1.45} />
              <h1>想拍怎样的一组照片？</h1>
              <p>
                {photographer
                  ? '说说想拍的瞬间，或导入已有的分镜图。'
                  : '从一张参考图、一句想法开始，或交给助手一起推敲。'}
              </p>
            </>
          )}
        </>
      )}
      <div className="bk-row">
        {blank && (
          <Button
            variant={sharedStudio ? 'ghost' : 'primary'}
            disabled={!!busy}
            icon={<Sparkles size={15} />}
            onClick={() => {
              host.setAgent(true)
              if (outfitStudio) {
                ask('', undefined, 'cosplay-shoot-planning')
                return
              }
              ask(
                visualDemo
                  ? '我想和你一起策划拍摄。先核实造型，再用草图讨论构图，等我选定再预演。我的拍摄条件是'
                  : '我想拍一组照片。请负责从创意讨论、分镜预演到现场安排。由我决定造型、方向、选片和费用。我的拍摄条件是',
                undefined,
                'cosplay-shoot-planning',
              )
            }}
          >
            {photographer ? '和助手一起创作' : '交给助手策划'}
          </Button>
        )}
        {!photographer && visualDemo && <Gallery host={host} />}
        {plans.length === 1 && (
          <Button icon={<Clapperboard size={15} />} onClick={() => open(plans[0])}>
            打开策划
          </Button>
        )}
        {plans.length > 1 && (
          <select
            aria-label="选择策划"
            value=""
            onChange={(e) => {
              const n = plans.find((p) => p.id === e.target.value)
              if (n) open(n)
            }}
          >
            <option value="">选择策划 · {plans.length}</option>
            {plans.map((n) => (
              <option key={n.id} value={n.id}>
                {titleOf(n)}
              </option>
            ))}
          </select>
        )}
        {(!photographer || blank) && (
          <Button
            disabled={!!busy}
            variant={sharedStudio ? 'ghost' : 'default'}
            icon={<Plus size={15} />}
            onClick={() => void begin()}
          >
            {busy === 'plan' ? '创建中…' : photographer ? '手动建分镜表' : '新建策划'}
          </Button>
        )}
      </div>
      {!photographer && blank && example && (
        <Button
          variant="ghost"
          onClick={() =>
            navigate('/creative/canvases/' + example + (visualDemo ? '?sketch=all' : '?plan=first'))
          }
        >
          {visualDemo ? '体验近卫阿米娅的草图与三镜' : '查看近卫阿米娅三镜实录'}
        </Button>
      )}
      {missing && (
        <Button icon={<ArrowLeft size={14} />} onClick={() => navigate({ search: '' }, { replace: true })}>
          未找到指定策划，回到画布
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
export function PlanEditor(host: DocumentHost) {
  if (!host.active) return null
  return <Workspace {...host} id={host.active.id} />
}
