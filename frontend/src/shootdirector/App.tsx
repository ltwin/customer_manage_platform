import {listShots} from '../creative-scene/shots/api.ts'
import {shotSource, shotView, photoID} from '../creative-scene/shots/source.ts'
import {sceneKey,fromDocument} from '../creative-scene/shots/address.ts'
import {PhotoReturn,type ReturnShot} from '../shootphoto/handoff.ts'
import { Viewfinder } from '../shootphoto/Viewfinder.tsx'
import { EditorCameraSession } from '../shootphoto/LiveCamera.tsx'
import { Photography,Standalone } from '../shootphoto/Photography.tsx'
import { openCurrent } from '../shootcamera/session.ts'
import { Camera as PhotoCamera, type CameraRequest } from '../shootcamera/Camera.tsx'
import { Picker } from '../shootsearch/Picker.tsx'
import {
  photographer,
  photoStudio,
  poseViewport,
  commandStudio,
  constraintStudio,
  unifiedStudio,
  sharedStudio,
  liveMonitor,
  fixtureStudio,
  referenceStudio,
  reviewStudio,
  artStudio,
  intentStudio,
  pickerStudio,
  inspirationStudio,
  socialStudio,
} from '../shootbinding/version.ts'
import { isRenderNode } from './data.ts'
import { DraftPreview } from '../shootgeneration/DraftPreview.tsx'
import { roleBrief } from '../shootgeneration/brief.ts'
import { VariantReview } from '../shootstudio/VariantReview.tsx'
import { planLink } from '../shootdemo/planLink.ts'
import { ShotConversation } from '../shootstudio/ShotConversation.tsx'
import { ExposureStudy } from '../shootstudio/ExposureStudy.tsx'
import { ProjectCards } from '../shootstudio/ProjectCards.tsx'
import { characterOf } from '../creative-canvas/assets/character.ts'
import { useLocation } from 'react-router-dom'
import { CharacterRoom } from '../shootroom/CharacterRoom.tsx'
import { emptyStudy, researchBrief, type Research } from '../shootroom/study.ts'
import { variantLabel } from '../shootroom/order.ts'
import { RoomContext, useRoomBridge, type Room } from '../shootroom/host.ts'
import { Results, Starters } from '../shootroom/Results.tsx'
import { briefRequest, durable, example as shootExample, frameRequest } from '../shootroom/requests.ts'
import { ReplyIssue } from '../shootstudio/ReplyIssue.tsx'
import { ReviewBridge, ReviewReplies } from '../shootset/Resume.tsx'
import { ReplyBar } from '../creative-canvas/editor/ReplyBar.tsx'
import { visualDemo, generationDemo, roomDemo, studioDemo, version } from '../shootbinding/version.ts'
import { Exposure } from './Exposure.tsx'
import { useExposure } from './useExposure.ts'
import { meterLabel } from '../shootdemo/meter.ts'
import { LightPlan } from '../shootdemo/LightPlan.tsx'
import { Modes, type TakeView } from '../shootdemo/ShotModes.tsx'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { gripCaption, shotCaption } from '../shootbinding/captions.ts'
import { Briefing } from './Briefing.tsx'
import { initialConditions, requestOf, contextOf, skillFor, type Conditions, type Task } from './briefing.ts'
import { add, fetchCanvas, planTitle } from '../shootexpo/data.ts'
import { bindingDemo, badge, productionDemo } from '../shootbinding/version.ts'
import { useContext, useState, useEffect, useRef, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Check,
  Clapperboard,
  FolderOpen,
  UserRound,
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
import type { SceneRefDraft } from '../creative-canvas/editor/promptReferences.ts'
import { DocumentExtension, type DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import type { CanvasNode, ProjectPage } from '../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../creative-canvas/editor/canvasEvents.ts'
import { readScene } from '../creative-scene/api.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { atMarker, planType } from '../shootdemo/data.ts'
import { Cover } from './Cover.tsx'
import Editor from '../shootdemo/Editor.tsx'
import { Card } from '../shootexpo/App.tsx'
import { projectCards } from '../shootstudio/characters.ts'
import { PropShelf } from '../shootexpo/PropShelf.tsx'
import { create, projectList, nodeKind, titleOf, textOf, venues } from '../shootexpo/data.ts'
import { VenueArt } from '../shootexpo/VenueArt.tsx'
import { Modal } from '../shootexpo/Modal.tsx'
import { brief, frameKey, isLit, locate, sameSequence, sample, type Frame } from './data.ts'
import { RenderSheet } from './RenderSheet.tsx'
import { Ask, Tools, type StudioTools } from './studioTools.ts'
import './style.css'
import '../shootstudio/studio.css'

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
  const restoredPanel = useRef('')
  useEffect(() => {
    if (!generationDemo) return
    const key = 'shoot16.agent.' + c.id
    try {
      if (restoredPanel.current !== key) {
        restoredPanel.current = key
        if (!agentOpen && sessionStorage.getItem(key) === 'open') {
          setAgent(true)
          return
        }
      }
      if (agentOpen) sessionStorage.setItem(key, 'open')
      else sessionStorage.removeItem(key)
    } catch {
      /* session storage optional */
    }
  }, [agentOpen, c.id, setAgent])
  const tools = useContext(Tools)
  const [page, show] = useState<Page>()
  const [working, setWorking] = useState('')
  const [error, fail] = useState('')
  const [hidden, hide] = useState(false)
  const [project, setName] = useState('')
  const [list, setList] = useState<ProjectPage['items']>([])
  const [place, setPlace] = useState('')
  const [idea, setIdea] = useState('')
  const briefKey = version + '.brief.' + c.id
  const [briefs, updateBriefs] = useState<Record<string, Conditions>>({})
  const [prior, remember] = useState<{ key: string; data: Conditions; at: number }>()
  const loadBrief = (): Conditions | undefined => {
    try {
      const saved = localStorage.getItem(briefKey)
      if (saved) return { ...initialConditions, ...JSON.parse(saved), request: '' }
    } catch {
      /* A loaded conversation can still supply a useful starting point. */
    }
  }
  const localBrief = briefs[briefKey] ?? (productionDemo ? loadBrief() : undefined)
  const restored = !localBrief && roomDemo && prior?.key === briefKey
  const conditions = localBrief ?? (restored ? prior.data : initialConditions)
  const modifyBrief = (change: Partial<Conditions>) => {
    const next = { ...conditions, ...change }
    updateBriefs((old) => ({ ...old, [briefKey]: next }))
    try {
      localStorage.setItem(briefKey, JSON.stringify({ ...next, request: undefined }))
    } catch {
      fail('这份委托只能保留到页面关闭，可另存到画布')
    }
  }
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [frames, setFrames] = useState<Frame[]>([])
  const [pair, compare] = useState<Frame>()
  const [adopting, adopt] = useState<Frame>()
  const [target, setTarget] = useState('')
  const [research, study] = useState<Research & { linkedFrom?: string }>()
  const [renderText, linkScript] = useState('')
  const [historyID, openHistory] = useState('')
  const [renderID, lockRender] = useState('')
  const [looks, referenceFor] = useState<Record<string, string>>({})
  const [zoom, enlarge] = useState(false)
  const [revision, bump] = useState(0)
  const [filter, filterBy] = useState<'all' | 'lit' | 'clay' | 'primary' | 'variants'>('all')
  const [loading, load] = useState(false)
  const nodes = c.nodes.slice().sort((a, b) => a.metadata.y - b.metadata.y || a.metadata.x - b.metadata.x)
  const texts = nodes.filter((n) => nodeKind(n) === 'core.text' && n.content)
  const selected = (ns: CanvasNode[]) => ns.find((n) => selection.includes(n.id))
  const pickedCard = productionDemo ? conditions.card : idea
  const source = pickedCard ? texts.find((n) => n.id === pickedCard) : selected(texts)
  const scenes = nodes.filter((n) => nodeKind(n) === 'core.scene' && n.data.document_id)
  const plans = nodes.filter((n) => nodeKind(n) === planType && n.data.document_id)
  const results = nodes.filter(isRenderNode)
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
    if (page !== 'frames' && page !== 'render' && page !== 'compare' && !roomDemo) return
    let live = true
    const off = onCanvasInvalidate(() => bump((x) => x + 1))
    load(true)
    void Promise.all(
      latestScenes.current.map(async (node) => {
        const doc = await readScene(node.data.document_id!)
        const interactive = page === 'frames' || page === 'render' || page === 'compare'
        if (interactive) await prepareAttached(doc)
        const photos:Frame[]=[]
        if (version==='v42' && interactive) {
          const list=await listShots(doc.id)
          for(const item of list.items) {
            if (!live) break
            if (item.archived||item.missing)continue
            const view=await prepareAttached(shotView(await readScene(sceneKey(doc.id,item))))
            const m=view.scene.timeline.markers[0]
            if(atMarker(view,m.id))photos.push({node,doc:view,marker:m})
          }
        }
        const old=doc.scene.timeline.markers
          .filter((m) =>
            interactive
              ? atMarker(doc, m.id)
              : doc.scene.objects.some((o) => o.camera && o.id === m.camera_object_id),
          )
          .map((marker) => ({ node, doc, marker }))
        return photos.length ? photos : old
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
  const [modes, chooseView] = useState<Record<string, TakeView>>({})
  const viewKey = (f: Frame) => frameKey(f) + '/' + f.doc.revision
  const litView = (f: Frame) =>
    productionDemo
      ? (modes[viewKey(f)] ??
          (filter === 'clay'
            ? 'clay'
            : filter === 'lit' || f.doc.scene.render.mode === 'lit' || (roomDemo && isLit(f))
              ? 'lit'
              : 'clay')) === 'lit'
      : isLit(f)
  const primaryCount = frames.filter((f) => !f.marker.variant_of).length
  const alternativeCount = frames.length - primaryCount
  const framesFor = (mode: typeof filter) =>
    frames.filter((f) => {
      if (mode === 'primary') return !f.marker.variant_of
      if (mode === 'variants') return !!f.marker.variant_of
      return mode === 'all' || (productionDemo ? mode === 'clay' || isLit(f) : isLit(f) === (mode === 'lit'))
    })
  const filtered = framesFor(filter)
  const explicit = filtered.find((f) => frameKey(f) === target)
  const frame =
    productionDemo && target
      ? explicit
      : (explicit ?? filtered.find((f) => selection.includes(f.node.id)) ?? filtered[0])
  const reading = useExposure(
    productionDemo && page === 'frames' && frame && litView(frame) ? frame : undefined,
  )
  const noteScope = frame ? c.id + '/' + frameKey(frame) + '/' : ''
  const noteID = page === 'ideas' || !frame ? c.id + '/brief' : noteScope + frame.doc.revision
  const opinion = notes[noteID] ?? ''
  const setOpinion = (text: string) => setNotes((prev) => ({ ...prev, [noteID]: text }))
  const previousNote =
    noteScope &&
    Object.keys(notes).findLast((key) => key !== noteID && key.startsWith(noteScope) && notes[key])
  const view = (p?: Page) => {
    show(p)
    if (p !== 'render' && p !== 'frames') linkScript('')
    fail('')
    enlarge(false)
  }
  const delegate = (text: string, images?: CanvasNode[], skill?: string) => {
    view()
    setAgent(true)
    const context =
      productionDemo && page !== 'ideas'
        ? roomDemo
          ? durable(conditions, source)
          : contextOf(conditions, source)
        : ''
    const requested = productionDemo && frame && text.includes(locate(frame)) ? frame : undefined
    const camera = requested && atMarker(requested.doc, requested.marker.id)?.camera
    const task = requested
      ? text.replace(
          locate(requested),
          '「' +
            requested.marker.name +
            '」第 ' +
            requested.marker.frame +
            ' 帧 · v' +
            requested.doc.revision +
            '（标记 ' +
            requested.marker.id +
            '）',
        )
      : text
    ask(
      [context, task].filter(Boolean).join('\n\n'),
      images,
      skill,
      requested
        ? {
            documentID: requested.doc.id,
          shot:requested.doc.shot_id?fromDocument(requested.doc):undefined,
            title: requested.doc.title || requested.marker.name,
            objectIDs: camera ? [camera.id] : [],
            names: camera ? [camera.name] : [],
          }
        : undefined,
    )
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
  const startBrief = (task: Task) => {
    delegate(
      roomDemo ? briefRequest(task, conditions, source) : requestOf(task, conditions, source),
      undefined,
      generationDemo && (task === 'idea' || task === 'compose') && roleBrief(conditions)
        ? 'cosplay-shoot-planning'
        : skillFor[task],
    )
    if (roomDemo && conditions.request) modifyBrief({ request: '' })
  }
  const keepStudy = (entry: Research) => {
    modifyBrief({ research: researchBrief(entry) })
    study(undefined)
    if (photographer) {
      setAgent(true)
      ask(researchBrief(entry), undefined, 'cosplay-shoot-planning')
      return
    }
    view('ideas')
  }
  const roleReady = (node: CanvasNode, entry: Research) => {
    const card = characterOf(node.content)
    if (!card || !node.data.content_revision_id) return
    const identity = [card.name, card.variant]
      .filter(Boolean)
      .join(' · ')
      .replace(/[@[\]\r\n]/g, ' ')
    const adopted = identity + '\n' + card.appearance
    const next = { ...conditions, research: adopted, request: '' }
    modifyBrief({ research: adopted, request: '' })
    host.refresh()
    host.focus?.([node.id], true)
    if (!entry.after) return
    const goal = referenceStudio
      ? '已确认逐镜制作方式就按原选择先核对动作与构图参考，按授权补查，再提案。否则先定镜数和制作方式。暂不试摆。'
      : reviewStudio
        ? '请沿用用户已表达的想法，先商量题材、情绪、画幅与镜头关系。方向明确后用 propose_shots 交我确认。先不搭景、不摆动作。'
        : photographer
          ? entry.after === 'idea'
            ? '继续讨论已委托的创意。若已委托做人物镜，直接在同场景试摆白模让我选。'
            : '按委托在同一布景做白模试摆，让我选定再写入。'
          : entry.after === 'idea'
            ? visualDemo
              ? '继续讨论已委托的创意，在对话里画出想法，等我选定再搭景。'
              : '请继续已委托的创意碰撞，写两种不同拍法到画布，等我决定再搭景。'
            : '继续已委托的分镜。如拍法仍有分歧先讨论选定，否则沿用创意在同一布景试摆，再完成整组。'
    setAgent(true)
    if (photographer) {
      ask(
        '画布角色卡已确认，沿用本次造型。' + goal,
        undefined,
        entry.after === 'compose' ? 'shoot-previs' : 'cosplay-shoot-planning',
      )
      return
    }
    ask(
      [
        '画布角色卡已确认。只沿用现有造型，不重复调研、建卡或出图。读取 ' +
          node.id +
          ' 的修订 ' +
          node.data.content_revision_id +
          '。',
        durable(next, source),
        goal,
      ].join('\n\n'),
      undefined,
      skillFor[entry.after],
      undefined,
      true,
    )
  }
  const [imageToAdopt, setImageForPlan] = useState<CanvasNode>()
  const [camera, rehearse] = useState<CameraRequest>()
  const [cameraError, setCameraError] = useState('')
  const holdCamera = useRef(false)
  const inspectSeq = useRef(0)
  function inspectScene(node: CanvasNode, marker?: string) {
    if (!node.data.document_id) return
    if (holdCamera.current) {
      setCameraError('请先保存或退出当前预演')
      return
    }
    if (photoStudio) {
      view()
      host.open(node, marker || 'photo')
      return
    }
    const seq = ++inspectSeq.current
    void openCurrent(node.data.document_id, marker)
      .then((source) => {
        if (seq !== inspectSeq.current || holdCamera.current) return
        if (!source) {
          host.open(node, marker)
          return
        }
        view()
        setCameraError('')
        rehearse({ source })
      })
      .catch((err) => setCameraError(err.message))
  }
  useRoomBridge(roomDemo, {
    host,
    collectImage: setImageForPlan,
    projects: () => view('projects'),
    camera: photographer
      ? (request) => {
          if (holdCamera.current) {
            setCameraError('请先保存或退出当前预演')
            return
          }
          if(photoStudio && !request.source.trial){
            const node=host.canvas.nodes.find(o=>o.data.document_id===request.source.doc.id)
            if(node){inspectScene(node,request.source.marker);return}
          }
          inspectSeq.current++
          setCameraError('')
          view()
          rehearse(request)
        }
      : undefined,
    inspect: photographer ? inspectScene : undefined,
    conditions,
    roleReady,
    history: (id) => {
      openHistory(id)
      view('compare')
    },
    follow: (text, skill, submit, images, conversation) => {
      setAgent(true)
      ask(text, images, skill, undefined, submit, conversation)
    },
    offer: (data, at) =>
      remember((old) => (old?.key === briefKey && old.at >= at ? old : { key: briefKey, data, at })),
    study: (entry, linkedFrom) => study({ ...(entry ?? emptyStudy()), linkedFrom }),
    useStudy: keepStudy,
    choose: (id, task) => {
      const text = texts.find((t) => t.id === id)
      if (!text) {
        fail('原卡已经移除，请到画布重新选择。')
        return
      }
      if (photographer) {
        setAgent(true)
        ask(
          '以「' +
            titleOf(text) +
            '」为参考，' +
            (reviewStudio
              ? '请和我确认分镜方向，暂不搭景。'
              : task === 'compose'
                ? '继续试摆白模，等我选择。'
                : '讨论下一步。'),
          undefined,
          skillFor[task],
        )
        return
      }
      if (task === 'render') {
        linkScript(id)
        filterBy('all')
        setTarget('unlinked')
        view('frames')
        return
      }
      modifyBrief({ card: id, request: '' })
      if (task === 'compose') {
        view('ideas')
        return
      }
      view()
      setAgent(true)
      const body =
        task === 'idea'
          ? '只讨论这张卡的另一种演绎。保留原稿，先不用搭景。'
          : briefRequest('scout', { ...conditions, request: '' }, text)
      ask(task === 'idea' ? [durable(conditions, text), body].join('\n\n') : body, undefined, skillFor[task])
    },
    brief: (task, card, instruction) => {
      if (host.active && !tools?.PlanEditor) return
      if (photographer) {
        setAgent(true)
        const example = artStudio
          ? '我想拍近卫阿米娅的漫展场照，三张。展馆内退距约 5 米，有助手、一盏手持柔光灯和一米软直剑，右手持剑，只能定格。先看看画布角色卡，和我定好三张怎么拍。先不生图。'
          : intentStudio
            ? '我想拍近卫阿米娅的漫展场照，四张。已认可画布角色卡。有一米软质单手直剑，右手持剑，只能定格不能挥剑。展馆内退距约 5 米，一名助手、一盏手持柔光灯。先选组图方式，选完参考只做提案，不生图。'
            : pickerStudio
              ? '我想拍近卫阿米娅的漫展场照，四张。已认可画布角色卡。展馆内退距约 5 米，有一名助手、一盏手持柔光灯和一米软质直剑。希望有立绘感和动态张力，先做提案，不生图。'
              : socialStudio
                ? '我想拍近卫阿米娅的漫展场照，共三张，重视美姿与视觉张力。展馆内退距约 5 米，有助手、一盏手持柔光灯和 1 米软质直剑。参考偏半写实 CG。确认制作方式后，允许搜小红书公开图片，先做提案，不生图。'
                : referenceStudio
                  ? '我想拍近卫阿米娅的漫展场照，三张，重视美姿与视觉张力。展馆内退距约 5 米，一盏手持柔光灯，有 1 米软质直剑。参考图偏半写实 CG。'
                  : reviewStudio
                    ? '我想拍近卫阿米娅的漫展场照。展馆内，退距约 5 米，两盏灯，有一米软质直剑。先核对半写实 CG 画布角色卡，缺卡先调研并准备建卡。造型确认后，和我讨论想拍的情绪、风格、画幅与镜数，再给我确认方向。'
                    : '我想拍近卫阿米娅的漫展场照。展馆内，退距约 5 米，两盏灯，有一米软质直剑。希望克制有力量。先核对半写实 CG 画布角色卡，缺卡先调研并准备建卡。造型确认后，在同一展馆试摆两个白模动作让我选。'
        ask(
          instruction ||
            (card === 'example'
              ? example
              : task === 'compose'
                ? referenceStudio
                  ? '沿用现有画布，先确定镜数和每镜制作方式。需要白模时再试摆。'
                  : reviewStudio
                    ? '沿用角色与场地，先给我确认分镜方向，再试摆和独立审片。'
                    : '请沿用画布上的造型和场地，先在同一个场景做一镜，试两种不同的白模表演让我选。'
                : '我想和你一起设计一组照片。我的想法是'),
          undefined,
          task === 'compose'
            ? 'shoot-previs'
            : socialStudio && card === 'example' && projectCards(c.nodes).length
              ? 'shoot-set'
              : 'cosplay-shoot-planning',
        )
        return
      }
      if (card === 'example') modifyBrief({ ...shootExample, request: '' })
      else if (card) modifyBrief({ card, request: '' })
      if (instruction && task) {
        ask(instruction, undefined, skillFor[task])
        setAgent(true)
      } else view('ideas')
    },
    work: (action, f, take, note, script) => {
      if (action === 'adopt') {
        adopt(f)
        return
      }
      if (action === 'open') {
        if (photographer) {
          inspectScene(f.node, f.marker.id)
          return
        }
        openFrame(f)
        return
      }
      if (photographer && action === 'pick') {
        inspectScene(f.node, f.marker.id)
        return
      }
      if (action === 'pick' || action === 'render') {
        filterBy('all')
        setTarget(frameKey(f))
        chooseView((prev) => ({ ...prev, [viewKey(f)]: take.mode }))
        if (action === 'render') {
          linkScript(script ?? '')
          lockRender(viewKey(f))
        }
        view(action === 'pick' ? 'frames' : 'render')
        return
      }
      const job = frameRequest(action, f, take, note)
      const cam = atMarker(f.doc, f.marker.id)?.camera
      view()
      setAgent(true)
      ask(
        [durable(conditions, source), job.text].filter(Boolean).join('\n\n'),
        undefined,
        intentStudio && action === 'adjust' ? 'shoot-adjust' : skillFor[job.intent],
        {
          documentID: f.doc.id,
          shot:f.doc.shot_id?fromDocument(f.doc):undefined,
          title: f.marker.name + ' · v' + f.doc.revision,
          objectIDs: cam ? [cam.id] : [],
          names: cam ? [cam.name] : [],
        },
      )
    },
  })
  const saveBrief = () =>
    void work('保存画布卡…', async () => {
      const [card] = await add(await fetchCanvas(c.id), [
        {
          type: 'core.text',
          title:
            '创意 · ' +
            (conditions.theme.trim().split('\n')[0] || source?.metadata.title || '拍摄想法').slice(0, 28),
          text: [source?.content && textOf(source), roomDemo ? durable(conditions) : contextOf(conditions)]
            .filter(Boolean)
            .join('\n'),
        },
      ])
      modifyBrief({ card: card.id, theme: '' })
      view()
      focus([card.id], true)
    })
  const enter = (id: string) => {
    location.hash = '/creative/canvases/' + id
  }
  const openFrame = (f: Frame) => {
    view()
    open(f.node, f.marker.id)
  }
  const plan = selected(plans) ?? plans[0]
  const {value:handoff,send:consumeShot,launchAsset}=useContext(PhotoReturn)
  useEffect(()=>{
    if(!handoff||active)return
    const {doc,marker,action}=handoff
    const node=c.nodes.find(o=>o.data.document_id===doc.id)
    if(!node)return
    consumeShot()
    const shot={doc,marker,node}
    if(action==='collect'){adopt(shot);return}
    if(action==='assist'){
      const camera=doc.scene.objects.find(o=>o.id===marker.camera_object_id)
      setAgent(true)
      ask('以「'+marker.name+'」第 '+marker.frame+' 帧（第 '+doc.revision+' 版）为准，保留动作、武器与机位。请和我讨论这镜的试灯方案。',undefined,skillFor.light,{
        documentID:doc.id,shot:doc.shot_id?fromDocument(doc):undefined,title:doc.title,objectIDs:camera?[camera.id]:[],names:camera?[camera.name]:[]
      },false)
      return
    }
    filterBy('all')
    setTarget(frameKey(shot))
    chooseView(prev=>({...prev,[viewKey(shot)]:'lit'}))
    lockRender(viewKey(shot))
    linkScript('')
    view('render')
    // Only consume the explicit return once; revisions are checked again on write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[handoff,active,c.nodes])
  const directReview = useRef('')
  const { search,key:visitKey } = useLocation()
  const assetID = new URLSearchParams(search).get('poseAsset')
  useEffect(()=>{
    if (photoStudio && assetID && !active) launchAsset?.(assetID, visitKey, host)
  },[assetID,visitKey,launchAsset,host,active])
  const openedCamera = useRef('')
  useEffect(() => {
    if (!photographer || active || openedCamera.current === search) return
    const params = new URLSearchParams(search)
    const doc = params.get('rehearse')
    if (!doc) return
    const node = c.nodes.find((n) => n.metadata.type_key === 'core.scene' && n.data.document_id === doc)
    if (!node) return
    if (photoStudio) {
      // The workspace clears the previous canvas's document on mount. Consume
      // the deep link once after that reset, including on a cold page load.
      const link = c.id + visitKey + search
      if (openedPhotoLink === link) return
      const token = requestAnimationFrame(() => {
        openedPhotoLink = link
        inspectScene(node, params.get('marker') || undefined)
      })
      return () => cancelAnimationFrame(token)
    }
    openedCamera.current = search
    inspectScene(node, params.get('marker') || undefined)
    // One explicit navigation. Subsequent camera changes belong to the photographer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, active, c.nodes,visitKey])
  useEffect(() => {
    if (!roomDemo || active) return
    const link = c.id + search
    if (directReview.current === link) return
    directReview.current = link
    if (new URLSearchParams(search).has('review')) setAgent(true)
  }, [active, c.id, search, setAgent])
  const comparison = studioDemo && new URLSearchParams(search).get('compare')
  useEffect(() => {
    if (!comparison || active) return
    const node = latestScenes.current.find((n) => n.data.document_id === comparison.split('/')[0])
    if (!node?.data.document_id) return
    let live = true
    const compareID=comparison.split('/')[1]
    void (photoID(compareID)?shotSource(node.data.document_id,compareID):readScene(node.data.document_id))
      .then(prepareAttached)
      .then((doc) => {
        if (!live) return
        const marker = doc.scene.timeline.markers.find((m) => doc.id + '/' + m.id === comparison)
        if (marker) compare({ node, doc, marker })
        else fail('这镜已被移除，请从选片台重新选择。')
      })
      .catch(() => {
        if (live) fail('无法读取原镜，请从选片台重试。')
      })
    return () => {
      live = false
    }
  }, [active, comparison, sceneKeys])
  const closeComparison = () => {
    compare(undefined)
    if (comparison) location.replace(location.href.split('#')[0] + '#/creative/canvases/' + c.id)
  }
  const directPlan = useRef('')
  useEffect(() => {
    const link = planLink(search)
    if (!link) {
      directPlan.current = ''
      return
    }
    if (active && active.id === link.id) directPlan.current = search
    if (directPlan.current === search || active) return
    const item =
      studioDemo && link.id === 'first' && link.tab === 3
        ? plans[0]
        : plans.find((n) => n.data.document_id === link.id)
    if (!item?.data.document_id) return
    directPlan.current = search
    sessionStorage.setItem('view-' + item.data.document_id, String(link.tab))
    open(item)
  }, [active, open, plans, search])
  const busy = !!working
  if (active && !tools?.PlanEditor)
    return (
      <Editor
        {...host}
        Cover={Cover}
        id={active.id}
        key={active.id}
        resultsOnly
        delegate={(text, intent = 'brief') =>
          delegate(text, undefined, productionDemo ? skillFor[intent] : undefined)
        }
        shotAction={
          tools
            ? (shot, doc, lit) => (
                <tools.Collect
                  name={shot.name}
                  documentID={doc?.id}
                  revision={doc?.revision}
                  markerID={shot.marker}
                  image={shot.still || undefined}
                  lit={lit}
                />
              )
            : undefined
        }
      />
    )
  const title = page ? pages[page] : ''
  const info = frame
    ? '以这版为讨论依据，' +
      locate(frame) +
      '。' +
      (reading
        ? '光影预览 ' +
          (reading.lighting ?? '') +
          ' ' +
          meterLabel(reading) +
          (reading.regions ? '。骨架投影附近中位值（0–255）' + reading.regions : '') +
          '。读数可能含背景和遮挡，请结合画面判断。'
        : '') +
      opinion
    : ''
  const canAsk = !host.agentState
  return (
    <>
      {camera && (
        <PhotoCamera
          preventReplace={holdCamera}
          key={camera.source.doc.id + '/' + camera.source.marker + '/' + camera.source.doc.revision}
          host={host}
          request={camera}
          close={() => {
            rehearse(undefined)
            setCameraError('')
            bump((x) => x + 1)
          }}
          render={(f) => {
            rehearse(undefined)
            setCameraError('')
            filterBy('all')
            setTarget(frameKey(f))
            lockRender(viewKey(f))
            linkScript('')
            view('render')
          }}
          collect={(f) => {
            rehearse(undefined)
            setCameraError('')
            adopt(f)
          }}
        />
      )}
      {cameraError && (
        <button className="pc-error" onClick={() => setCameraError('')}>
          {cameraError} · 关闭
        </button>
      )}
      {active && tools?.PlanEditor && <tools.PlanEditor {...host} key={active.id} />}
      {pair && (
        <VariantReview
          key={viewKey(pair)}
          frame={pair}
          close={closeComparison}
          focus={(f, lit) => {
            closeComparison()
            filterBy('all')
            setTarget(frameKey(f))
            chooseView((prev) => ({ ...prev, [viewKey(f)]: lit ? 'lit' : 'clay' }))
            view('frames')
            enlarge(true)
          }}
        />
      )}
      {research &&
        (!research.linkedFrom || search === research.linkedFrom) &&
        roomDemo &&
        (studioDemo ? (
          <ProjectCards
            host={host}
            data={research}
            sample={conditions.theme === shootExample.theme}
            close={() => study(undefined)}
            ready={(node, resume, direction) => {
              const card = characterOf(node.content)
              if (!card) return
              study(undefined)
              if (generationDemo) {
                roleReady(node, { ...research, after: resume ? research.after : undefined })
                return
              }
              if (research.name)
                modifyBrief({
                  research: researchBrief(research),
                  ...(direction ? { card: direction.id } : {}),
                })
              if (!resume) {
                host.focus?.([node.id], true)
                return
              }
              setAgent(true)
              const role = [card.name, card.variant]
                .filter(Boolean)
                .join(' · ')
                .replace(/[@[\]\r\n]/g, ' ')
              ask(
                [
                  '已在本画布确认造型「' + role + '」。请继续前面已委托的分镜，不重复调研。',
                  '请读取当前画布卡 ' +
                    node.id +
                    '，固定修订 ' +
                    node.data.content_revision_id +
                    '。按已确认的实物和创意做同一布景的白模，仍缺现场条件先问我。',
                  direction ? '沿用我选择的画布创意 ' + direction.id + '，先读它的最新内容。' : '',
                  durable(conditions, direction ?? source),
                ]
                  .filter(Boolean)
                  .join('\n'),
                undefined,
                skillFor.compose,
                undefined,
                true,
              )
            }}
          />
        ) : (
          <CharacterRoom
            host={host}
            data={research}
            close={() => study(undefined)}
            useHere={() => keepStudy(research)}
          />
        ))}
      {imageToAdopt && tools && (
        <tools.Adopt host={host} image={imageToAdopt} immediate={() => setImageForPlan(undefined)} />
      )}
      {adopting && tools && <tools.Adopt host={host} frame={adopting} immediate={() => adopt(undefined)} />}
      {!tools?.Launcher && !nodes.length && !hidden && !page && !agentOpen && (
        <section className="ex ex-home v10-home">
          <div className="ex-poster">
            <VenueArt place="hall" />
            <div>
              {productionDemo
                ? '创意　/　分镜　/　现场'
                : tools
                  ? 'Cosplay　/　分镜创作'
                  : '漫展场照　/　单张封面'}
            </div>
          </div>
          <div className="ex-intro">
            <button className="ex-dismiss" onClick={() => hide(true)} aria-label="收起委托">
              <X />
            </button>
            <small>EURiKA　 /　 {tools ? badge.slice(1) : '10'}　　摄影指导</small>
            <h1>{tools ? c.project_name : '近卫阿米娅'}</h1>
            {tools ? (
              <p>
                {studioDemo
                  ? '写下你想拍的瞬间，和助手一起试动作、找机位、看光影。选好的分镜可以带到现场。'
                  : roomDemo
                    ? '从角色与一个动作开始。和助手讨论创意，在同一布景里试动作、机位与灯光，选出要拍的几镜。'
                    : '从姿态或收藏开始试镜，也可以在画布上讨论创意。选定的镜头可直接收录到拍摄策划。'}
              </p>
            ) : (
              <p>
                她为什么在这一刻拔剑？
                <br />
                在漫展场馆里，用两盏灯和二十分钟，拍出一张有压迫感的封面。
              </p>
            )}
            <div className="ex-row">
              {tools && !studioDemo && <tools.Rehearse canvas={c.id} />}
              <button className="ex-primary" onClick={() => (tools ? view('ideas') : delegate(brief))}>
                <Sparkles />
                {tools ? '讨论创意' : '和助手讨论'}
              </button>
              {roomDemo && (
                <button
                  onClick={() => {
                    modifyBrief({ ...shootExample, request: '' })
                    view('ideas')
                  }}
                >
                  试拍近卫阿米娅
                </button>
              )}
              {!tools && <button onClick={() => view('ideas')}>改写委托</button>}
            </div>
            {example && (
              <button
                className="ex-link"
                onClick={() =>
                  enter(
                    example.default_canvas_id + (studioDemo ? '?plan=first' : roomDemo ? '?review=1' : ''),
                  )
                }
              >
                打开共创实录 <ArrowUpRight />
              </button>
            )}
          </div>
        </section>
      )}
      {!active && tools?.Launcher && !page && <tools.Launcher {...host} />}
      {!active && !photographer && (
        <div
          className={'ex ex-tools v10-tools' + (agentOpen ? ' split' : '') + (roomDemo ? ' sr-toolbar' : '')}
        >
          {error && !page && (
            <div role="alert">
              {error}
              <button onClick={() => fail('')}>关闭</button>
            </div>
          )}
          <nav>
            <button onClick={() => view('projects')}>
              <FolderOpen />
              {bindingDemo ? badge : tools ? 'V11' : 'V10'} · 项目
            </button>
            {tools && <tools.Rehearse canvas={c.id} />}
            {roomDemo && (
              <button onClick={() => study(emptyStudy())}>
                <UserRound />
                角色参考
              </button>
            )}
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
                const selectedSource = frames.find((f) => selection.includes(f.node.id))
                if (roomDemo)
                  setTarget(
                    selectedSource && selectedSource.node.id !== frame?.node.id
                      ? frameKey(selectedSource)
                      : '',
                  )
                filterBy(roomDemo && primaryCount && alternativeCount ? 'primary' : 'all')
                view('frames')
              }}
              className={scenes.length ? 'ex-primary' : ''}
            >
              <Images />
              选片台
              {roomDemo
                ? frames.length
                  ? ' · ' +
                    primaryCount +
                    ' 镜' +
                    (alternativeCount ? ' + ' + alternativeCount + ' 备选' : '')
                  : ''
                : scenes.length
                  ? ' · ' + scenes.length + (bindingDemo ? ' 个场景' : '')
                  : ''}
            </button>
            {results.length > 0 && (
              <button
                onClick={() => {
                  openHistory('')
                  view('compare')
                }}
              >
                <ScanLine />
                渲染记录
              </button>
            )}
            {!tools?.Launcher && plan && (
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
      )}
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
            {page === 'ideas' && productionDemo && (
              <Briefing
                texts={texts}
                data={conditions}
                restored={restored}
                change={modifyBrief}
                source={source}
                canAsk={canAsk}
                send={startBrief}
                save={saveBrief}
              />
            )}
            {page === 'ideas' && !productionDemo && (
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
                        ...(roomDemo && alternativeCount
                          ? ([
                              ['primary', '分镜 ' + primaryCount],
                              ['variants', '备选 ' + alternativeCount],
                            ] as const)
                          : []),
                        ['all', '全部'],
                        ['clay', productionDemo ? '全部结构' : '构图'],
                        ['lit', '试灯'],
                      ] as const
                    ).map(([v, label]) => (
                      <button
                        aria-pressed={filter === v}
                        key={v}
                        onClick={() => {
                          if (productionDemo && filter === v) return
                          if (generationDemo) {
                            const options = framesFor(v)
                            const group = frame?.marker.variant_of ?? frame?.marker.id
                            const next =
                              (frame && options.includes(frame) && frame) ||
                              options.find(
                                (f) =>
                                  f.doc.id === frame?.doc.id &&
                                  (f.marker.variant_of ?? f.marker.id) === group,
                              ) ||
                              options[0]
                            setTarget(next ? frameKey(next) : '')
                          } else if (productionDemo) {
                            if (frame) setTarget(frameKey(frame))
                          } else setTarget('')
                          filterBy(v)
                          chooseView({})
                          enlarge(false)
                        }}
                      >
                        {label}
                      </button>
                    ))
                  )}
                  <small>
                    {loading
                      ? '同步中…'
                      : roomDemo
                        ? scenes.length +
                          ' 个场景 · ' +
                          primaryCount +
                          ' 镜 · ' +
                          alternativeCount +
                          ' 个备选'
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
                          <Preview doc={f.doc} id={f.marker.id} lit={litView(f)} />
                          <span>
                            {frame === f ? <Check /> : litView(f) ? <Sun /> : <Camera />} {f.marker.name}
                            {caption && ' · ' + caption}
                          </span>
                          <small>
                            {roomDemo &&
                              f.marker.variant_of &&
                              variantLabel(f.doc.scene.timeline.markers, f.marker) + '　'}
                            {cam?.camera?.focal_mm} mm　{cam?.camera?.aspect}　{litView(f) ? '光影' : '白模'}
                            　v{f.doc.revision}
                          </small>
                        </button>
                      </article>
                    )
                  })}
                </div>
                {!frame && !loading && (
                  <div className="v10-empty">
                    {filtered.length ? (
                      <p>
                        {target === 'unlinked'
                          ? '这份稿件没有唯一的分镜来源。选中一镜，点「AI 渲染」后再核对稿件。'
                          : '先前选中的分镜已不在列表中，点选一张再继续。'}
                      </p>
                    ) : filter === 'lit' ? (
                      <p>当前没有试灯图。回到全部分镜，选一镜讨论用光。</p>
                    ) : (
                      <p>还没有可比较的镜头。可以先从创意卡委托助手，或在 3D 场景里给相机添加分镜。</p>
                    )}
                    <button className="ex-primary" onClick={() => view('ideas')}>
                      回到创意
                    </button>
                  </div>
                )}
                {frame && (
                  <>
                    <div className="v10-info">
                      <strong>{frame.marker.name}</strong>
                      {productionDemo && (
                        <Modes
                          mode={litView(frame) ? 'lit' : 'clay'}
                          change={(mode) => chooseView((p) => ({ ...p, [viewKey(frame)]: mode }))}
                        />
                      )}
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
                          lit={litView(frame)}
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
                    {reading && (
                      <div className="ss-reading">
                        <Exposure sample={reading} />
                        {studioDemo && (
                          <ExposureStudy
                            frame={frame}
                            select={(key) => {
                              bump((x) => x + 1)
                              filterBy('lit')
                              setTarget(key)
                            }}
                          />
                        )}
                      </div>
                    )}
                    <Details frame={frame} />
                    <input
                      className="v10-note"
                      placeholder={
                        studioDemo ? '写下想保留或改变的地方…' : '写下这版想保留或改变的地方，再选择委托'
                      }
                      value={opinion}
                      onChange={(e) => setOpinion(e.target.value)}
                    />
                    {previousNote && !opinion && (
                      <details className="v13-prior-note">
                        <summary>查看此镜 v{previousNote.split('/').at(-1)} 留言</summary>
                        <p>{notes[previousNote]}</p>
                        <button onClick={() => setOpinion(notes[previousNote])}>复制到本版</button>
                      </details>
                    )}
                    {studioDemo ? (
                      <ShotConversation
                        key={viewKey(frame)}
                        canAsk={canAsk}
                        ask={() =>
                          delegate(
                            info +
                              (opinion.trim()
                                ? ''
                                : '围绕这版分镜，先聊你觉得最值得调整的一处。不修改场景。'),
                            undefined,
                            'cosplay-shoot-planning',
                          )
                        }
                      >
                        {sameSequence(frame).length > 1 && (
                          <button onClick={() => compare(frame)}>分镜对照</button>
                        )}
                        <button
                          disabled={!canAsk}
                          onClick={() =>
                            delegate(
                              info + '请检查这镜的构图和实拍限制，保留所有原稿。',
                              undefined,
                              skillFor.review,
                            )
                          }
                        >
                          请助手审镜
                        </button>
                        {frame.doc.scene.objects.some((o) => o.bone_links?.length) && (
                          <button
                            disabled={!canAsk}
                            onClick={() =>
                              delegate(
                                info + '核对这帧的骨骼绑定和握持接触，只做检查。',
                                undefined,
                                'prop-binding',
                              )
                            }
                          >
                            检查握持
                          </button>
                        )}
                        <button
                          disabled={!canAsk}
                          onClick={() =>
                            delegate(
                              info +
                                (visualDemo
                                  ? '先在对话画灯位示意图，等我决定后再试灯。'
                                  : '先讨论用光。对比两种能表达不同动机的方案，等我选择后再改。'),
                              undefined,
                              skillFor.light,
                            )
                          }
                        >
                          讨论光影
                        </button>
                        <button
                          disabled={!canAsk}
                          onClick={() =>
                            delegate(
                              info + '沿用选定姿态与相机，按现场器材试两版不同的光。在同一场景保留原稿。',
                              undefined,
                              skillFor.light,
                            )
                          }
                        >
                          做两版试灯
                        </button>
                        <button
                          className="ss-render"
                          onClick={() => {
                            setTarget(frameKey(frame))
                            lockRender(viewKey(frame))
                            view('render')
                          }}
                        >
                          AI 渲染 <ArrowUpRight />
                        </button>
                      </ShotConversation>
                    ) : (
                      <div className="ex-row v10-actions">
                        {productionDemo && (
                          <button
                            disabled={!canAsk}
                            onClick={() =>
                              delegate(
                                info + '请评审这一镜的构图、动作及现场限制，只读不改。',
                                undefined,
                                skillFor.review,
                              )
                            }
                          >
                            请助手审镜
                          </button>
                        )}
                        {bindingDemo &&
                          (!productionDemo || frame.doc.scene.objects.some((o) => o.bone_links?.length)) && (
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
                          onClick={() =>
                            delegate(
                              info +
                                (roomDemo
                                  ? '在同一场景从此镜派生备选。按意见只改一项，用 compose_shots。保留原镜与其他镜头。'
                                  : '按上述意见修改。请保护原稿，另做一版。'),
                              undefined,
                              productionDemo ? skillFor.compose : undefined,
                            )
                          }
                        >
                          交给助手修改
                        </button>
                        <button
                          disabled={!canAsk}
                          onClick={() =>
                            delegate(
                              info +
                                (visualDemo
                                  ? '按现场条件画布光示意图，说明光线和人物的关系，先不改场景。'
                                  : '先不改场景。围绕这个瞬间讨论两种不同的用光动机。结合现场器材，说明主体和背景如何处理，问我想保留什么。'),
                              undefined,
                              productionDemo ? skillFor.light : undefined,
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
                                (roomDemo
                                  ? '按前面讨论和灯数，在同一场景用 compose_shots 为此镜设计两个试灯备选。保留原姿态、机位、其他镜头和手改。'
                                  : '请依照前面讨论和灯数，自行设计两种明显不同的用光，分别新建空场景，通过 direct_frame 从选中的修订派生两版同构图光影预演。保留原稿，不要重新摆人或换相机。'),
                              undefined,
                              productionDemo ? skillFor.light : undefined,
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
                            lockRender(viewKey(frame))
                            view('render')
                          }}
                        >
                          AI 渲染 <ArrowUpRight />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
            {page === 'render' && (!frame || viewKey(frame) !== renderID) ? (
              <div className="v10-empty">
                <p>来源已更新，请重新核对这一版的结构和光影。</p>
                <button onClick={() => view('frames')}>回到选片台</button>
              </div>
            ) : (
              (page === 'render' || page === 'compare') && (
                <RenderSheet
                  host={
                    generationDemo
                      ? {
                          ...host,
                          open: (node) => {
                            view()
                            host.open(node)
                          },
                        }
                      : host
                  }
                  script={page === 'render' ? renderText : undefined}
                  appearance={looks[renderID] ?? ''}
                  attach={(value) => referenceFor((prev) => ({ ...prev, [renderID]: value }))}
                  frame={page === 'render' ? frame : undefined}
                  ask={delegate}
                  work={work}
                  opinion={opinion}
                  back={() => view('frames')}
                  initialID={historyID}
                  history={() => {
                    openHistory('')
                    view('compare')
                  }}
                />
              )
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
  const sample = atMarker(f.doc, f.marker.id)
  if (!sample || sample.problem) return <p role="alert">{sample?.problem || '机位不可用'}</p>
  const { camera: cam, position } = sample
  const visible = shownIn(sample.frame.objects)
  const os = sample.frame.objects.filter((o) => visible(o.id))
  const props = os.filter((o) => o.kind === 'group' || o.kind === 'model_instance')
  const coords = (v: number[]) => v.map((x) => Number(x.toFixed(2))).join('，')
  return (
    <details className="v10-details">
      <summary>查看实际机位、人物、握点和灯位</summary>
      <p>世界坐标（米），Y=0 为参考平面。白模只用于核对动作与构图，出镜者的服装和头饰需另留空间。</p>
      {cam && (
        <div>
          机位　{coords(position(cam.id))}　·　{cam.camera?.focal_mm} mm
        </div>
      )}
      {props.map((o) => (
        <div key={o.id}>
          {o.name}　{coords(position(o.id))}　{o.pose ? Object.keys(o.pose).length + ' 个姿态关节' : ''}
          {bindingDemo && o.bone_links && <span>　{gripCaption(o.bone_links, f.marker.frame)}</span>}
        </div>
      ))}
      {sample.facts && <LightPlan facts={sample.facts} />}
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
let openedPhotoLink = ""
export function Studio({ children, tools }: { children: ReactNode; tools?: StudioTools }) {
  const room = useRef<Room | null>(null)
  const [shotReturn,sendShot]=useState<ReturnShot>()
  const [pose,openPose]=useState<DocumentHost>()
  const [manual, search] = useState<string>()
  const params=new URLSearchParams(useLocation().search)
  const launched=useRef('')
  const [seedAsset,seedPose]=useState<string>()
  const preferredConversation =
    roomDemo && params.has('review') ? (params.get('conversation') ?? undefined) : undefined
  const [request, set] = useState<{
    text: string
    skill: string
    images?: CanvasNode[]
    scene?: SceneRefDraft
    submit?: boolean
    conversation?: string
  }>()
  return (
    <DocumentExtension.Provider
      value={{
        openPose: photoStudio ? ()=>{seedPose(undefined);openPose(room.current?.host)} : undefined,
        Photography: photoStudio ? Photography : undefined,
        independentShots: version === 'v42',
        shotPreview: version === 'v42' ? async (doc, stage, signal) =>
          (await import('../shootphoto/stripFrames.ts')).composeShotPreview(doc, stage, signal) : undefined,
        shareWorkingFrame: sharedStudio,
        shareViewport: poseViewport,
        tracking: constraintStudio,
        sceneCommands: commandStudio,
        Viewfinder: unifiedStudio ? Viewfinder : undefined,
        ViewSession: unifiedStudio ? EditorCameraSession : undefined,
        pauseCoveredViewport: liveMonitor,
        studioFixtures: fixtureStudio,
        Card: CanvasCard,
        inspiration: inspirationStudio,
        searchSocial: pickerStudio ? () => search(room.current?.host.canvas.id) : undefined,
        collectImage: photographer ? (node) => room.current?.collectImage?.(node) : undefined,
        openProjects: photographer ? () => room.current?.projects?.() : undefined,
        inspectScene: photographer && !photoStudio ? (node) => room.current?.inspect?.(node) : undefined,
        editOnCanvas: studioDemo
          ? (node) => room.current?.study({ ...emptyStudy(), cardNode: node.id })
          : undefined,
        ReplyIssue: studioDemo ? ReplyIssue : undefined,
        Replies: intentStudio ? ReviewReplies : studioDemo ? ReplyBar : undefined,
        Results: roomDemo ? Results : undefined,
        Starters: roomDemo ? Starters : undefined,
        Panel,
        ModelPicker: PropShelf,
        ShotAction: tools?.SceneAction,
        typeKey: planType,
        addMenu: productionDemo ? { label: '拍摄策划', Icon: Clapperboard, title: planTitle } : undefined,
        hideGeneration: !generationDemo,
        DraftPreview: generationDemo ? DraftPreview : undefined,
        preferredModel: photographer ? 'gpt-6.2-sol' : 'deepseek-flash-thinking',
        compactActivity: studioDemo,
        foldActivity: reviewStudio
          ? (blocks) => {
              const done = (tool: string) =>
                blocks.some(
                  (b) => b.type === 'tool' && b.payload.tool_key === tool && b.state === 'succeeded',
                )
              if (done('offer_choices') || done('ask_user')) return '查看选项依据'
              if (done('propose_shots')) return intentStudio ? '查看脚本依据' : '查看方向说明'
              if (done('audition_poses'))
                return done('delegate_task')
                  ? '查看试摆与委托过程'
                  : done('review_frames')
                    ? '试摆与审片过程'
                    : '查看试摆过程'
            }
          : undefined,
        replyDetails: generationDemo
          ? (blocks) => {
              const tools = blocks
                .filter((b) => b.type === 'tool' && b.state === 'succeeded')
                .map((b) => b.payload.tool_key)
              if (reviewStudio && tools.includes('propose_shots'))
                return intentStudio ? '查看助手说明' : '查看方向说明'
              if (
                reviewStudio &&
                (tools.includes('review_frames') ||
                  (tools.includes('audition_poses') && tools.includes('delegate_task'))) &&
                blocks.some((b) => b.type === 'text' && String(b.payload.markdown).length > 120)
              )
                return '查看助手的取舍'
              if (tools.includes('review_generation')) return '查看助手的核对原文'
              if (
                tools.includes('propose_generation') &&
                blocks.some((b) => b.type === 'text' && String(b.payload.markdown).length > 140)
              )
                return '查看方案说明与依据'
            }
          : undefined,
        preferredSkill: studioDemo ? 'cosplay-shoot-planning' : undefined,
        preferredConversation,
        request,
        consume: () => set(undefined),
      }}
    >
      <Ask.Provider
        value={(
          text,
          images,
          skill = productionDemo ? skillFor.idea : 'cover-direction',
          scene,
          submit,
          conversation,
        ) => set({ text, skill, images, scene, submit, conversation })}
      >
        <RoomContext.Provider value={room}>
          <PhotoReturn.Provider value={{value:shotReturn,send:sendShot,launchAsset:(asset,key,host)=>{
            if(launched.current===key)return
            launched.current=key
            seedPose(asset)
            openPose(host)
          }}}>
          <ReviewBridge><Tools.Provider value={tools ?? null}>{children}</Tools.Provider></ReviewBridge>
          </PhotoReturn.Provider>
          {pose&&<Standalone host={pose} asset={seedAsset} close={()=>openPose(undefined)}/>}
          {manual && <Picker key={manual} canvas={manual} close={() => search(undefined)} />}
        </RoomContext.Provider>
      </Ask.Provider>
    </DocumentExtension.Provider>
  )
}
