import { Gallery } from '../shootvisual/Gallery.tsx'
import { photographer, visualDemo, outfitStudio } from '../shootbinding/version.ts'
import { useContext, useState, useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeft, Clapperboard, Plus, Sparkles, X } from 'lucide-react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { Ask } from '../shootdirector/studioTools.ts'
import { planType } from '../shootdemo/data.ts'
import { makePlan, fetchCanvas, titleOf, projectList } from '../shootexpo/data.ts'
import { Button, IconButton } from '../shootplan/ui/components.tsx'
import { Workspace } from './Workspace.tsx'

export function Launcher(host: DocumentHost) {
  const { canvas, open } = host
  const { search } = useLocation()
  const navigate = useNavigate()
  const plans = canvas.nodes.filter((n) => String(n.metadata.type_key) === planType && n.data.document_id)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [hide, setHide] = useState(false)
  const ask = useContext(Ask)
  const [example, remember] = useState('')
  useEffect(() => {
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
  async function begin() {
    if (busy) return
    setBusy(true)
    try {
      const { node } = await makePlan(await fetchCanvas(canvas.id))
      host.refresh()
      open(node)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const blank = !canvas.nodes.length && !hide && !host.agentOpen
  if (photographer && !blank) return null
  return (
    <section
      className={
        'sp-workspace bk-launch' +
        (photographer ? ' pc-intro' : '') +
        (blank ? ' bk-intro' : '') +
        (host.agentOpen ? ' split' : '')
      }
      aria-label="拍摄工作区"
    >
      {blank && (
        <>
          <IconButton label="自由探索" onClick={() => setHide(true)}>
            <X size={17} />
          </IconButton>
          <Clapperboard size={28} strokeWidth={1.45} />
          <h1>想拍怎样的一组照片？</h1>
          <p>
            {photographer
              ? '说说想拍的瞬间，或导入已有的分镜图。'
              : '从一张参考图、一句想法开始，或交给助手一起推敲。'}
          </p>
        </>
      )}
      <div className="bk-row">
        {blank && (
          <Button
            variant="primary"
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
          <Button disabled={busy} icon={<Plus size={15} />} onClick={() => void begin()}>
            {busy ? '创建中…' : photographer ? '手动建分镜表' : '新建策划'}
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
