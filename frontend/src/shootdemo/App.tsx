import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import { useEffect, useState, type ReactNode, createContext, useContext } from 'react'
import { Boxes, Clapperboard, Sparkles, Plus, ChevronDown } from 'lucide-react'
import { DocumentExtension, type DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import type { CanvasNode, ProjectPage } from '../creative-canvas/editor/api.ts'
import { read } from '../creative-canvas/editor/api.ts'
import { readScene, type SceneDocument } from '../creative-scene/api.ts'
import { readPlan, openProject, planType, type Doc } from './data.ts'
import { Preview } from './Preview.tsx'
import { Picture } from './Elements.tsx'
import { boardFor } from './board.ts'
import Editor from './Editor.tsx'
import './style.css'

const Brief = createContext<(message: string) => void>(() => {})
function Card({ node }: { node: CanvasNode }) {
  const [doc, set] = useState<Doc>()
  const [scene, show] = useState<SceneDocument>()
  const [error, fail] = useState('')
  const id = node.data.document_id,
    plan = node.metadata.type_key === planType
  useEffect(() => {
    let dead = false
    async function load() {
      if (!id) return
      if (plan) {
        const d = await readPlan(id)
        if (!dead) set((old) => (old?.revision === d.revision ? old : d))
      } else {
        const d = await readScene(id)
        if (!dead) show((old) => (old?.revision === d.revision ? old : d))
      }
    }
    let timer = 0
    const run = () =>
      void load()
        .then(() => {
          if (!dead) fail('')
        })
        .catch((e) => {
          if (!dead) fail(e.message)
        })
    run()
    const off = onCanvasInvalidate(() => {
      clearTimeout(timer)
      timer = window.setTimeout(run, 500)
    })
    return () => {
      dead = true
      clearTimeout(timer)
      off()
    }
  }, [id, plan, node.data_revision, node.status.status_revision])
  const markers = scene?.scene.timeline.markers ?? []
  const shots = doc?.plan.shots ?? []
  if (error) return <p>{error}</p>
  const refs = doc ? boardFor(doc).refs.slice(0, 3) : []
  return (
    <div className={plan ? 'v8-card' : 'v8-scene'}>
      <div className="sp-cover">
        {plan ? (
          refs.length ? (
            <div className="sp-cover-art" data-n={refs.length}>
              {refs.map((r) => (
                <Picture key={r.id} item={r} />
              ))}
            </div>
          ) : (
            <div className="sp-plan-empty">
              <Clapperboard size={24} />
              <span>{doc?.plan.story || shots[0]?.name || '双击开始策划'}</span>
            </div>
          )
        ) : markers[0] ? (
          <Preview doc={scene} id={markers[0].id} />
        ) : (
          <div className="sp-plan-empty">
            <Boxes size={28} />
            <span>双击搭建场景</span>
          </div>
        )}
        <div className="sp-cover-bar">
          {plan ? <Clapperboard size={16} /> : <Boxes size={16} />}
          <strong>{plan ? '拍摄策划' : '3D 场景'}</strong>
          <small>
            {plan ? (
              <>
                <span>{shots.length} 镜</span>
                <em>{shots.filter((s) => s.adopted).length} 已采用</em>
              </>
            ) : (
              <>
                <span>{markers.length} 分镜</span>
                <em>{scene?.scene.objects.length ?? 0} 物件</em>
              </>
            )}
          </small>
        </div>
      </div>
    </div>
  )
}
function Projects({ close }: { close: () => void }) {
  const [projects, set] = useState<ProjectPage['items']>([])
  const [name, type] = useState('')
  const [example, seed] = useState(false)
  const [busy, pending] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    void read<ProjectPage>('/projects')
      .then((p) => set(p.items))
      .catch((e) => fail(e.message))
  }, [])
  function enter(id: string) {
    location.hash = '/creative/canvases/' + id
    close()
  }
  return (
    <div className="v8-pop">
      <h3>本机演示项目</h3>
      {projects.map((p) => (
        <button key={p.id} onClick={() => enter(p.default_canvas_id)}>
          {p.name}
        </button>
      ))}
      <label>
        <input type="checkbox" checked={example} onChange={(e) => seed(e.target.checked)} />
        从「潮汐守望者」样片起步
      </label>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (!name.trim() || busy) return
          if (projects.some((p) => p.name === name.trim())) {
            fail('已存在同名项目，请换个名称')
            return
          }
          pending(true)
          try {
            enter(await openProject(name.trim(), example))
          } catch (e) {
            fail((e as Error).message)
            pending(false)
          }
        }}
      >
        <input
          value={name}
          onChange={(e) => type(e.target.value)}
          placeholder="新项目名称"
          maxLength={52}
        />
        <button disabled={!name.trim() || busy}>
          <Plus size={16} />
          新建
        </button>
      </form>
      <small>演示项目保存在本机。请仅使用虚构素材。</small>
      {error && <p>{error}</p>}
    </div>
  )
}
function Panel(props: DocumentHost) {
  const { active, canvas, open, setAgent, agentOpen } = props
  const send = useContext(Brief)
  const [menu, toggle] = useState(false)
  const plan = canvas.nodes.find((n) => n.metadata.type_key === planType)
  const scene = canvas.nodes.find((n) => n.metadata.type_key === 'core.scene')
  function delegate(message: string) {
    setAgent(true)
    send(message)
  }
  if (active) return <Editor {...props} key={active.id} id={active.id} delegate={delegate} />
  return (
    <nav className={'v8-dock' + (agentOpen ? ' split' : '')}>
      {menu && <Projects close={() => toggle(false)} />}
      <button onClick={() => toggle(!menu)}>
        V8 · 项目 <ChevronDown size={14} />
      </button>
      {plan && (
        <button className="primary" onClick={() => open(plan)}>
          <Clapperboard size={16} />
          打开策划
        </button>
      )}
      {scene && (
        <button onClick={() => open(scene)}>
          <Boxes size={16} />
          进入场景
        </button>
      )}
      <button
        onClick={() =>
          delegate(
            '请先读这张画布的策划和 3D 场景，结合当前故事、镜头和机位，给我一个最值得改进的构图建议。暂不写入，不生图。',
          )
        }
      >
        <Sparkles size={16} />
        请助手读稿
      </button>
    </nav>
  )
}
export function Studio({ children }: { children: ReactNode }) {
  const [request, set] = useState<{ text: string; skill: string }>()
  return (
    <DocumentExtension.Provider
      value={{
        typeKey: planType,
        preferredModel: 'deepseek-flash-thinking',
        Card,
        Panel,
        request,
        consume: () => set(undefined),
      }}
    >
      <Brief.Provider value={(text) => set({ text, skill: 'shoot-previs' })}>{children}</Brief.Provider>
    </DocumentExtension.Provider>
  )
}
