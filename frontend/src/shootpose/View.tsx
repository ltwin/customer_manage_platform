import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as Pointer,
} from 'react'
import {
  Camera,
  Eye,
  RotateCcw,
  CircleHelp,
  PanelsTopLeft,
  Frame,
  Grid3X3,
  Minus,
  Orbit,
  PanelLeft,
  PanelRight,
  Plus,
  Scan,
  ScanFace,
  SunMedium,
  TriangleAlert,
  Undo2,
  Redo2,
  X,
} from 'lucide-react'
import { Crosshair } from 'lucide-react'
import { artStudio, bindingDemo } from '../shootbinding/version.ts'
import { gripStats, dragJoint } from '../shootbinding/grip.ts'
import { MathUtils, Vector3 } from 'three'
import { aspectOf } from '../creative-scene/cameraOptics.ts'
import { type Edit, type Handle, handles, move, reframe } from './adjust.ts'
import { type Take, type Lens, camera, checkFrame } from './frame.ts'
import { type EditKey, sameLens } from './history.ts'
import { v, xyz } from './body.ts'
import { Studio, prepareStudio } from './studio.ts'
import { Review } from './Review.tsx'
import { Photo } from './Library.tsx'
import type { Asset } from '../creative-canvas/editor/api.ts'

type Drag = {
  x: number
  y: number
  id: number
  original: Take
  lens: Lens
  handle?: Handle
  pan: boolean
  key: symbol
}
type Viewpoint = { asset: Take; shooting: boolean; orbit?: Lens; linked?: Lens }
const limit = MathUtils.clamp
const turn = (angle: number) => MathUtils.euclideanModulo(angle + 180, 360) - 180
function zoom(lens: Lens, k: number) {
  return { ...lens, distance: limit(lens.distance * k, 0.35, 28) }
}
type ViewProps = Edit & {
  scenery?: import('../creative-scene/api.ts').SceneObject[]
  strip?: React.ReactNode
  editJoints: boolean
  toggleJoints: () => void
  handle: Handle
  setHandle: (h: Handle) => void
  undo: () => void
  redo: () => void
  original: Take
  canReset: boolean
  canResetLens: boolean
  resetTake: () => void
  resetLens: () => void
  before: boolean
  after: boolean
  name: string
  reference?: Asset
  dismiss: () => void
  focus: () => void
  hideLeft: boolean
  hideRight: boolean
  left: () => void
  right: () => void
}
export function View({
  rig,
  take,
  change,
  editJoints,
  toggleJoints,
  handle,
  setHandle,
  undo,
  redo,
  original,
  canReset,
  canResetLens,
  resetTake,
  resetLens,
  before,
  after,
  name,
  reference,
  dismiss,
  focus,
  hideLeft,
  hideRight,
  left,
  right,
  strip,
  scenery,
}: ViewProps) {
  const mount = useRef<HTMLDivElement>(null),
    device = useRef<Studio | null>(null)
  const [size, resize] = useState([1, 1])
  const [ink, silhouette] = useState(false)
  const [contacts, mark] = useState(bindingDemo)
  const [thirds, lines] = useState(false)
  const [error, fail] = useState('')
  const [redraw, retry] = useState(0)
  const [help, show] = useState(false)
  const drag = useRef<Drag | undefined>(undefined)
  const [dragging, start] = useState(false)
  const [big, enlarge] = useState(false)
  const [inspecting, inspect] = useState(false)
  // The inspector, Review, Save and canvas export always consume the real
  // take. Only the main viewport and the joint unprojection use this orbit.
  const [view, setView] = useState<Viewpoint>({ asset: original, shooting: false })
  const shooting = view.asset === original && view.shooting
  const orbit = view.asset === original && (shooting || view.linked === take.lens) ? view.orbit : undefined
  // A viewpoint owns the angle and position only. Switching back after
  // a focal-length or sensor change must never reintroduce old optics.
  const lens = useMemo(() => {
    if (shooting || !orbit) return take.lens
    const { yaw, elevation, roll, target, distance } = orbit
    return { ...take.lens, yaw, elevation, roll, target, distance }
  }, [shooting, orbit, take.lens])
  const looking = !shooting && !sameLens(lens, take.lens)
  const visible = useMemo(() => (lens === take.lens ? take : { ...take, lens }), [take, lens])
  const switchView = (mode: boolean) => {
    if (mode !== shooting) setView({ asset: original, shooting: mode, orbit, linked: take.lens })
    else if (looking) setView({ asset: original, shooting: false })
  }
  const navigate = (next: Lens, key?: EditKey) => {
    if (shooting) change({ ...take, lens: next }, key)
    else setView({ asset: original, shooting: false, orbit: next, linked: take.lens })
  }
  const reset = (all: boolean) => {
    setView({ asset: original, shooting })
    if (all) resetTake()
    else resetLens()
  }
  const wheelZoom = useEffectEvent((e: WheelEvent) => {
    if (drag.current) return
    navigate(zoom(lens, Math.exp(limit(e.deltaY * (e.deltaMode ? 16 : 1) * 0.0015, -0.4, 0.4))), 'zoom')
  })
  useLayoutEffect(() => {
    const host = mount.current!
    const observer = new ResizeObserver(([e]) => {
      // Opening the native library temporarily hides the rehearsal. Preserve
      // the last rendered frame and dimensions while it has no layout box.
      const { width, height } = e.contentRect
      if (width > 0 && height > 0) resize([width, height])
    })
    observer.observe(host)
    function wheel(e: WheelEvent) {
      e.preventDefault()
      wheelZoom(e)
    }
    host.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      host.removeEventListener('wheel', wheel)
    }
  }, [])
  const aspect = aspectOf(lens.aspect)
  const height = Math.max(1, Math.floor(Math.min(size[1], size[0] / aspect)))
  const width = Math.max(1, Math.round(height * aspect))
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const c = canvas.current!
    const lost = (e: Event) => {
      e.preventDefault()
      fail('显卡连接中断，请等待恢复后重试')
    }
    c.addEventListener('webglcontextlost', lost)
    try {
      device.current = new Studio(c)
    } catch {
      fail('无法创建 3D 视口，请检查浏览器硬件加速。')
    }
    return () => {
      c.removeEventListener('webglcontextlost', lost)
      device.current?.dispose()
      device.current = null
    }
  }, [redraw])
  useLayoutEffect(() => {
    const dpr = window.devicePixelRatio || 1
    const job = requestAnimationFrame(() => {
      if (!device.current) return
      try {
        device.current.draw(
          rig,
          visible,
          Math.round(width * dpr),
          Math.round(height * dpr),
          ink ? 'ink' : 'studio',
          scenery,
        )
        fail('')
      } catch (e) {
        fail((e as Error).message)
      }
    })
    return () => cancelAnimationFrame(job)
  }, [rig, visible, width, height, ink, redraw, scenery])
  const begin = (e: Pointer<HTMLDivElement>, key?: Handle) => {
    if (drag.current || e.button > 2) return
    e.preventDefault()
    e.stopPropagation()
    mount.current?.focus({ preventScroll: true })
    mount.current?.setPointerCapture(e.pointerId)
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      original: take,
      lens,
      handle: key,
      pan: e.button !== 0 || e.shiftKey,
      key: Symbol('drag'),
    }
    if (key) setHandle(key)
    start(true)
  }
  const travel = (e: Pointer) => {
    const d = drag.current
    if (!d || e.pointerId !== d.id) return
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y
    const t = d.original,
      lens = d.lens
    if (d.handle || d.pan) {
      const c = camera(lens)
      rig.set(t.pose)
      const centre = d.handle ? rig.point(d.handle) : v(lens.target)
      const z = centre.clone().project(c).z
      const offset = new Vector3((2 * dx) / width, (-2 * dy) / height, z)
        .unproject(c)
        .sub(new Vector3(0, 0, z).unproject(c))
      if (d.handle) change((bindingDemo ? dragJoint : move)(rig, t, d.handle, centre.add(offset)), d.key)
      else navigate({ ...lens, target: xyz(centre.sub(offset)) }, d.key)
    } else
      navigate(
        {
          ...lens,
          yaw: turn(lens.yaw - 0.32 * dx),
          elevation: limit(lens.elevation + dy * 0.28, -85, 85),
        },
        d.key,
      )
  }
  const end = (e: Pointer) => {
    if (e.pointerId === drag.current?.id) {
      drag.current = undefined
      start(false)
    }
  }
  const warnings = useMemo(() => checkFrame(rig, take), [rig, take])
  const points = useMemo(
    () => (bindingDemo ? take.gear.flatMap((g) => gripStats(rig, take, g)) : []),
    [rig, take],
  )
  const cameraAt = camera(lens)
  const xy = (p: Vector3) => {
    const q = p.clone().project(cameraAt)
    return { x: ((q.x + 1) * width) / 2, y: ((1 - q.y) * height) / 2, visible: Math.abs(q.z) <= 1 }
  }
  const shot = take.lens
  const shotHeight = camera(shot).position.y
  if (editJoints) rig.set(take.pose)
  return (
    <main className="pr-center">
      <div className="pr-row pr-viewbar">
        <button
          className="pr-icon"
          aria-pressed={!hideLeft}
          title={scenery ? '切换分镜栏' : '切换资产栏'}
          aria-label={scenery ? '切换分镜栏' : '切换资产栏'}
          onClick={left}
        >
          <PanelLeft />
        </button>
        <span className="pr-divider" />
        <button
          className="pr-icon"
          title="撤销（Ctrl / ⌘ Z）"
          aria-label="撤销"
          aria-keyshortcuts="Control+Z Meta+Z"
          disabled={!before}
          onClick={undo}
        >
          <Undo2 />
        </button>
        <button
          className="pr-icon"
          title="重做（Ctrl / ⌘ Shift Z）"
          aria-label="重做"
          aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
          disabled={!after}
          onClick={redo}
        >
          <Redo2 />
        </button>
        <button
          className="pr-reset"
          aria-label="一键还原"
          title={scenery ? '还原本镜所有手调' : '一键还原当前资产的姿态、道具、机位和用光'}
          disabled={!canReset}
          onClick={() => reset(true)}
        >
          <RotateCcw />
          <span>一键还原</span>
        </button>
        <span className="pr-divider" />
        <div className="pr-row pr-modes">
          <button aria-pressed={!ink} onClick={() => silhouette(false)}>
            <SunMedium />
            白模
          </button>
          <button aria-pressed={ink} onClick={() => silhouette(true)}>
            <ScanFace />
            剪影
          </button>
        </div>
        <div className="pr-grow" />
        <button
          className="pr-icon"
          title="三分线"
          aria-label="三分线"
          aria-pressed={thirds}
          onClick={() => lines(!thirds)}
        >
          <Grid3X3 />
        </button>
        <button
          className="pr-icon"
          title={shooting ? '全身入画 · 调整机位' : '全身入画 · 仅调整观察视角'}
          aria-label={artStudio ? (shooting ? '全身入画并调整机位' : '仅观察全身') : '全身入画'}
          onClick={() => navigate(reframe(rig, visible).lens)}
        >
          <Scan />
        </button>
        <button className="pr-icon" title="专注取景" aria-label="专注取景" onClick={focus}>
          <Frame />
        </button>
        <button
          className="pr-icon"
          aria-pressed={!hideRight}
          title="切换调整栏"
          aria-label="切换调整栏"
          onClick={right}
        >
          <PanelRight />
        </button>
      </div>
      <div className="pr-stage">
        <div className="pr-row pr-meta">
          <strong title={name}>{name}</strong>
          <div className="pr-row pr-view-mode" role="group" aria-label="视口模式">
            <button
              aria-pressed={!shooting}
              onClick={() => switchView(false)}
              title={looking ? '回到拍摄角度，继续自由观察' : '旋转、平移和缩放只改变观察角度'}
            >
              {looking ? <RotateCcw /> : <Eye />}
              自由观察
            </button>
            <button
              aria-pressed={shooting}
              onClick={() => switchView(true)}
              title="从拍摄机位取景，拖动会修改机位"
            >
              <Camera />
              机位视角
            </button>
          </div>
        </div>
        <div
          ref={mount}
          tabIndex={-1}
          className={'pr-mat' + (dragging ? ' dragging' : '') + (shooting ? ' shooting' : '')}
          onPointerDown={(e) => begin(e)}
          onPointerMove={travel}
          onLostPointerCapture={end}
          onPointerUp={end}
          onPointerCancel={end}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="pr-sheet" style={{ width, height }}>
            <canvas aria-label="3D 分镜预演" ref={canvas} />
            {thirds && <div className="pr-thirds" />}
            {contacts && !!points.length && !ink && (
              <svg aria-label="握点检查" className="gr-points" viewBox={'0 0 ' + width + ' ' + height}>
                {points.map(({ actual, socket, error }, index) => {
                  const p = xy(actual),
                    q = xy(socket),
                    gap = error > 0.003
                  return (
                    p.visible &&
                    q.visible && (
                      <g key={index} stroke={gap ? '#df562f' : '#167665'} strokeWidth={2} fill="white">
                        {gap && <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} strokeDasharray="4 3" />}
                        <circle cx={q.x} cy={q.y} r={6.5} />
                        <circle
                          cx={p.x}
                          cy={p.y}
                          r={4}
                          fill={gap ? '#df562f' : '#167665'}
                          stroke="white"
                          strokeWidth={1}
                        />
                      </g>
                    )
                  )
                })}
              </svg>
            )}
            {!error &&
              editJoints &&
              (Object.keys(handles) as Handle[]).map((k) => {
                const p = rig.point(k).project(cameraAt)
                return Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) < 1.03 ? (
                  <div
                    key={k}
                    title={'拖动' + handles[k]}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setHandle(k)
                    }}
                    aria-label={'拖动' + handles[k]}
                    aria-pressed={handle === k}
                    className="pr-target"
                    style={{ left: (p.x + 1) * 50 + '%', top: (1 - p.y) * 50 + '%' }}
                    onPointerDown={(e) => begin(e, k)}
                  />
                ) : null
              })}
          </div>
        </div>
        {error && (
          <div className="pr-stub pr-err" role="alert">
            {error}
            <button
              onClick={() =>
                void prepareStudio().then(
                  () => retry((n) => n + 1),
                  () => fail('绘图设备尚未恢复，请稍后重试'),
                )
              }
            >
              重试
            </button>
          </div>
        )}
        {reference && (
          <section className={'pr-pin' + (big ? ' big' : '')}>
            <header className="pr-row">
              <strong>{reference.title}</strong>
              <button className="pr-icon" aria-label="移除参考" onClick={dismiss}>
                <X />
              </button>
            </header>
            <button onClick={() => enlarge(!big)} aria-label="缩放参考">
              <Photo asset={reference} large />
            </button>
          </section>
        )}
        <div className="pr-row pr-status">
          <span
            className="pr-row pr-camera-info"
            title={`拍摄机位 · ${shot.aspect} · ${shot.mm} mm · 高 ${shotHeight.toFixed(2)} m · 视距 ${shot.distance.toFixed(2)} m`}
          >
            <Camera />
            <span>
              {shot.aspect}　{shot.mm.toFixed(0)} mm
            </span>
            <span className="pr-measure">
              高 {shotHeight.toFixed(2)} m　·　视距 {shot.distance.toFixed(2)} m
            </span>
          </span>
          <div className="pr-row pr-zoom">
            {looking && (
              <button
                className="pr-adopt-view"
                title="采用当前角度，继续自由观察。可撤销"
                onClick={() => {
                  change({ ...take, lens })
                  setView({ asset: original, shooting: false })
                }}
              >
                设为机位
              </button>
            )}
            <button
              className="pr-rewind"
              disabled={!canResetLens}
              title="还原初始机位，保留动作、道具和用光"
              onClick={() => reset(false)}
            >
              <RotateCcw />
              还原机位
            </button>
            <button
              aria-label="拉远"
              title={shooting ? '拉远机位' : '拉远观察视角'}
              onClick={() => navigate(zoom(lens, 1.12))}
            >
              <Minus />
            </button>
            <button
              aria-label="拉近"
              title={shooting ? '拉近机位' : '拉近观察视角'}
              onClick={() => navigate(zoom(lens, 1 / 1.12))}
            >
              <Plus />
            </button>
          </div>
        </div>
      </div>
      <footer className="pr-row pr-hints">
        <button title="在画面上拖动手脚与骨盆" onClick={toggleJoints} aria-pressed={editJoints}>
          <Orbit />
          {editJoints ? '收起关节' : '拖动关节'}
        </button>
        <button
          onClick={() => inspect(true)}
          aria-label="多角度检查"
          title="同时查看机位、正面、侧面和背面"
          disabled={!!error}
        >
          <PanelsTopLeft /> 多角度
        </button>
        {bindingDemo && (
          <button
            className="gr-mark"
            title="实心为挂点，空心为目标，橙色虚线表示未贴合"
            aria-pressed={contacts}
            onClick={() => mark(!contacts)}
          >
            <Crosshair />
            握点
          </button>
        )}
        <span className={shooting ? 'pr-live' : ''}>
          {editJoints ? '拖圆点调关节　·　' : ''}
          {shooting
            ? '拖动空白处调整机位'
            : looking
              ? '仅在观察，保存时使用拍摄机位'
              : '拖动空白处观察，不改变机位'}
        </span>
        <div className="pr-grow" />
        {warnings.length > 0 && (
          <button className="pr-alert" onClick={() => show(!help)} title={warnings.join('、')}>
            <TriangleAlert />
            {warnings.length}
          </button>
        )}
        <button className="pr-icon" title="操作提示" aria-label="操作提示" onClick={() => show(!help)}>
          <CircleHelp />
        </button>
      </footer>
      {strip}
      {inspecting && device.current && (
        <Review
          studio={device.current}
          rig={rig}
          take={take}
          visible={visible}
          ink={ink}
          close={() => inspect(false)}
        />
      )}
      {help && (
        <div className="pr-help">
          <div className="pr-row">
            <strong>取景提示</strong>
            <span className="pr-grow" />
            <button aria-label="关闭提示" className="pr-icon" onClick={() => show(false)}>
              <X />
            </button>
          </div>
          {warnings.map((w, i) => (
            <p key={i} className="pr-alert">
              {w}
            </p>
          ))}
          <p>
            自由观察时，拖动空白处环绕，按 Shift
            或用右键拖动平移，滚轮推拉。再点「自由观察」回到拍摄角度。拖关节点可从侧面调整手脚的前后位置。
          </p>
          <p>
            「机位视角」下拖动会修改构图。「设为机位」可以采用观察角度。收藏和加入画布始终使用拍摄机位，取景提示也按它计算。
          </p>
          <p>
            Ctrl / ⌘ Z 撤销一次编辑，按住 Shift 重做。试姿时按 Esc
            取消。「一键还原」恢复初始状态，「还原机位」只恢复构图，两者都可撤销。
          </p>
          <p>草稿保存在本机当前画布。加入画布会另建独立 3D 场景，从已保存的分镜收藏可以跨项目取用。</p>
        </div>
      )}
    </main>
  )
}
