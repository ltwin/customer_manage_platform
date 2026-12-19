import { useMemo, useRef, useState, useLayoutEffect } from 'react'
import {
  Check,
  Download,
  ImagePlus,
  Lightbulb,
  Paintbrush,
  RotateCcw,
  Sparkles,
  Sun,
  Undo2,
} from 'lucide-react'
import { isLit, type Entry } from '../document.ts'
import { activeRig } from '../proxy/geometry.ts'
import { LightingLink, NormalMix, SourceRow, SurfaceLink } from './SourceControls.tsx'
import type { CompositionTools } from '../useComposition.ts'
import { Adjust, Tile } from './Controls.tsx'
import { currentMap } from './useSubjectJobs.ts'
import { axisSummary, recommendedAxes, type Axes } from './orientation.ts'
import { GroupLinks, Solo, CheckLights } from '../LightControls.tsx'
import { editMask, editSubject, withNormal } from './tools.ts'
import { normalInput } from './normal.ts'
import type { NormalSource } from './types.ts'
import { newCanvas } from '../../shotImages.ts'

function MapJob({ c }: { c: CompositionTools }) {
  const jobs = c.jobs!,
    id = c.active!.id,
    e = c.entry!,
    task = jobs.tasks[id]
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const target = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (task?.status === 'ready' || task?.status === 'candidate')
      target.current?.scrollIntoView({ block: 'nearest' })
  }, [task?.status])
  const candidate = task?.candidate
  const fresh = task && currentMap(task, e)
  const axes = task?.axes ?? recommendedAxes(candidate?.map.orientation)
  function adjustAxes(next: Axes) {
    if (!candidate) return
    jobs.setAxes(id, next)
    if (c.reviewing)
      c.setReview({
        base: c.doc,
        label: '法线候选',
        document: { ...c.doc, entries: { ...c.doc.entries, [id]: withNormal(e, candidate.map, next) } },
      })
  }
  const cancel = () => {
    jobs.clear(id)
    c.end()
  }
  const adopt = () => {
    if (!candidate || !fresh || c.locked(id)) return
    c.patch([id], (entry) => withNormal(entry, candidate.map, axes), '采用主体法线')
    cancel()
  }
  const test = () => {
    if (!candidate || !fresh || c.reviewing) return c.end()
    c.show()
    c.setReview({
      base: c.doc,
      label: '法线候选',
      document: { ...c.doc, entries: { ...c.doc.entries, [id]: withNormal(e, candidate.map, axes) } },
    })
  }
  if (!task)
    return (
      <>
        <div className="cx-row cx-equal sx-options">
          <input
            hidden
            type="file"
            aria-label="选择法线贴图"
            ref={input}
            accept="image/png,image/jpeg,image/webp"
            onChange={(ev) => {
              const file = ev.target.files?.[0]
              ev.target.value = ''
              if (file) void jobs.execute(id, e, file)
            }}
          />
          <button onClick={() => input.current?.click()}>
            <ImagePlus />
            导入法线
          </button>
          <button
            onClick={() => {
              try {
                jobs.prepare(id, e)
              } catch (err) {
                setError(err instanceof Error ? err.message : '无法准备裁片')
              }
            }}
          >
            <Sparkles />
            NB3 法线
          </button>
        </div>
        {error && <small role="alert">{error}</small>}
      </>
    )
  if (task.status === 'running')
    return (
      <div className="sx-job">
        <span className="sx-running" role="status">
          {task.message}
        </span>
        {task.id && <button onClick={() => jobs.pause(id)}>暂停查询</button>}
        <small>可以切换物件或回 2D，结果保留为候选。</small>
      </div>
    )
  if (task.status === 'paused' || task.status === 'error')
    return (
      <div className="sx-job">
        <small role="alert">{task.message}</small>
        <div className="cx-row cx-equal">
          <button onClick={cancel}>移除记录</button>
          {task.id && <button onClick={() => void jobs.execute(id, e)}>恢复查询</button>}
        </div>
      </div>
    )
  const send = task.request?.input
  return (
    <div ref={target} className="sx-job" role="region" aria-label={candidate ? '法线候选' : '法线发送预览'}>
      <strong>{candidate ? '法线候选 · ' + candidate.map.label : 'NB3 · 1K · 1 张'}</strong>
      {candidate && (
        <small>{c.reviewing ? '仅在试看中，尚未采用。' : '尚未采用。采用后启用贴图，保留灯光设置。'}</small>
      )}
      {candidate ? (
        <>
          <div className="sx-pair">
            <div className="sx-box">
              <Tile label="发送时的主体" pixels={task.image.pixels} />
              <span>原图</span>
            </div>
            <div className="sx-box">
              <Tile label="法线候选预览" pixels={candidate.map.pixels} />
              <span>RGB 法线</span>
            </div>
          </div>
          <p>
            {candidate.stats.flat
              ? '起伏很小，请检查是否为平面数据。'
              : '对照轮廓与光向。仅使用 RGB 数据，保留原图与蒙版。'}
          </p>
          <div className="ml-calibration">
            <strong>方向检查</strong>
            <span>{axisSummary(candidate.map.orientation)}</span>
            <div className="cx-row cx-equal">
              <button aria-pressed={axes.flipX} onClick={() => adjustAxes({ ...axes, flipX: !axes.flipX })}>
                翻转 X
              </button>
              <button aria-pressed={axes.flipY} onClick={() => adjustAxes({ ...axes, flipY: !axes.flipY })}>
                翻转 Y
              </button>
            </div>
            <div className="cx-row cx-equal">
              <button onClick={() => adjustAxes({ flipX: false, flipY: false })}>原始方向</button>
              <button onClick={() => adjustAxes(recommendedAxes(candidate.map.orientation))}>使用建议</button>
            </div>
            <small>明确反向时已预选翻转。试看对比受光，下载保留原始通道。</small>
          </div>
          <button className="sx-download" onClick={() => download(candidate.map.pixels, c.active!.name)}>
            <Download />
            保存候选图
          </button>
        </>
      ) : (
        send && (
          <>
            <div className="sx-pair">
              <div className="sx-box">
                <img src={send.baseImageDataUrl} alt="主体裁片" />
                <span>发送裁片</span>
              </div>
              <div className="sx-box">
                <img src={send.maskImageDataUrl} alt="主体硬蒙版" />
                <span>白色估计</span>
              </div>
            </div>
            <p>仅发送上面两张图及法线指令到 RunningHub。按服务计费，金额未知。结果需手动采用。</p>
          </>
        )
      )}
      {!fresh && <small role="alert">素材、蒙版或贴图已改变。已保留旧候选，无法直接覆盖新版。</small>}
      <div className="cx-row cx-equal">
        <button onClick={cancel}>取消</button>
        {candidate && (
          <button disabled={!fresh} aria-pressed={!!c.reviewing} onClick={test}>
            {c.reviewing ? '看原版' : '试看'}
          </button>
        )}
        {candidate ? (
          <button disabled={!fresh} className="sx-commit" onClick={adopt}>
            <Check />
            采用法线
          </button>
        ) : (
          <button disabled={!fresh} className="sx-commit" onClick={() => void jobs.execute(id, e)}>
            确认生成法线
          </button>
        )}
      </div>
    </div>
  )
}

function download(pixels: HTMLCanvasElement, name: string) {
  pixels.toBlob((blob) => {
    if (!blob) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = name + '-normal.png'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  })
}

function preview(entry: Entry) {
  const image = entry.image!
  const src = normalInput(entry)
  if (!src) return
  const b = image.bounds
  const scale = Math.min(1, 512 / Math.max(b.width, b.height))
  const w = Math.max(1, Math.round(scale * b.width)),
    h = Math.max(1, Math.round(scale * b.height))
  const c = newCanvas(w, h),
    ctx = c.getContext('2d')!
  ctx.fillStyle = '#8080ff'
  ctx.fillRect(0, 0, w, h)
  const map = entry.subject?.normal === 'map' ? entry.subject.map : undefined
  const old = map?.bounds ?? b
  ctx.drawImage(
    src,
    ((old.x - b.x) * w) / b.width,
    ((old.y - b.y) * h) / b.height,
    (old.width * w) / b.width,
    (old.height * h) / b.height,
  )
  return c
}
export function LightPanel({ c }: { c: CompositionTools }) {
  const id = c.active!.id,
    e = c.entry!,
    s = e.subject,
    image = e.image!
  const emitters = c.emitters
  const linked = emitters.filter((l) => isLit(e, l.id))
  const [maskId, setMaskId] = useState('')
  const maskLamp = emitters.find((l) => l.id === maskId)
  const masked = maskLamp ? s?.lampMasks?.[maskLamp.id] : s?.exclude
  const visible = e.flags.visible || (image.aligned && e.flags.block)
  const change = (light: string, params: { lit?: boolean; weight?: number }) =>
    c.subjectTool(
      { name: 'set_light', args: { subject: id, light, ...params } },
      '关联主体受光',
      params.weight !== undefined ? 'weight:' + light : undefined,
    )
  const setOcclusion = (occlusion: number) =>
    c.subjectTool(
      { name: 'set_normals', args: { subject: id, source: s?.normal ?? 'flat', occlusion } },
      '调整体积遮光',
      'selfOcclusion',
    )
  const muted = s?.muted ?? false
  return (
    <>
      <div className="cx-row sx-title">
        <strong>
          <Lightbulb />
          场景受光
        </strong>
        <button
          aria-pressed={muted}
          disabled={!linked.length}
          onClick={() => c.patch([id], (old) => editSubject(old, { muted: !muted }), '切换原光')}
        >
          <Undo2 />
          {muted ? '恢复补光' : '保留原光'}
        </button>
      </div>
      {!visible ? (
        <p className="sx-warning">此元素没有入镜。独立素材需开启入镜，原位素材可只开启遮挡。</p>
      ) : !emitters.length ? (
        <p>在下方「灯光」里添加场景灯。</p>
      ) : !linked.length ? (
        <p>已保留实拍光。勾选灯光即可试灯。</p>
      ) : muted ? (
        <p className="sx-warning">补光已暂停，灯光关联和强度仍保留。</p>
      ) : image.aligned && !e.flags.visible ? (
        <p>只回传新增补光，原位保留底图。</p>
      ) : null}
      <SurfaceLink c={c} />
      <CheckLights c={c} />
      <small>点眼睛独看一盏灯。临时预览不会限制回传。</small>
      <GroupLinks c={c} ids={[id]} />
      <div className="sx-lamps">
        {emitters.map((l) => {
          const on = isLit(e, l.id)
          return (
            <div className="sx-lamp" key={l.id}>
              <Solo c={c} id={l.id} label={l.name} />
              <label className="cx-check">
                <input
                  type="checkbox"
                  aria-label={l.name + ' · 受光'}
                  checked={on}
                  onChange={() => change(l.id, { lit: !on })}
                />
                <i style={{ background: l.spec.color }} />
                <span title={l.name}>
                  {l.name}
                  {s?.lampMasks?.[l.id]?.length ? ' · 已保护' : ''}
                </span>
              </label>
              {on && (
                <label>
                  <input
                    type="range"
                    aria-label={l.name + ' · 受光强度'}
                    min="0"
                    max="400"
                    value={Math.round((s?.weights?.[l.id] ?? 1) * 100)}
                    onChange={(ev) => change(l.id, { weight: +ev.target.value / 100 })}
                  />
                  <output>{Math.round((s?.weights?.[l.id] ?? 1) * 100)}%</output>
                </label>
              )}
            </div>
          )
        })}
      </div>
      <Adjust
        label="补光强度"
        max={400}
        value={s?.gain ?? 1}
        change={(gain) =>
          c.subjectTool({ name: 'set_gain', args: { subject: id, gain } }, '调整主体补光', 'gain')
        }
      />
      <label className="cx-select ml-choice">
        保护范围
        <select
          aria-label="补光保护范围"
          disabled={c.draw === 'shade' || c.draw === 'unshade'}
          value={maskLamp?.id ?? ''}
          onChange={(ev) => setMaskId(ev.target.value)}
        >
          <option value="">全部补光</option>
          {emitters.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
              {isLit(e, l.id) ? '' : ' · 未关联'}
            </option>
          ))}
        </select>
      </label>
      <div className="cx-row cx-equal">
        <button
          disabled={!linked.length || (!!maskLamp && !isLit(e, maskLamp.id))}
          onClick={() => c.protectLight(maskLamp?.id)}
        >
          <Paintbrush />
          保护原光
        </button>
        <button
          disabled={!masked?.length}
          onClick={() => c.patch([id], (old) => editMask(old, maskLamp?.id), '清除局部补光保护')}
        >
          <RotateCcw />
          清除保护
        </button>
      </div>
      {activeRig(e) ? (
        <button className="sx-related" onClick={() => c.openSubject('mesh')}>
          模型代理<span>自身遮光 {Math.round(s!.rig!.occlusion * 100)}%</span> ›
        </button>
      ) : (
        <div className="ml-group">
          <label className="cx-check">
            <input
              type="checkbox"
              checked={!!s?.selfOcclusion}
              onChange={(ev) => setOcclusion(ev.target.checked ? 0.65 : 0)}
            />
            体积辅助受光
          </label>
          {!!s?.selfOcclusion && (
            <Adjust label="自身遮光" value={s.selfOcclusion} min={1} change={setOcclusion} />
          )}
          <small>
            {s?.shape ? '使用拟合体积' : '开启后按轮廓估算体积'}，只衰减被自身遮挡的新增光。外投影单独控制。
          </small>
        </div>
      )}
    </>
  )
}

export function MapPanel({ c }: { c: CompositionTools }) {
  const id = c.active!.id,
    e = c.entry!,
    s = e.subject,
    image = e.image!,
    normal = s?.normal ?? 'flat'
  const input = useMemo(() => preview(e), [e])
  function setNormal(
    source: NormalSource,
    params: { relief?: number; flipX?: boolean; flipY?: boolean } = {},
  ) {
    c.subjectTool(
      { name: 'set_normals', args: { subject: id, source, ...params } },
      '调整受光法线',
      params.relief !== undefined ? 'relief' : undefined,
    )
  }
  const task = c.jobs?.tasks[id]
  if (task) return <MapJob key={id} c={c} />
  return (
    <>
      {s?.map && <SourceRow c={c} source="normal" detail />}
      <LightingLink c={c} />
      <div className="cx-row sx-title">
        <strong>表面法线</strong>
        {s?.map && (
          <button title="保存原始法线 PNG" onClick={() => download(s.map!.pixels, c.active!.name)}>
            <Download />
            保存
          </button>
        )}
      </div>
      <div className="cx-segment sx-tabs" aria-label="法线来源">
        <button aria-pressed={normal === 'flat'} onClick={() => setNormal('flat')}>
          平面
        </button>
        <button aria-pressed={normal === 'silhouette'} onClick={() => setNormal('silhouette')}>
          轮廓估算
        </button>
        {s?.map && (
          <button aria-pressed={normal === 'map'} onClick={() => setNormal('map')}>
            {s.map.kind === 'nb3' ? 'NB3' : '已导入'}
          </button>
        )}
      </div>
      <NormalMix c={c} />
      <MapJob key={id} c={c} />
      {input && (
        <div className="sx-readout">
          <Tile label="当前受光法线" pixels={input} clip={image.pixels} />
          <div>
            <strong>{normal === 'map' ? s!.map!.label : '本机轮廓估计'}</strong>
            <small>R 向右 · G 向上 · B 朝镜头</small>
            <div className="cx-row">
              <button aria-pressed={!!s?.flipX} onClick={() => setNormal(normal, { flipX: !s?.flipX })}>
                翻转 X
              </button>
              <button aria-pressed={!!s?.flipY} onClick={() => setNormal(normal, { flipY: !s?.flipY })}>
                翻转 Y
              </button>
            </div>
          </div>
        </div>
      )}
      {input && (
        <Adjust
          label="法线起伏"
          max={300}
          value={s?.relief ?? 1}
          change={(relief) => setNormal(normal, { relief })}
        />
      )}
      {normal === 'map' && s?.map && (
        <div className="ml-calibration">
          <span>{axisSummary(s.map.orientation)}</span>
          <div className="cx-row cx-equal">
            <button onClick={() => setNormal('map', { flipX: false, flipY: false })}>原始方向</button>
            <button onClick={() => setNormal('map', recommendedAxes(s.map?.orientation))}>使用建议</button>
          </div>
        </div>
      )}
      <p>
        <Sun /> 仅改变新增补光。法线按图像局部方向随元素转动，换灯无需重新生成。
      </p>
    </>
  )
}
