import { evaluateAt } from '../creative-scene/timeline/evaluate.ts'
import { gripCaption, shotCaption } from '../shootbinding/captions.ts'
import { bindingDemo } from '../shootbinding/version.ts'
import { createContext, useContext, useState, useEffect, useRef, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Check,
  Clapperboard,
  FolderOpen,
  Images,
  ScanLine,
  Sparkles,
  Sun,
  Box,
  X,
  Aperture,
  Camera,
  ArrowLeft,
} from 'lucide-react'
import { DocumentExtension, type DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import type { CanvasNode, ProjectPage } from '../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import { readScene } from '../creative-scene/api.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { atMarker, planType } from '../shootdemo/data.ts'
import { Cover } from './Cover.tsx'
import Editor from '../shootdemo/Editor.tsx'
import { Card } from '../shootexpo/App.tsx'
import { PropShelf } from '../shootexpo/PropShelf.tsx'
import { create, projectList, nodeKind, titleOf, textOf, venues } from '../shootexpo/data.ts'
import { VenueArt } from '../shootexpo/VenueArt.tsx'
import { Modal } from '../shootexpo/Modal.tsx'
import { brief, frameKey, isLit, locate, sample, type Frame } from './data.ts'
import { RenderSheet } from './RenderSheet.tsx'
import { Tools, type StudioTools } from './studioTools.ts'
import './style.css'

const Ask = createContext<(text: string, images?: CanvasNode[], skill?: string) => void>(() => {})
const pages = {
  projects: '项目',
  ideas: '创意与场地',
  frames: '选片台',
  render: 'AI 渲染',
  compare: '渲染记录',
}
type Page = keyof typeof pages
function CanvasCard({ node }: { node: CanvasNode }) {
  return <Card node={node} actualLight />
}
function Panel(host: DocumentHost) {
  const { canvas: c, agentOpen, setAgent, active, open, selection } = host
  const ask = useContext(Ask)
  const tools = useContext(Tools)
  const [page, show] = useState<Page>()
  const [working, setWorking] = useState('')
  const [error, fail] = useState('')
  const [hidden, hide] = useState(false)
  const [project, setName] = useState('')
  const [list, setList] = useState<ProjectPage['items']>([])
  const [place, setPlace] = useState('')
  const [idea, setIdea] = useState('')
  const [opinion, setOpinion] = useState('')
  const [frames, setFrames] = useState<Frame[]>([])
  const [target, setTarget] = useState('')
  const [zoom, enlarge] = useState(false)
  const [revision, bump] = useState(0)
  const [filter, filterBy] = useState<'all' | 'lit' | 'clay'>('all')
  const [loading, load] = useState(false)
  const nodes = c.nodes.slice().sort((a, b) => a.metadata.y - b.metadata.y || a.metadata.x - b.metadata.x)
  const texts = nodes.filter((n) => nodeKind(n) === 'core.text' && n.content)
  const selected = (ns: CanvasNode[]) => ns.find((n) => selection.includes(n.id))
  const source = texts.find((n) => n.id === idea) ?? selected(texts)
  const scenes = nodes.filter((n) => nodeKind(n) === 'core.scene' && n.data.document_id)
  const plans = nodes.filter((n) => nodeKind(n) === planType)
  const results = nodes.filter(
    (n) => nodeKind(n) === 'core.image' && n.prompt?.model_key && n.metadata.title?.startsWith('AI 渲染 · '),
  )
  const pickedImage = selected(
    nodes.filter((n) => nodeKind(n) === 'core.image' && n.data.content_revision_id),
  )
  const output = results.at(-1)
  const refs = output?.prompt?.references.slice(0, 2).map((r) => r.content_revision_id)
  const finals = nodes.filter(
    (n) => n === output || (n.data.content_revision_id && refs?.includes(n.data.content_revision_id)),
  )
  const opening = useRef(nodes.length > 6 && finals.length === 3 ? finals.map((n) => n.id) : [])
  const fromStudio = useRef(tools ? sessionStorage.getItem('v11.focus.' + c.id) : null)
  const prev = useRef(nodes.map((n) => n.id))
  const focus = host.focus ?? host.refresh
  const refresh = useRef(focus)
  refresh.current = focus
  useEffect(() => {
    const id = fromStudio.current
    if (!opening.current.length && !id) return
    const timer = setTimeout(() => {
      if (id) sessionStorage.removeItem('v11.focus.' + c.id)
      refresh.current(id ? [id] : opening.current, !!id)
    }, 350)
    return () => clearTimeout(timer)
  }, [c.id])
  const ids = nodes.map((n) => n.id).join(',')
  const latestScenes = useRef(scenes)
  latestScenes.current = scenes
  const sceneKeys = scenes.map((n) => n.id + n.status.status_revision).join(',')
  const example = list.find((p) => p.name === sample)
  useEffect(() => {
    localStorage.setItem('director.recent', c.id)
    let live = true
    void projectList()
      .then((items) => {
        if (live) setList(items)
      })
      .catch((e) => fail(e.message))
    return () => {
      live = false
    }
  }, [c.id, page])
  useEffect(() => {
    const next = ids.split(',').filter(Boolean),
      fresh = next.filter((id) => !prev.current.includes(id))
    prev.current = next
    if (fresh.length) {
      const t = setTimeout(() => refresh.current(fresh), 250)
      return () => clearTimeout(t)
    }
  }, [ids])
  useEffect(() => {
    if (page !== 'frames' && page !== 'render' && page !== 'compare') return
    let live = true
    const off = onCanvasInvalidate(() => bump((x) => x + 1))
    load(true)
    void Promise.all(
      latestScenes.current.map(async (node) => {
        const doc = await readScene(node.data.document_id!)
        return doc.scene.timeline.markers
          .filter((m) => atMarker(doc, m.id))
          .map((marker) => ({ node, doc, marker }))
      }),
    )
      .then((items) => {
        if (live) setFrames(items.flat())
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
      .finally(() => {
        if (live) load(false)
      })
    return () => {
      live = false
      off()
    }
  }, [sceneKeys, page, revision])
  const filtered = frames.filter((f) => filter === 'all' || isLit(f) === (filter === 'lit'))
  const frame =
    filtered.find((f) => frameKey(f) === target) ??
    filtered.find((f) => selection.includes(f.node.id)) ??
    filtered[0]
  const view = (p?: Page) => {
    show(p)
    fail('')
    enlarge(false)
  }
  const delegate = (text: string, images?: CanvasNode[], skill?: string) => {
    view()
    setAgent(true)
    ask(text, images, skill)
    setOpinion('')
  }
  const context = source ? '选「' + titleOf(source) + '」，请先读这张创意卡的最新内容。' : '请按当前创意。'
  const design = (extra: string) =>
    delegate(
      context +
        (place ? '选定场地为' + place + '。' : '请自行选择合适的场馆点位。') +
        opinion +
        extra +
        '根据现场条件和动作动机，自己设计三版有明显差别的持剑姿态、道具几何和封面机位，分别在画布新建独立 3D 场景用 direct_frame 做白模。核对握点、视线、头饰留白与裁切，保留原稿，先不试灯和出图。',
    )
  async function work(message: string, fn: () => Promise<void>) {
    if (working) return
    setWorking(message)
    fail('')
    try {
      await fn()
    } catch (e) {
      fail((e as Error).message)
      host.refresh()
    } finally {
      setWorking('')
    }
  }
  const enter = (id: string) => {
    location.hash = '/creative/canvases/' + id
  }
  const openFrame = (f: Frame) => {
    view()
    open(f.node, f.marker.id)
  }
  const plan = selected(plans) ?? plans[0]
  const busy = !!working
  if (active)
    return (
      <Editor
        {...host}
        Cover={Cover}
        id={active.id}
        key={active.id}
        resultsOnly
        delegate={delegate}
        shotAction={
          tools
            ? (shot, doc, lit) => (
                <tools.Collect
                  name={shot.name}
                  documentID={doc?.id}
                  revision={doc?.revision}
                  markerID={shot.marker}
                  image={!lit || !shot.marker ? shot.still : undefined}
                  lit={lit}
                />
              )
            : undefined
        }
      />
    )
  const title = page ? pages[page] : ''
  const info = frame ? '以这版为讨论依据，' + locate(frame) + '。' + opinion : ''
  const canAsk = !host.agentState
  return (
    <>
      {!nodes.length && !hidden && !page && !agentOpen && (
        <section className="ex ex-home v10-home">
          <div className="ex-poster">
            <VenueArt place="hall" />
            <div>{tools ? 'Cosplay　/　分镜创作' : '漫展场照　/　单张封面'}</div>
          </div>
          <div className="ex-intro">
            <button className="ex-dismiss" onClick={() => hide(true)} aria-label="收起委托">
              <X />
            </button>
            <small>EURiKA　 /　 {bindingDemo ? '12' : tools ? '11.1' : '10'}　　摄影指导</small>
            <h1>{tools ? c.project_name : '近卫阿米娅'}</h1>
            {tools ? (
              <p>从姿态或收藏开始试镜，也可以在画布上讨论创意。选定的镜头可直接收录到拍摄策划。</p>
            ) : (
              <p>
                她为什么在这一刻拔剑？
                <br />
                在漫展场馆里，用两盏灯和二十分钟，拍出一张有压迫感的封面。
              </p>
            )}
            <div className="ex-row">
              {tools && <tools.Rehearse canvas={c.id} />}
              <button className="ex-primary" onClick={() => (tools ? view('ideas') : delegate(brief))}>
                <Sparkles />
                {tools ? '讨论创意' : '和助手讨论'}
              </button>
              {!tools && <button onClick={() => view('ideas')}>改写委托</button>}
            </div>
            {example && (
              <button className="ex-link" onClick={() => enter(example.default_canvas_id)}>
                打开共创实录 <ArrowUpRight />
              </button>
            )}
          </div>
        </section>
      )}
      <div className={'ex ex-tools v10-tools' + (agentOpen ? ' split' : '')}>
        {error && !page && (
          <div role="alert">
            {error}
            <button onClick={() => fail('')}>关闭</button>
          </div>
        )}
        <nav>
          <button onClick={() => view('projects')}>
            <FolderOpen />
            {bindingDemo ? 'V12' : tools ? 'V11' : 'V10'} · 项目
          </button>
          {tools && <tools.Rehearse canvas={c.id} />}
          {tools && pickedImage && (
            <tools.Collect
              node={{ canvas: c.id, id: pickedImage.id, revision: pickedImage.data_revision }}
              image={pickedImage.data.content_revision_id ?? undefined}
              name={titleOf(pickedImage)}
            />
          )}
          {tools && pickedImage && <tools.Adopt host={host} image={pickedImage} />}
          {nodes.length > 4 && (
            <select
              aria-label="在画布上定位"
              className="v10-position"
              value=""
              onChange={(event) => {
                const group = event.target.value
                const choices =
                  group === 'all'
                    ? nodes
                    : group === 'ideas'
                      ? texts.filter((n) => !titleOf(n).startsWith('渲染稿'))
                      : group === 'frames'
                        ? scenes
                        : finals
                focus(choices.map((n) => n.id))
              }}
            >
              <option value="" disabled>
                定位
              </option>
              <option value="all">全画布</option>
              {texts.length > 0 && <option value="ideas">创意卡</option>}
              {scenes.length > 0 && <option value="frames">预演</option>}
              {finals.length > 0 && <option value="results">渲染对照</option>}
            </select>
          )}
          <i />
          <button onClick={() => view('ideas')}>
            <Sparkles />
            {source ? '设计分镜' : '创意与场地'}
          </button>
          <button
            onClick={() => {
              filterBy('all')
              view('frames')
            }}
            className={scenes.length ? 'ex-primary' : ''}
          >
            <Images />
            选片台{scenes.length ? ' · ' + scenes.length + (bindingDemo ? ' 个场景' : '') : ''}
          </button>
          {results.length > 0 && (
            <button onClick={() => view('compare')}>
              <ScanLine />
              渲染记录
            </button>
          )}
          {plan && (
            <button
              onClick={() => {
                sessionStorage.setItem('view-' + plan.data.document_id, '3')
                open(plan)
              }}
            >
              <Clapperboard />
              拍摄策划
            </button>
          )}
        </nav>
      </div>
      {page && (
        <Modal busy={busy} close={() => view()} title={title}>
          <fieldset className="v10-panel" disabled={busy}>
            {page === 'projects' && (
              <>
                <form
                  className="ex-row"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void work('新建中…', async () => enter(await create(project.trim())))
                  }}
                >
                  <input
                    value={project}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={50}
                    placeholder="新项目名称"
                  />
                  <button className="ex-primary" disabled={!project.trim()}>
                    新建空白画布
                  </button>
                </form>
                <div className="ex-list">
                  {list.map((p) => (
                    <button key={p.id} onClick={() => enter(p.default_canvas_id)}>
                      {p.name}
                      {p.default_canvas_id === c.id ? <Check /> : <ArrowUpRight />}
                    </button>
                  ))}
                </div>
              </>
            )}
            {page === 'ideas' && (
              <Ideas
                texts={texts}
                source={source}
                pick={setIdea}
                place={place}
                change={setPlace}
                delegate={delegate}
                design={design}
                canAsk={canAsk}
                opinion={opinion}
                feedback={setOpinion}
              />
            )}
            {page === 'frames' && (
              <>
                <div className="ex-row v10-tabs">
                  {zoom ? (
                    <button onClick={() => enlarge(false)}>
                      <ArrowLeft />
                      返回比较
                    </button>
                  ) : (
                    (
                      [
                        ['all', '全部'],
                        ['clay', '构图'],
                        ['lit', '试灯'],
                      ] as const
                    ).map(([v, label]) => (
                      <button
                        aria-pressed={filter === v}
                        key={v}
                        onClick={() => {
                          filterBy(v)
                          setTarget('')
                        }}
                      >
                        {label}
                      </button>
                    ))
                  )}
                  <small>
                    {loading
                      ? '同步中…'
                      : bindingDemo
                        ? filtered.length + ' 镜，点画面选中，双击放大，进入 3D 可修改绑定'
                        : '每版保留独立的 3D 场景，点画面选中，双击放大'}
                  </small>
                </div>
                <div className={'v10-frames' + (zoom ? ' is-large' : '')}>
                  {(zoom && frame ? [frame] : filtered).map((f) => {
                    const cam = atMarker(f.doc, f.marker.id)?.camera
                    const caption = bindingDemo ? shotCaption(f.doc, f.marker) : ''
                    return (
                      <article key={frameKey(f)}>
                        <button
                          aria-pressed={frame === f}
                          onClick={() => setTarget(frameKey(f))}
                          onDoubleClick={() => enlarge(true)}
                        >
                          <Preview doc={f.doc} id={f.marker.id} lit={isLit(f)} />
                          <span>
                            {frame === f ? <Check /> : isLit(f) ? <Sun /> : <Camera />} {f.marker.name}
                            {caption && ' · ' + caption}
                          </span>
                          <small>
                            {cam?.camera?.focal_mm} mm　{cam?.camera?.aspect}　{isLit(f) ? '光影' : '白模'}
                            　v{f.doc.revision}
                          </small>
                        </button>
                      </article>
                    )
                  })}
                </div>
                {!frame && !loading && (
                  <div className="v10-empty">
                    <p>还没有可比较的镜头。可以先从创意卡委托助手，或在 3D 场景里给相机添加分镜。</p>
                    <button className="ex-primary" onClick={() => view('ideas')}>
                      回到创意
                    </button>
                  </div>
                )}
                {frame && (
                  <>
                    <div className="v10-info">
                      <strong>{frame.marker.name}</strong>
                      <button onClick={() => enlarge(!zoom)}>
                        <ScanLine />
                        {zoom ? '缩小' : '放大'}
                      </button>
                      {tools && (
                        <tools.Collect
                          documentID={frame.doc.id}
                          revision={frame.doc.revision}
                          name={frame.marker.name}
                          markerID={frame.marker.id}
                          lit={isLit(frame)}
                        />
                      )}
                      {tools && (
                        <tools.Adopt
                          host={{
                            ...host,
                            open: (node) => {
                              view()
                              host.open(node)
                            },
                          }}
                          frame={frame}
                        />
                      )}
                      <button onClick={() => openFrame(frame)}>
                        <Box />
                        进入 3D 调整
                      </button>
                    </div>
                    <Details frame={frame} />
                    <input
                      className="v10-note"
                      placeholder="写下这版想保留或改变的地方，再选择委托"
                      value={opinion}
                      onChange={(e) => setOpinion(e.target.value)}
                    />
                    <div className="ex-row v10-actions">
                      {bindingDemo && (
                        <button
                          disabled={!canAsk}
                          onClick={() =>
                            delegate(
                              locate(frame) +
                                '，第 ' +
                                frame.marker.frame +
                                ' 帧。请先用道具绑定与握持 Skill 检查这一镜的物件、主副手和接触距离。' +
                                (opinion.trim()
                                  ? '我的要求是「' +
                                    opinion.trim() +
                                    '」。仅在我明确委托调整时修改这一镜，保留其他镜头和机位。'
                                  : '只做检查和建议，不改场景。') +
                                '不要生图。',
                              undefined,
                              'prop-binding',
                            )
                          }
                        >
                          <Sparkles />
                          {opinion.trim() ? '委托处理握持' : '请助手检查握持'}
                        </button>
                      )}
                      <button
                        disabled={!canAsk || !opinion.trim()}
                        onClick={() => delegate(info + '按上述意见修改。请保护原稿，另做一版。')}
                      >
                        交给助手修改
                      </button>
                      <button
                        disabled={!canAsk}
                        onClick={() =>
                          delegate(
                            info +
                              '先不改场景。围绕这个瞬间讨论两种不同的用光动机。结合现场器材，说明脸、道具与背景如何处理，问我想保留什么。',
                          )
                        }
                      >
                        <Sun />
                        讨论光影
                      </button>
                      <button
                        disabled={!canAsk}
                        className={!isLit(frame) ? 'ex-primary' : ''}
                        onClick={() =>
                          delegate(
                            info +
                              '请依照前面讨论和灯数，自行设计两种明显不同的用光，分别新建空场景，通过 direct_frame 从选中的修订派生两版同构图光影预演。保留原稿，不要重新摆人或换相机。',
                          )
                        }
                      >
                        <Aperture />
                        做两版试灯
                      </button>
                      <button
                        className={isLit(frame) ? 'ex-primary' : ''}
                        onClick={() => {
                          setTarget(frameKey(frame))
                          view('render')
                        }}
                      >
                        AI 渲染 <ArrowUpRight />
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
            {(page === 'render' || page === 'compare') && (
              <RenderSheet
                host={host}
                frame={page === 'render' ? frame : undefined}
                frames={frames}
                ask={delegate}
                work={work}
                opinion={opinion}
                back={() => view('frames')}
                history={() => view('compare')}
              />
            )}
          </fieldset>
          {(!canAsk || error || working) && (
            <div className="ex-status" role={error ? 'alert' : 'status'}>
              {error || working || '助手正在工作，完成后可继续委托。'}
            </div>
          )}
        </Modal>
      )}
    </>
  )
}

function Details({ frame: f }: { frame: Frame }) {
  const os = bindingDemo
    ? evaluateAt(f.doc.scene, f.marker.frame).objects.filter((o) => o.visible)
    : f.doc.scene.objects
  const cam = atMarker(f.doc, f.marker.id)?.camera
  const props = os.filter((o) => o.kind === 'group' || o.kind === 'model_instance' || o.light)
  const coords = (v: number[]) => v.map((x) => Number(x.toFixed(2))).join('，')
  return (
    <details className="v10-details">
      <summary>查看实际机位、人物、握点和灯位</summary>
      <p>场景坐标（米），Y 为高度。白模只用于核对动作与构图，出镜者的服装和头饰需另留空间。</p>
      {cam && (
        <div>
          机位　{coords(cam.transform.position)}　·　{cam.camera?.focal_mm} mm
        </div>
      )}
      {props.map((o) => (
        <div key={o.id}>
          {o.name}　{coords(o.transform.position)}　{o.pose ? Object.keys(o.pose).length + ' 个姿态关节' : ''}
          {bindingDemo && o.bone_links && <span>　{gripCaption(o.bone_links, f.marker.frame)}</span>}
          {o.light && (
            <>
              <i style={{ background: o.light.color }} /> {o.light.color}　{String(o.light.intensity)} cd/m²
            </>
          )}
        </div>
      ))}
    </details>
  )
}

function Ideas({
  texts,
  source,
  pick,
  place,
  change,
  delegate,
  design,
  opinion,
  feedback,
  canAsk,
}: {
  texts: CanvasNode[]
  source?: CanvasNode
  pick: (v: string) => void
  place: string
  change: (v: string) => void
  delegate: (text: string) => void
  design: (extra: string) => void
  opinion: string
  feedback: (v: string) => void
  canAsk: boolean
}) {
  const tools = useContext(Tools)
  const [draft, edit] = useState(texts.length || tools ? '' : brief)
  return (
    <>
      {texts.length > 0 && (
        <>
          <p>选定一张创意卡。双击画布里的原卡可以直接修改。</p>
          <div className="v10-ideas">
            {texts.map((n) => (
              <button key={n.id} aria-pressed={n === source} onClick={() => pick(n.id)}>
                <strong>{titleOf(n)}</strong>
                <span>{textOf(n)}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <h3>{texts.length ? '继续讨论' : '这次想拍什么'}</h3>
      {tools && !texts.length && (
        <button type="button" onClick={() => edit(brief)}>
          填入 V10 持剑封面示例
        </button>
      )}
      <textarea
        value={draft}
        onChange={(e) => edit(e.target.value)}
        placeholder="告诉助手你的想法，或要求再做一张创意卡…"
      />
      <button
        className={texts.length ? '' : 'ex-primary'}
        disabled={!canAsk || !draft.trim()}
        onClick={() => delegate((source ? '围绕「' + titleOf(source) + '」。' : '') + draft)}
      >
        <Sparkles />
        带到对话
      </button>
      <h3>
        拍摄点位 <small>留空由助手决定</small>
      </h3>
      <div className="v10-places">
        {venues.map((v) => (
          <button
            key={v.id}
            aria-pressed={place === v.title}
            onClick={() => change(place === v.title ? '' : v.title)}
          >
            <VenueArt place={v.id} />
            <span>
              {v.title}　{v.depth}
            </span>
          </button>
        ))}
      </div>
      <div className="ex-row">
        <input
          placeholder="可补充动作、构图或现场限制"
          value={opinion}
          onChange={(e) => feedback(e.target.value)}
        />
        <button
          className={texts.length ? 'ex-primary' : ''}
          disabled={!canAsk || (!!tools && !source && !draft.trim())}
          onClick={() =>
            source
              ? design(draft)
              : delegate(
                  (draft === brief ? draft.split('请围绕')[0] : draft) +
                    ' ' +
                    opinion +
                    (place ? ' 场地选' + place : '') +
                    ' 请直接用 direct_frame 在画布做出三版持剑动作与机位的 3D 白模。',
                )
          }
        >
          <Camera />
          {tools ? '委托持剑示例 · 三版' : '委托设计三版'}
        </button>
      </div>
    </>
  )
}
export function Studio({ children, tools }: { children: ReactNode; tools?: StudioTools }) {
  const [request, set] = useState<{ text: string; skill: string; images?: CanvasNode[] }>()
  return (
    <DocumentExtension.Provider
      value={{
        Card: CanvasCard,
        Panel,
        ModelPicker: PropShelf,
        ShotAction: tools?.SceneAction,
        typeKey: planType,
        hideGeneration: true,
        preferredModel: 'deepseek-flash-thinking',
        request,
        consume: () => set(undefined),
      }}
    >
      <Ask.Provider value={(text, images, skill = 'cover-direction') => set({ text, skill, images })}>
        <Tools.Provider value={tools ?? null}>{children}</Tools.Provider>
      </Ask.Provider>
    </DocumentExtension.Provider>
  )
}
