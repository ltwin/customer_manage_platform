import { photographer,generationDemo, roomDemo } from '../shootbinding/version.ts'
import { primaryShots } from '../shootroom/order.ts'
import { useState, useEffect, useRef, createContext, useContext, type ReactNode } from 'react'
import {
  WandSparkles,
  Sun,
  Swords,
  Clapperboard,
  Plus,
  Box,
  ChevronDown,
  Images,
  Sparkles,
  ArrowUpRight,
  PenLine,
  FolderOpen,
  Check,
  X,
  ZoomIn,
  Camera,
  MapPin,
  Layers3,
} from 'lucide-react'
import { DocumentExtension, type DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import type { CanvasNode, ProjectPage } from '../creative-canvas/editor/api.ts'
import { readScene, type SceneDocument } from '../creative-scene/api.ts'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import { planType, readPlan, type Doc, snapshot, atMarker, variants } from '../shootdemo/data.ts'
import { draw } from '../shootdemo/draw.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { Picture } from '../shootdemo/Elements.tsx'
import Editor from '../shootdemo/Editor.tsx'
import {
  pitch,
  lightBrief,
  ideas,
  venues,
  beats,
  nodeKind,
  titleOf,
  textOf,
  projectList,
  create,
  add,
  install,
  makePlan,
  collect,
  freeze,
  publish,
  type Pick,
  pickID,
} from './data.ts'
import { Modal } from './Modal.tsx'
import { LightStudy } from './LightStudy.tsx'
import { PropShelf } from './PropShelf.tsx'
import { VenueArt } from './VenueArt.tsx'
import '../shootdemo/style.css'
import './style.css'

const Collector = createContext<{ current: (() => void) | null }>({ current: null })
const Agent = createContext<(text: string, images?: CanvasNode[]) => void>(() => {})
type Sheet = 'ideas' | 'places' | 'collect' | 'projects' | 'assistant' | 'plans'
const sample = '漫展 · 共创试拍'
export function Card({ node, actualLight = false }: { node: CanvasNode; actualLight?: boolean }) {
  const id = node.data.document_id
  const [plan, setPlan] = useState<Doc>()
  const [sc, setScene] = useState<SceneDocument>()
  const [failure, fail] = useState('')
  const isPlan = nodeKind(node) === planType
  useEffect(() => {
    if (!id) return
    let disposed = false
    async function load(id: string) {
      if (isPlan) {
        const plan = await readPlan(id)
        if (!disposed) setPlan(plan)
      } else {
        const scene = await readScene(id)
        if (!disposed) setScene(scene)
      }
    }
    let timer = 0
    const run = () =>
      void load(id)
        .then(() => {
          if (!disposed) fail('')
        })
        .catch((e) => {
          if (!disposed) fail(e.message)
        })
    run()
    const off = onCanvasInvalidate(() => {
      clearTimeout(timer)
      timer = window.setTimeout(run, 350)
    })
    return () => {
      disposed = true
      off()
      clearTimeout(timer)
    }
  }, [id, isPlan, node.status.status_revision])
  const frames = sc?.scene.timeline.markers || []
  const main = primaryShots(frames)
  const shots = plan?.plan.shots.map((s) => {
    const cover = (generationDemo && s.lit) || s.clay
    return s.still || !cover ? s : { ...s, still: cover }
  }) || []
  const covers = shots.filter((s) => s.still).slice(0, 3)
  const hero = shots.find((s) => s.still || s.marker)
  const [fixed, pin] = useState<SceneDocument>()
  useEffect(() => {
    let live = true
    if (hero?.scene && !hero.still)
      void (hero.adopted ? snapshot(hero.scene, hero.adopted) : readScene(hero.scene))
        .then((s) => {
          if (live) pin(s)
        })
        .catch(() => {
          if (live) pin(undefined)
        })
    return () => {
      live = false
    }
  }, [hero?.adopted, hero?.scene, hero?.still])
  const scene = hero && fixed?.id === hero.scene && (!hero.adopted || fixed.revision===hero.adopted) ? fixed : sc
  const marker = hero?.marker || frames[0]?.id
  return (
    <div className={'ex-card ' + (isPlan ? 'v8-card' : 'v8-scene')}>
      <div className="sp-cover">
        {failure ? (
          <div className="sp-plan-empty">{failure}</div>
        ) : covers.length > 1 ? (
          <div className="ex-contact">
            {covers.map((s) => (
              <Still key={s.id} source={s.still} />
            ))}
          </div>
        ) : hero?.still ? (
          <div className="v8-frame sp-reference">
            <Still source={hero.still} />
          </div>
        ) : !isPlan && roomDemo && main.length>1 ? (
          <div className="sr-scene-contact">
            {main.slice(0,3).map(m=><Preview key={m.id} doc={scene} id={m.id} lit={scene?.scene.render.mode==='lit'}/>)}
          </div>
        ) : marker ? (
          <Preview doc={scene} id={marker} lit={actualLight && scene?.scene.render.mode === 'lit'} />
        ) : (
          <div className="sp-plan-empty">
            {isPlan ? <Clapperboard /> : <Box />}
            <span>{plan?.plan.story || (isPlan ? '双击编排分镜' : photographer?'双击搭建场景':'双击进入 3D')}</span>
          </div>
        )}
        <div className="sp-cover-bar">
          {isPlan ? <Clapperboard size={16} /> : <Box size={16} />}
          <strong>{isPlan ? '拍摄策划' : roomDemo ? '3D 场景' : '独立场景'}</strong>
          <small>
            {isPlan ? shots.length + ' 镜' : roomDemo ? main.length+' 镜'+(frames.length>main.length?' · '+(frames.length-main.length)+' 备选':'') : frames.length + ' 个机位'} <em>{photographer&&!isPlan&&frames.length?'双击预演':'双击打开'}</em>
          </small>
        </div>
      </div>
    </div>
  )
}
function Still({ source }: { source: string }) {
  return <Picture item={{ id: source, source, label: '采用图', note: '' }} />
}
function Panel(host: DocumentHost) {
  const { canvas: c, selection, active, agentOpen, setAgent, open, refresh } = host
  const send = useContext(Agent)
  const collector = useContext(Collector)
  useEffect(() => {
    collector.current = () => view('collect')
    return () => {
      collector.current = null
    }
  })
  const uploader = useRef<HTMLInputElement>(null)
  const [page, show] = useState<Sheet>()
  const [busy, status] = useState('')
  const [error, report] = useState('')
  const [hidden, hide] = useState(false)
  const [project, name] = useState('')
  const [projects, list] = useState<ProjectPage['items']>([])
  const [idea, write] = useState('')
  const [location, locate] = useState(venues[0])
  const [beat, pose] = useState('meet')
  const [docs, load] = useState<SceneDocument[]>([])
  const [plans, read] = useState<Doc[]>([])
  const [target, aim] = useState('')
  const [role, setRole] = useState('new')
  const [checked, check] = useState<string[]>([])
  const [lit, setLit] = useState(false)
  const [study, studyShot] = useState('')
  const [zoom, enlarge] = useState('')
  const [sceneError, missing] = useState('')
  const [pending, wait] = useState(false)
  const storage = 'expo.direction.' + c.id
  const [direction, choose] = useState(() => localStorage.getItem(storage) || '')
  const nodes = [...c.nodes].sort((a, b) => a.metadata.y - b.metadata.y || a.metadata.x - b.metadata.x)
  const texts = nodes.filter((n) => nodeKind(n) === 'core.text' && n.data.content_revision_id)
  const photos = nodes.filter((n) => nodeKind(n) === 'core.image' && n.data.content_revision_id)
  const scenes = nodes.filter((n) => nodeKind(n) === 'core.scene' && n.data.document_id)
  const results = nodes.filter((n) => nodeKind(n) === planType && n.data.document_id)
  const preferred = texts.find((n) => n.id === direction)
  const activeText = texts.find((n) => selection.includes(n.id))
  const source = preferred || activeText
  const plan = plans.find((d) => d.id === target)
  const selected = nodes.filter((n) => selection.includes(n.id))
  const ready = nodes.length > 0
  const split = agentOpen ? ' split' : ''
  const currentPlan = results.find((n) => selection.includes(n.id)) || results[0]
  const lastIDs = useRef(new Set(nodes.map((n) => n.id)))
  const focus = useRef(host.refresh)
  focus.current = host.refresh
  const layout = nodes.map((n) => n.id).join(',')
  useEffect(() => {
    localStorage.setItem('expo.recent', c.id)
    let live = true
    void projectList()
      .then((p) => {
        if (live) list(p)
      })
      .catch((e) => {
        if (live) report(e.message)
      })
    return () => {
      live = false
    }
  }, [c.id, page])
  useEffect(() => {
    const ids = layout.split(',').filter(Boolean),
      prev = lastIDs.current
    lastIDs.current = new Set(ids)
    const fresh = ids.filter((id) => !prev.has(id))
    if (!fresh.length) return
    if (!prev.size || fresh.length > 1 || ids.length <= 5) {
      const timer = setTimeout(() => focus.current(ids.length <= 5 ? ids : fresh), 180)
      return () => clearTimeout(timer)
    }
  }, [layout])
  const docKeys = JSON.stringify([scenes, results].map((group) => group.map((n) => n.data.document_id)))
  const [tick, bump] = useState(0)
  useEffect(() => {
    if (page !== 'collect' || active?.id) return
    const [sceneIDs, resultIDs] = JSON.parse(docKeys) as string[][]
    let live = true
    wait(true)
    const messages: string[] = []
    const get = async <T,>(fn: () => Promise<T>) => {
      try {
        return await fn()
      } catch (e) {
        messages.push((e as Error).message)
        return null
      }
    }
    void Promise.all([
      Promise.all(sceneIDs.map((id) => get(() => readScene(id)))),
      Promise.all(resultIDs.map((id) => get(() => readPlan(id)))),
    ]).then(([ss, pp]) => {
      if (!live) return
      load(ss.filter((s) => s !== null))
      read(pp.filter((s) => s !== null))
      missing(messages.join(' / '))
      wait(false)
    })
    return () => {
      live = false
    }
  }, [page, docKeys, active?.id, tick])
  useEffect(() => {
    if (page !== 'collect') return
    const off = onCanvasInvalidate(() => bump((x) => x + 1))
    return off
  }, [page])
  function view(next?: Sheet) {
    report('')
    enlarge('')
    studyShot('')
    show(next)
    if (next === 'collect') {
      setLit(false)
      aim(currentPlan?.data.document_id || '')
      setRole('new')
      check([
        ...new Set([...selection, ...(preferred && !activeText && !results.length ? [preferred.id] : [])]),
      ])
      load([])
      read([])
    }
    if (next === 'places' && source) pose(/警戒|密令|突围|追踪/.test(titleOf(source)) ? 'guard' : 'meet')
  }
  function decide(n: CanvasNode) {
    const id = n.id === direction ? '' : n.id
    choose(id)
    localStorage.setItem(storage, id)
    if (id) pose(/警戒|密令|突围|追踪/.test(titleOf(n)) ? 'guard' : 'meet')
  }
  const delegate = (text: string, images?: CanvasNode[]) => {
    view()
    setAgent(true)
    send(text, images)
  }
  const context = source
    ? '我本轮选用「' + titleOf(source) + '」，请先读该卡最新内容，其他方向保留为草稿。'
    : ''
  const designShots = (point?: string) =>
    delegate(
      context +
        (point ? '选定' + point + '。' : '请按创意选择场地。') +
        '根据角色、动作动机、武器和光向，在画布新建独立 3D 场景。stage_expo 只用 empty 勘景，按创意自行设计三镜，实际摆角色、必要道具和姿态，调相机，逐镜回看白模。勿改原稿、建策划或做 AI 生图。',
    )
  async function work(message: string, fn: () => Promise<void>) {
    if (busy) return
    status(message)
    report('')
    try {
      await fn()
    } catch (e) {
      report((e as Error).message || '未完成，请重试')
      refresh()
    } finally {
      status('')
    }
  }
  const enter = (id: string) => {
    view()
    locationHash(id)
  }
  function locationHash(id: string) {
    window.location.hash = '/creative/canvases/' + id
  }
  function launch(node: CanvasNode) {
    view()
    open(node)
  }
  function startPlan() {
    void work('建立策划…', async () => {
      const result = await makePlan(c)
      refresh([result.node.id])
      launch(result.node)
    })
  }
  const picks: Pick[] = [
    ...texts.map((node) => ({ node })),
    ...photos.map((node) => ({ node })),
    ...docs.flatMap((scene) => {
      const node = scenes.find((n) => n.data.document_id === scene.id)
      return node
        ? scene.scene.timeline.markers
            .filter((m) => atMarker(scene, m.id))
            .map((marker) => ({ scene, marker, node }))
        : []
    }),
  ]
  const chosen = picks.filter((p) => checked.includes(pickID(p)))
  const frames = chosen.filter((p) => p.marker || nodeKind(p.node) === 'core.image')
  const images = frames.filter((p) => !p.marker)
  const trial = picks.find((p) => pickID(p) === study)
  const zoomed = picks.find((p) => pickID(p) === zoom)
  const toggle = (id: string) =>
    check((old) => (old.includes(id) ? old.filter((k) => k !== id) : [...old, id]))
  const selectedNames = chosen
    .map((p) =>
      p.marker
        ? '场景「' +
          titleOf(p.node) +
          '」修订 ' +
          p.scene!.revision +
          ' 的「' +
          p.marker.name +
          '」(' +
          p.marker.id +
          ')'
        : '文字「' + titleOf(p.node) + '」',
    )
    .join('、')
  function adopt() {
    void work('正在收录…', async () => {
      let node = results.find((n) => n.data.document_id === target),
        dest = plan
      if (!target) {
        const fresh = await makePlan(c)
        node = fresh.node
        dest = fresh.doc
        aim(dest.id)
        refresh([node.id])
      }
      if (!node || !dest) throw Error('策划已变动，请重新打开收录')
      await collect(dest, chosen, role, status)
      sessionStorage.setItem('view-' + dest.id, frames.length ? '3' : '0')
      refresh([node.id])
      launch(node)
    })
  }
  function importImages(files: File[]) {
    if (!files.length) return
    void work('正在导入…', async () => {
      const entries = []
      for (const file of files) {
        if (!file.type.startsWith('image/')) throw Error('请上传图片')
        const title = file.name.replace(/\.[^.]*$/, '').slice(0, 42) || '分镜参考'
        status('加入资产库 · ' + title)
        entries.push({ type: 'core.image', title, source: await publish(file, title) })
      }
      const fresh = await add(c, entries)
      const ids = fresh.map((n) => n.id)
      check((old) => [...old, ...ids])
      refresh(ids)
    })
  }
  function sketch(items: typeof ideas) {
    void work('正在放到画布…', async () => {
      const made = await add(
        c,
        items.map((n) => ({ ...n, type: 'core.text' })),
      )
      refresh(made.map((n) => n.id))
      write('')
      view()
    })
  }
  function newSet() {
    void work('搭建场地与分镜…', async () => {
      const [node] = await add(c, [
        { title: location.title + ' · ' + beats.find((b) => b[0] === beat)?.[1], type: 'core.scene' },
      ])
      refresh([node.id])
      try {
        await install(node.data.document_id!, location.id, beat)
      } catch (e) {
        throw Error('已保留新场景，预设未写入。' + (e as Error).message)
      }
      refresh([node.id])
      view('collect')
      bump((x) => x + 1)
    })
  }
  function display(p: Pick) {
    return p.marker ? (
      <Preview doc={p.scene} id={p.marker.id} lit={lit} />
    ) : (
      <div className="v8-frame sp-reference">
        <Still source={p.node.data.content_revision_id!} />
      </div>
    )
  }
  if (active) return <Editor {...host} id={active.id} key={active.id} resultsOnly delegate={(text) => delegate(text)} />
  const example = projects.find((p) => p.name === sample)
  const heading = {
    places: '选择漫展场地',
    collect: trial ? '同镜试灯' : '选片与收录',
    projects: '演示项目',
    ideas: '创意草稿',
    assistant: '委托创作助手',
    plans: '拍摄策划',
  }
  const disabled = !!busy || (pending && page === 'collect')
  const conflict = role.startsWith('replace:') && frames.length !== 1
  const invalidRef = role === 'ref' && images.length !== frames.length
  const existing =
    role === 'new' &&
    frames.some((p) =>
      plan?.plan.shots.some((s) =>
        p.marker
          ? s.scene === p.scene?.id && s.marker === p.marker.id
          : s.still === p.node.data.content_revision_id,
      ),
    )
  const defaultHero = !ready && !hidden && !page && !host.agentState && !agentOpen
  const hasShots = photos.length || scenes.length
  return (
    <>
      {defaultHero && (
        <section className="ex ex-home">
          <div className="ex-poster">
            <VenueArt place="glass" />
            <div>01　/　玻璃幕墙</div>
          </div>
          <div className="ex-intro">
            <button className="ex-dismiss" aria-label="收起示例" onClick={() => hide(true)}>
              <X size={18} />
            </button>
            <small>漫展场照　 /　 COSPLAY</small>
            <h1>人海里的信使</h1>
            <p>在人群里认出一个久别的人。只有 20 分钟，一位出镜者，借场馆的自然光，怎么拍出这一瞬间？</p>
            <div className="ex-row">
              <button className="ex-primary" onClick={() => delegate(pitch)}>
                <Sparkles size={16} />
                和助手讨论
              </button>
              <button onClick={() => view('ideas')}>自己起草</button>
            </div>
            {example && (
              <button className="ex-link" onClick={() => enter(example.default_canvas_id)}>
                看已完成的共创示例 <ArrowUpRight size={15} />
              </button>
            )}
          </div>
        </section>
      )}
      <div className={'ex ex-tools' + split}>
        {error && !page && (
          <div role="alert">
            {error}
            <button onClick={() => report('')}>关闭</button>
          </div>
        )}
        {busy && !page && <span role="status">{busy}</span>}
        {activeText && !page && (
          <div className="ex-context">
            <span>{titleOf(activeText)}</span>
            <button aria-pressed={direction === activeText.id} onClick={() => decide(activeText)}>
              <Check size={15} />
              {direction === activeText.id ? '取消选用' : '选用方向'}
            </button>
            <button
              onClick={() => {
                if (direction !== activeText.id) decide(activeText)
                view('places')
                pose(/警戒|密令|突围/.test(titleOf(activeText)) ? 'guard' : 'meet')
              }}
            >
              选场地
            </button>
          </div>
        )}
        {!activeText && preferred && (
          <small className="ex-choice">
            已选 · {titleOf(preferred)}
            <button aria-label="清除方向" onClick={() => decide(preferred)}>
              <X size={12} />
            </button>
          </small>
        )}
        <nav>
          <button onClick={() => view('projects')}>
            V9 · 项目 <ChevronDown size={13} />
          </button>
          <i />
          <button onClick={() => view('ideas')}>
            <PenLine />
            创意
          </button>
          <button className={ready && !hasShots ? 'ex-primary' : ''} onClick={() => view('places')}>
            <MapPin />
            场地
          </button>
          <button
            className={hasShots && !results.length ? 'ex-primary' : ''}
            onClick={() => view('collect')}
          >
            <Images />
            {selected.some((n) => nodeKind(n) === 'core.image') ? '收录选图' : '分镜与收录'}
          </button>
          <button
            className={results.length ? 'ex-primary' : ''}
            onClick={() => (results.length === 1 ? launch(results[0]) : view('plans'))}
          >
            <Clapperboard />
            {results.length ? '打开策划' : '策划'}
          </button>
          <i />
          <button onClick={() => view('assistant')} title="按当前内容选择委托">
            <Sparkles />
            委托
          </button>
        </nav>
      </div>
      {page && (
        <Modal title={heading[page]} close={() => view()} busy={!!busy}>
          <fieldset disabled={!!busy}>
            {page === 'projects' && (
              <>
                <div className="ex-list">
                  {projects.map((p) => (
                    <button
                      key={p.id}
                      aria-pressed={c.id === p.default_canvas_id}
                      onClick={() => enter(p.default_canvas_id)}
                    >
                      <FolderOpen size={17} />
                      {p.name}
                      {c.id === p.default_canvas_id && <Check size={16} />}
                    </button>
                  ))}
                </div>
                <form
                  className="ex-row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (project.trim())
                      void work('创建画布…', async () => {
                        if (projects.some((p) => p.name === project.trim())) throw Error('已有同名项目')
                        enter(await create(project.trim()))
                      })
                  }}
                >
                  <input
                    value={project}
                    onChange={(e) => name(e.target.value)}
                    placeholder="新项目名称"
                    maxLength={48}
                  />
                  <button className="ex-primary" disabled={!project.trim()}>
                    <Plus />
                    新建空白画布
                  </button>
                </form>
                <p>本机演示账号共享这些项目，建议只用虚构内容。</p>
              </>
            )}
            {page === 'ideas' && (
              <>
                <p>一张卡写一个瞬间。双击画布上的文字可以继续改，点击卡片可选为本轮方向。</p>
                <textarea
                  value={idea}
                  maxLength={1800}
                  placeholder="比如，广播里有人叫出她的名字，只有她停下来……"
                  onChange={(e) => write(e.target.value)}
                />
                <div className="ex-row">
                  <button
                    className="ex-primary"
                    onClick={() =>
                      delegate(
                        idea.trim()
                          ? idea + '。请基于这个想法提出两个方向，分别在画布上添加一张文字卡。只写创意。'
                          : pitch,
                      )
                    }
                  >
                    <Sparkles />
                    请助手发散
                  </button>
                  <button
                    disabled={!idea.trim()}
                    onClick={() =>
                      sketch([{ title: idea.trim().split('\n')[0].slice(0, 14), text: idea.trim() }])
                    }
                  >
                    放到画布
                  </button>
                </div>
                <h3>也可以从示例起步</h3>
                <div className="ex-directions">
                  {ideas.map((entry, i) => (
                    <button key={entry.title} onClick={() => sketch([entry])}>
                      <VenueArt place={venues[i].id} />
                      <strong>
                        {entry.title} <Plus size={15} />
                      </strong>
                      <span>{entry.text}</span>
                    </button>
                  ))}
                </div>
                <footer>
                  <button onClick={() => sketch(ideas)}>两张都放到画布</button>
                </footer>
              </>
            )}
            {page === 'places' && (
              <>
                <p>
                  {source ? '本轮方向 · ' + titleOf(source) + '　' : ''}
                  按现场条件选点位。尺寸为估计，进入独立 3D 场景后可修改。
                </p>
                <div className="ex-venues">
                  {venues.map((v) => (
                    <button key={v.id} aria-pressed={v === location} onClick={() => locate(v)}>
                      <VenueArt place={v.id} />
                      <strong>
                        {v.title}
                        {v === location && <Check size={16} />}
                      </strong>
                      <small>
                        {v.hint}　{v.depth}
                      </small>
                      <span>{v.note}</span>
                    </button>
                  ))}
                </div>
                <h3>
                  分镜示例{' '}
                  <small>信使样片使用固定姿态与机位。「在这里设计三镜」只用场地，交给助手设计。</small>
                </h3>
                <div className="ex-venues">
                  {beats.map(([key, name, cues]) => (
                    <button key={key} aria-pressed={key === beat} onClick={() => pose(key)}>
                      <strong>{name}</strong>
                      <span>{cues}</span>
                    </button>
                  ))}
                </div>
                <footer>
                  <button
                    onClick={() =>
                      delegate(
                        context +
                          '请新建独立 3D 场景「' +
                          location.title +
                          ' · ' +
                          beats.find((b) => b[0] === beat)?.[1] +
                          '」，调用 stage_expo 放置 ' +
                          location.id +
                          ' / ' +
                          beat +
                          ' 预设。只做场景，保留草稿原文，不建策划，不生成图片。',
                      )
                    }
                  >
                    <Sparkles />
                    {beat === 'empty' ? '委托搭建空场' : '委托套用示例'}
                  </button>
                  <button
                    onClick={() => designShots(location.title)}
                    title="只用场地大型，姿态和机位交给助手设计"
                  >
                    <Camera />
                    在这里设计三镜
                  </button>
                  <button className="ex-primary" onClick={newSet}>
                    <Box />
                    放到画布并预览
                  </button>
                </footer>
              </>
            )}
            {page === 'plans' && (
              <>
                <div className="ex-list">
                  {results.map((n) => (
                    <button key={n.id} onClick={() => launch(n)}>
                      {titleOf(n)}
                    </button>
                  ))}
                </div>
                <p>先收录已选的创意和画面，或直接打开一份空白策划手写。所有草稿仍在画布上。</p>
                <footer>
                  <button onClick={startPlan}>新建空白策划</button>
                  <button className="ex-primary" onClick={() => view('collect')}>
                    选择要收录的内容
                  </button>
                </footer>
              </>
            )}
            {page === 'assistant' && (
              <>
                <p>以下委托会放进输入框，并附上「漫展场照协作」Skill。你可以修改，发送后才调用模型。</p>
                <div className="ex-list">
                  <button
                    onClick={() =>
                      delegate(
                        ready
                          ? context +
                              '按已经讨论的角色和现场条件，在画布上发散两种动作与用光方向，先不建场景或策划。'
                          : pitch,
                      )
                    }
                  >
                    <PenLine />
                    在画布上发散两个方向
                  </button>
                  {texts.length > 0 && (
                    <button
                      onClick={() =>
                        delegate(
                          context +
                            '比较当前创意，沿用已知的时间、场馆限制和灯具条件，哪个瞬间最值得抓？说说场地和动作，只讨论，先不改。',
                        )
                      }
                    >
                      <WandSparkles />
                      比较创意与场地，只讨论
                    </button>
                  )}
                  <button onClick={() => designShots()}>
                    <Layers3 />
                    按创意设计三镜
                  </button>
                  <button onClick={() => delegate(context + lightBrief('本轮选定方向和已有分镜'))}>
                    <Sun />
                    讨论亮调与暗调
                  </button>
                  {scenes.length > 0 && (
                    <button
                      onClick={() =>
                        delegate(
                          context +
                            '请检查已选场景中角色的武器、握点和构图。根据角色与先前决定补上缺失的拍摄道具，再按帧调整握姿，在主机位和侧面回看。场景或武器不明确先问我。保留其他机位与策划。',
                        )
                      }
                    >
                      <Swords />
                      为角色配道具、核对握姿
                    </button>
                  )}
                  {scenes.length > 0 && (
                    <button
                      onClick={() =>
                        delegate(
                          context +
                            '读当前 3D 场景的机位与分镜，结合漫展人流和已知时间限制分析退距与遮挡风险，只讨论，不写入。',
                        )
                      }
                    >
                      <Camera />
                      核对机位与现场限制
                    </button>
                  )}
                  {!!hasShots && (
                    <button onClick={() => view('collect')}>
                      <Images />
                      选定画面，交给助手整理
                    </button>
                  )}
                  {currentPlan && (
                    <button
                      onClick={() =>
                        delegate(
                          '请只整理《' +
                            titleOf(currentPlan) +
                            '》中已有的镜头，补全动作口令和准备事项，逐镜核对实拍方法。不要改变机位、镜头数量、已采用版本和现场进度。',
                        )
                      }
                    >
                      <Clapperboard />
                      为已收录的镜头补齐口令与清单
                    </button>
                  )}
                </div>
              </>
            )}

            {page === 'collect' && (
              <>
                {trial?.scene && trial.marker ? (
                  <LightStudy
                    source={trial.scene}
                    shot={trial.marker}
                    back={() => studyShot('')}
                    ask={(text) => delegate(context + text)}
                    output={(options, discussion) =>
                      work('输出两版试灯…', async () => {
                        const items = []
                        for (const option of options) {
                          const title =
                            trial.marker!.name + ' · ' + option.title + ' v' + trial.scene!.revision
                          const file = new File(
                            [await draw(option.doc, trial.marker!.id, 'lit')],
                            'light.jpg',
                            { type: 'image/jpeg' },
                          )
                          items.push({ type: 'core.image', title, source: await publish(file, title) })
                        }
                        const made = await add(c, items)
                        refresh(made.map((n) => n.id))
                        if (discussion) {
                          delegate(context + discussion, made)
                        } else view()
                      })
                    }
                  />
                ) : zoomed ? (
                  <>
                    <div className="ex-zoom">{display(zoomed)}</div>
                    <footer>
                      <button onClick={() => enlarge('')}>返回选片</button>
                      <button
                        className="ex-primary"
                        onClick={() => {
                          toggle(zoom)
                          enlarge('')
                        }}
                      >
                        {checked.includes(zoom) ? '取消选择' : '选中这张'}
                      </button>
                    </footer>
                  </>
                ) : (
                  <>
                    <div className="ex-upload">
                      {scenes.length ? (
                        <div className="ex-row">
                          <button aria-pressed={!lit} onClick={() => setLit(false)}>
                            白模
                          </button>
                          <button aria-pressed={lit} onClick={() => setLit(true)}>
                            <Sun />
                            场景光影
                          </button>
                          <small>
                            {lit
                              ? '显示 3D 当前灯光。可输出到画布，收录时保留白模与场景版本。'
                              : '选中一镜即可和助手讨论光影。'}
                          </small>
                        </div>
                      ) : (
                        <small>可从画布选图，也可直接导入照片作为分镜。</small>
                      )}
                      <input
                        ref={uploader}
                        hidden
                        multiple
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          importImages(Array.from(e.target.files || []))
                          e.target.value = ''
                        }}
                      />
                      <button onClick={() => uploader.current?.click()}>
                        <Plus />
                        导入照片
                      </button>
                    </div>
                    {!picks.length && !pending && (
                      <div className="ex-empty">
                        <Images size={32} />
                        <h3>把喜欢的画面放到画布上</h3>
                        <p>上传照片、从画布左侧资产库添加，或用场馆预设试拍。</p>
                        <button className="ex-primary" onClick={() => view('places')}>
                          选择场地
                        </button>
                      </div>
                    )}
                    {pending && <small>正在读取最新版本…</small>}
                    {sceneError && <p role="alert">{sceneError}</p>}
                    {texts.length > 0 && (
                      <>
                        <h3>
                          创作概要 <small>只带入勾选的文字</small>
                        </h3>
                        <div className="ex-row">
                          {texts.map((n) => (
                            <button
                              aria-pressed={checked.includes(n.id)}
                              key={n.id}
                              onClick={() => toggle(n.id)}
                              title={textOf(n)}
                            >
                              {checked.includes(n.id) && <Check />}
                              {titleOf(n)}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    {[...scenes, ...(photos.length ? [null] : [])].map((n) => {
                      const group = picks.filter((p) =>
                        n ? p.node.id === n.id : nodeKind(p.node) === 'core.image',
                      )
                      const ids = group.map(pickID)
                      const all = ids.every((k) => checked.includes(k))
                      return (
                        <section key={n?.id || 'images'}>
                          <h3>
                            {n ? titleOf(n) : '画布图片'} <small>{ids.length} 张</small>
                            {n && (
                              <button onClick={() => open(n)}>
                                <Box />
                                进入 3D
                              </button>
                            )}
                            {ids.length > 0 && (
                              <button
                                className="ex-link"
                                onClick={() =>
                                  check((prev) =>
                                    all
                                      ? prev.filter((id) => !ids.includes(id))
                                      : [...new Set([...prev, ...ids])],
                                  )
                                }
                              >
                                {all ? '取消全选' : '全选本组'}
                              </button>
                            )}
                          </h3>
                          {!ids.length && !pending && <p>场景暂无带机位的分镜。可在 3D 时间线添加。</p>}
                          <div className="ex-gallery">
                            {group.map((p) => {
                              const id = pickID(p),
                                current = p.scene && atMarker(p.scene, id)
                              const used =
                                plan?.plan.shots.findIndex((s) =>
                                  p.marker
                                    ? s.marker === id && s.scene === p.scene?.id
                                    : s.still === p.node.data.content_revision_id,
                                ) ?? -1
                              const label = p.marker?.name || titleOf(p.node)
                              return (
                                <article key={id}>
                                  <button
                                    className="ex-frame"
                                    aria-label={'选择 ' + label}
                                    aria-pressed={checked.includes(id)}
                                    onClick={() => toggle(id)}
                                  >
                                    {display(p)}
                                    <b>{checked.includes(id) ? <Check size={15} /> : null}</b>
                                    <strong>{label}</strong>
                                    <small>
                                      {current
                                        ? current.camera.camera?.focal_mm +
                                          ' mm · ' +
                                          current.m.frame +
                                          ' 帧 · v' +
                                          p.scene?.revision
                                        : '画布图片'}
                                      {used >= 0 ? '　已收录 #' + (used + 1) : ''}
                                    </small>
                                  </button>
                                  <div className="ex-row">
                                    <button aria-label={'放大 ' + label} onClick={() => enlarge(id)}>
                                      <ZoomIn size={16} />
                                    </button>
                                    {p.scene && (
                                      <>
                                        <button onClick={() => open(p.node, id)}>调机位</button>
                                        <button onClick={() => studyShot(id)} title="同一机位对照两版灯位">
                                          <Sun size={15} />
                                          试灯
                                        </button>
                                        <button
                                          title="在场景同帧增加两台摄像机，策划不变"
                                          onClick={() =>
                                            work('正在试机位…', async () => {
                                              const changed = await variants(p.scene!, id)
                                              load((old) =>
                                                old.map((d) => (d.id === changed.doc.id ? changed.doc : d)),
                                              )
                                              refresh()
                                            })
                                          }
                                        >
                                          试两角度
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </article>
                              )
                            })}
                          </div>
                        </section>
                      )
                    })}
                    {picks.length > 0 && (
                      <footer className="ex-adopt">
                        <div className="ex-row">
                          <select
                            aria-label="目标策划"
                            value={target}
                            onChange={(e) => {
                              aim(e.target.value)
                              setRole('new')
                            }}
                          >
                            {results.map((r) => (
                              <option key={r.id} value={r.data.document_id!}>
                                {titleOf(r)}
                              </option>
                            ))}
                            <option value="">新建拍摄策划</option>
                          </select>
                          {!!frames.length && (
                            <select
                              aria-label="收录为"
                              value={role}
                              onChange={(e) => setRole(e.target.value)}
                            >
                              <option value="new">新增分镜</option>
                              {(role === 'ref' || frames.length === images.length) && (
                                <option value="ref">精选参考</option>
                              )}
                              {plan?.plan.shots.map((s, i) => (
                                <option key={s.id} value={'replace:' + s.id}>
                                  替换第 {i + 1} 镜 · {s.name}
                                </option>
                              ))}
                            </select>
                          )}
                          <small>
                            {chosen.length - frames.length} 段文字 · {frames.length} 张画面
                          </small>
                        </div>
                        {invalidRef ? (
                          <small>精选参考仅适用于图片，请取消选择 3D 分镜。</small>
                        ) : conflict ? (
                          <small>请只选一张图替换，原镜头身份与现场记录保留。</small>
                        ) : existing ? (
                          <small>已收录的画面可选「替换」，或取消勾选后再追加。</small>
                        ) : null}
                        <div className="ex-row">
                          {frames.length > 0 && !images.length && (
                            <button onClick={() => delegate(context + lightBrief(selectedNames))}>
                              <Sun />
                              讨论用光
                            </button>
                          )}
                          {frames.length > 0 && !images.length && (
                            <button
                              title="创建独立图片节点，不修改策划"
                              onClick={() =>
                                work('输出选中画面…', async () => {
                                  const items = []
                                  for (const p of frames)
                                    items.push({
                                      type: 'core.image',
                                      title:
                                        p.marker!.name +
                                        (lit ? ' · 光影' : ' · 白模') +
                                        ' v' +
                                        p.scene!.revision,
                                      source: await freeze(p.scene!, p.marker!.id, lit ? 'lit' : 'clay'),
                                    })
                                  const made = await add(c, items)
                                  refresh(made.map((n) => n.id))
                                  view()
                                })
                              }
                            >
                              {lit ? '光影输出到画布' : '输出到画布'}
                            </button>
                          )}
                          {!images.length && role === 'new' && (
                            <button
                              disabled={!chosen.length || existing || disabled || (!!target && !plan)}
                              onClick={() =>
                                delegate(
                                  '只收录以下内容：' +
                                    selectedNames +
                                    '。' +
                                    (plan
                                      ? '追加到现有《' + plan.title + '》(' + plan.id + ')，保留已有内容。'
                                      : '新建拍摄策划节点。') +
                                    '先 read_plan 再 write_plan，为选定分镜填写真实 scene、marker、adopted 修订号，按已确认的现场限制、制作方式和光影方案补口令、光线、准备清单。未定灯位标明待试，不自行确定。不得收录未选草稿和其他机位，不改来源，不调用生图。',
                                )
                              }
                            >
                              <Sparkles />
                              交给助手整理
                            </button>
                          )}
                          <button
                            className="ex-primary"
                            disabled={
                              !chosen.length ||
                              invalidRef ||
                              conflict ||
                              existing ||
                              disabled ||
                              (!!target && !plan)
                            }
                            onClick={adopt}
                          >
                            {role.startsWith('replace:') ? '替换并查看' : '收录并查看'}
                            <ArrowUpRight />
                          </button>
                        </div>
                      </footer>
                    )}
                  </>
                )}
              </>
            )}
          </fieldset>
          {(busy || error) && (
            <div className="ex-status" role={error ? 'alert' : 'status'}>
              {error || busy}
            </div>
          )}
        </Modal>
      )}
    </>
  )
}
export function Studio({ children }: { children: ReactNode }) {
  const collector = useRef<(() => void) | null>(null)
  const [request, set] = useState<{ text: string; skill: string; images?: CanvasNode[] }>()
  return (
    <DocumentExtension.Provider
      value={{
        Card,
        Panel,
        ModelPicker: PropShelf,
        collectSelection: () => collector.current?.(),
        hideGeneration: true,
        typeKey: planType,
        preferredModel: 'deepseek-flash-thinking',
        request,
        consume: () => set(undefined),
      }}
    >
      <Collector.Provider value={collector}>
        <Agent.Provider value={(text, images) => set({ text, skill: 'expo-shoot', images })}>
          {children}
        </Agent.Provider>
      </Collector.Provider>
    </DocumentExtension.Provider>
  )
}
