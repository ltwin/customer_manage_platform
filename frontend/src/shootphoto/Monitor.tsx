import { CompositionHandle } from '../creative-scene/rig/TrackGuide.tsx'
import { trackSubject } from './trackSubject.ts'
import { poseViewport } from '../shootbinding/version.ts'
import { ExposureScope, type Inspection } from './ExposureScope.tsx'
import { useMemo } from 'react'
import { isFlash, withinSync } from '../creative-scene/fixtures/flash.ts'
import { ev100 } from '../creative-scene/world/exposure.ts'
import { lightView, type LightView } from './lightView.ts'
import { Choice } from '../shootpose/Choice.tsx'
import { modes, preference, remember } from './previewBudget.ts'
import { pauseStrip } from './stripFrames.ts'
import { liveMonitor, fixtureStudio } from '../shootbinding/version.ts'
import { LiveCamera, type LivePicture } from './LiveCamera.tsx'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { CameraStrip, Histogram } from './Metering.tsx'
import { StudioContext } from './session.ts'
import { useState, useEffect, useRef, useContext } from 'react'
import { Grid3X3, Contrast, ArrowLeftRight, ChartNoAxesColumn, Camera } from 'lucide-react'
import type { SceneDocument } from '../creative-scene/api.ts'
import { drawing } from '../shootdemo/draw.ts'
import { lightStatus } from '../shootstudio/light.ts'

// Only one outstanding GI render per monitor. After a drag, schedule the last
// value. An earlier frame stays visible and labelled until its replacement arrives.
export type LastImage = { doc: SceneDocument; url: string; status: ReturnType<typeof lightStatus> }
export function Monitor({
  doc: source,
  swap,
  hold,
  moving,
  saved,
  comparing,
  main,
}: {
  doc: SceneDocument
  moving?: boolean
  saved?: boolean
  comparing?: boolean
  main?: boolean
  swap?: () => void
  hold?: React.RefObject<LastImage | undefined>
}) {
  const camera = source.scene.objects.find(
    (o) => o.id === source.scene.timeline.markers[0].camera_object_id,
  )?.camera
  const photo = camera?.exposure_mode === 'photo'
  const station = useContext(StudioContext)
  const tracker = main && !comparing && station?.tab==='camera' ? trackSubject(station) : undefined
  const view = main && photo && !comparing && station ? station.meter.view : 'mixed'
  const doc = useMemo(() => lightView(source, view), [source, view])
  const proof = main && liveMonitor ? station?.proof : undefined
  useEffect(() => {
    proof?.pause(!!moving)
    return () => proof?.pause(false)
  }, [moving, proof])
  const memory = main ? station?.memory : undefined
  const [hist, histogram] = useState(memory?.histogram ?? false)
  const lens = doc.scene.objects.find((o) => o.id === doc.scene.timeline.markers[0].camera_object_id)?.camera
  const [grid, lines] = useState(memory?.composition ?? false),
    [inspection, inspect] = useState<Inspection>('normal')
  const grey = inspection === 'mono'
  const scope = photo && (inspection === 'color' || inspection === 'spot' || inspection === 'warning')
  useEffect(() => {
    if (memory) {
      memory.histogram = hist
      memory.composition = grid
    }
  }, [memory, hist, grid])
  const [result, set] = useState<LastImage>()
  const [error, fail] = useState(''),
    [attempt, retry] = useState(0)
  const [mode, choose] = useState(preference)
  const direct = !!main && liveMonitor
  const [picture, complete] = useState<LivePicture>()
  const pending = useRef(Promise.resolve())
  useEffect(() => {
    if (direct) return
    let live = true
    const timer = setTimeout(() => {
      pending.current = pending.current.then(async () => {
        if (!live) return
        fail('')
        try {
          const r = await drawing(
            doc,
            doc.scene.timeline.markers[0].id,
            'lit',
            crypto.randomUUID(),
            !!lens?.depth_of_field,
            () => live,
          )
          if (live) set({ doc, url: URL.createObjectURL(r.image), status: lightStatus(r.renderCapability) })
        } catch (e) {
          if (live) fail((e as Error).message)
        }
      })
    }, 180)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [doc, attempt, lens?.depth_of_field, direct])
  useEffect(() => {
    if (hold) {
      if (result) {
        if (hold.current && hold.current !== result) URL.revokeObjectURL(hold.current.url)
        hold.current = result
      } else if (hold.current) set(hold.current)
    } else
      return () => {
        if (result) URL.revokeObjectURL(result.url)
      }
  }, [result, hold])
  const marker = doc.scene.timeline.markers[0]
  const index = main ? (station?.b.doc.scene.timeline.markers.findIndex((m) => m.id === marker.id) ?? -1) : -1
  const output = direct ? picture : result
  const busy = output?.doc !== doc || !!moving
  const strip = direct && fixtureStudio ? station?.b.doc : undefined
  useEffect(() => {
    if (!strip) return
    pauseStrip(strip, !!comparing || (busy && !error))
    return () => pauseStrip(strip, true)
  }, [strip, busy, error, comparing])
  const instant = !direct && main && !!station && busy && !error
  const format =
    (direct || instant
      ? lens?.aspect
      : result?.doc.scene.objects.find((o) => o.id === result.doc.scene.timeline.markers[0].camera_object_id)
          ?.camera?.aspect) ??
    lens?.aspect ??
    '3:2'
  const [w, h] = format.split(':').map(Number)
  const aspect = w / h
  const { sky, ambient } = doc.scene.environment
  const visible = shownIn(doc.scene.objects)
  const beyond =
    photo &&
    !withinSync(camera.shutter_s ?? 1 / 160) &&
    source.scene.objects.some((o) => o.light?.intensity && isFlash(o.light.fixture) && visible(o.id))
  const unlit =
    sky.kind === 'color' &&
    sky.color === '#000000' &&
    ambient.intensity === 0 &&
    !doc.scene.objects.some((o) => o.light && o.light.intensity !== 0 && visible(o.id))
  return (
    <section className="ph-monitor" aria-label="摄影机取景" aria-busy={busy && !error}>
      <div className="ph-line">
        <b title={main ? marker.name : undefined}>
          <Camera />
          {main ? <span className="ex-camera-name">摄影机</span> : '机位预览'}
          {index >= 0 ? ' ' + String(index + 1).padStart(2, '0') : ''}
        </b>
        <span className="ph-fill" />
        {photo && main && !comparing && (
          <select
            className="ph-light-view"
            aria-label="预览光源"
            value={view}
            data-active={view !== 'mixed'}
            title="只改变监看，拍下时使用完整布光"
            onChange={(e) => station?.meter.preview(e.target.value as LightView)}
          >
            <option value="mixed">综合</option>
            <option value="ambient">环境光</option>
            <option value="pulse">闪光灯</option>
          </select>
        )}
        <button title="直方图" aria-label="直方图" aria-pressed={hist} onClick={() => histogram(!hist)}>
          <ChartNoAxesColumn />
        </button>
        {photo && main ? (
          <label className="ex-selector" data-active={inspection !== 'normal'} title="画面检查">
            <Contrast />
            <select
              aria-label="画面检查"
              value={inspection}
              onChange={(e) => inspect(e.target.value as Inspection)}
            >
              <option value="normal">正常预览</option>
              <option value="mono">黑白检查</option>
              <option value="warning">明暗警告</option>
              <option value="color">假色</option>
              <option value="spot">点读 RGB</option>
            </select>
          </label>
        ) : (
          <button
            title="黑白检查"
            aria-label="黑白检查"
            aria-pressed={grey}
            onClick={() => inspect(grey ? 'normal' : 'mono')}
          >
            <Contrast />
          </button>
        )}
        <button title="构图线" aria-label="构图线" aria-pressed={grid} onClick={() => lines(!grid)}>
          <Grid3X3 />
        </button>
        {swap && (
          <button
            title={poseViewport ? '交换视口 (Shift T)' : '交换视口'}
            aria-label="交换视口"
            onClick={swap}
          >
            <ArrowLeftRight />
          </button>
        )}
      </div>
      {main && <CameraStrip />}
      <div className="ph-screen" onDoubleClick={swap}>
        {(main || result) && (
          <div
            className="ph-film"
            style={{
              aspectRatio: aspect,
              width: 'min(100cqw, calc(100cqh * ' + aspect + '))',
              height: 'auto',
            }}
          >
            {direct && !error && (
              <div style={{ position: 'absolute', inset: 0, filter: grey ? 'grayscale(1)' : '' }}>
                <LiveCamera
                  stage={station?.memory.viewport?.stage}
                  token={source}
                  mode={mode}
                  key={attempt}
                  doc={doc}
                  moving={!!moving}
                  proofDoc={saved && view === 'mixed' ? strip : undefined}
                  histogram={hist}
                  scope={scope}
                  fail={fail}
                  complete={complete}
                />
              </div>
            )}
            {main && !direct && (
              <canvas
                aria-label="构图预览"
                ref={station?.fast}
                hidden={!instant}
                style={{ filter: grey ? 'grayscale(1)' : '' }}
              />
            )}
            {result && !instant && (
              <img src={result.url} alt="拍摄预览" style={{ filter: grey ? 'grayscale(1)' : '' }} />
            )}
            {direct && !busy && scope && picture?.pixels && (
              <ExposureScope pixels={picture.pixels} mode={inspection} />
            )}
            {grid && <div className="pr-thirds" />}
            {tracker && <CompositionHandle edit={tracker}/>}
          </div>
        )}
        {hist && direct && !busy && picture?.histogram && <Histogram path={picture.histogram} />}
        {hist && result && !busy && <Histogram url={result.url} />}
        {error && (
          <button
            className="ph-alert"
            onClick={() => {
              fail('')
              complete(undefined)
              retry(attempt + 1)
            }}
          >
            {error} · 重试
          </button>
        )}
      </div>
      <div
        className="ph-line ph-spec"
        data-ready={!busy && output?.status.full}
        title={output?.status.detail}
      >
        <span>
          {error
            ? '未完成'
            : direct && busy
              ? moving
                ? '实时预览'
                : '正在细化'
              : instant
                ? '构图预览 · GI 计算中'
                : busy
                  ? result
                    ? '上一帧 · 更新中'
                    : '正在取景…'
                  : output?.status.label}
        </span>
        <span className="ph-fill" />
        {direct && (
          <span className="ph-quality" title="监看性能">
            <Choice
              name="监看性能"
              value={mode}
              options={modes}
              change={(value) => {
                remember(value)
                choose(value)
                complete(undefined)
              }}
            />
          </span>
        )}
        {main && beyond ? (
          <span className="ph-alert" title="假定机身普通同步上限为 1/200 秒，未模拟 HSS 和遮幅">
            超出 1/200 · 仅示意
          </span>
        ) : main && view !== 'mixed' ? (
          <span>仅监看 · 不写入</span>
        ) : main && unlit && !busy && !error ? (
          <span className="ph-alert">环境光与灯具均已关闭</span>
        ) : (
          main && (
            <span title="对焦与构图">
              {photo
                ? 'EV₁₀₀ ' +
                  ev100(camera.f_stop ?? 5.6, camera.shutter_s ?? 1 / 160, camera.iso ?? 100).toFixed(1)
                : lens?.depth_of_field
                  ? '景深 · ' + Number(tracker?.owner.camera?.focus ?? lens?.focus ?? 0).toFixed(2) + ' m'
                  : 'EV ' +
                    (doc.scene.render.exposure_ev > 0 ? '+' : '') +
                    doc.scene.render.exposure_ev.toFixed(1)}
            </span>
          )
        )}
        {!main && lens?.aspect}
      </div>
    </section>
  )
}
