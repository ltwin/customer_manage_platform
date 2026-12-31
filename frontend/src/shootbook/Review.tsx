import { useEffect } from 'react'
import { listShots } from '../creative-scene/shots/api.ts'
import { liveSourceKey,shotSource,verifySource,photoID } from '../creative-scene/shots/source.ts'
import type {Shot as AlbumShot} from '../creative-scene/shots/address.ts'
import type {SceneDocument} from '../creative-scene/api.ts'
import { LightGuide } from '../shootset/LightGuide.tsx'
import { referenceStudio } from '../shootbinding/version.ts'
import { useId, useRef, useState, type PointerEvent } from 'react'
import { Box, ArrowUpRight, Lock, Unlock, ImagePlus, Trash2, Check } from 'lucide-react'
import { Button, IconButton, Segmented, Field } from '../shootplan/ui/components.tsx'
import { newShot, atMarker, methods, type Shot } from '../shootdemo/data.ts'
import { ModeImage, type TakeView } from '../shootdemo/ShotModes.tsx'
import { LightPlan } from '../shootdemo/LightPlan.tsx'
import { Picture as Reference } from '../shootdemo/Elements.tsx'
import { sourceKey } from '../shootplan/sources.ts'
import { useContext, type ReactNode } from 'react'
import { RoomContext } from '../shootroom/host.ts'
import { exposureLabel, cameraLabel } from '../shootdemo/facts.ts'
import { edition } from '../shootdemo/editions.ts'
import { drawing } from '../shootdemo/draw.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { addReference } from '../shootstudio/characters.ts'
import { shotStudio } from '../shootbinding/version.ts'
import { num, sequence } from './schedule.ts'
import { Picture, Priority, Duration } from './Desk.tsx'
import { photographer, poseStudio } from '../shootbinding/version.ts'
import { Direct } from './Direct.tsx'
import type { Book } from './useBook.ts'
import './review.css'

type Layer = TakeView | 'reference'
const titles: Record<Layer, string> = {
  clay: '结构',
  lit: '试灯',
  still: poseStudio ? '采用图' : '成图',
  reference: '参考',
}
type Mark = NonNullable<Shot['annotations']>[number]
type Mode = 'view' | 'compare' | 'annotate'

export function Review({ b }: { b: Book }) {
  const shots = sequence(b.plan, 'story')
  const s = shots.find((item) => item.id === b.focus)
  if (!s) return <div className="bk-empty">这一镜已移除，请返回分镜板。</div>
  return (
    <div className="bk-review">
      <nav className="bk-rail" aria-label="组照">
        {shots.map((item, i) => (
          <button
            key={item.id}
            disabled={b.busy}
            className="bk-thumb"
            aria-pressed={s === item}
            onClick={() => b.go('review', item.id)}
          >
            <Picture s={item} b={b} />
            <span>
              {num(i)}　{item.name}
            </span>
          </button>
        ))}
      </nav>
      <Stage key={[s.id, s.scene, s.marker, s.adopted, s.still, s.reference].join('/')} s={s} b={b} />
    </div>
  )
}
function Stage({ s, b }: { s: Shot; b: Book }) {
  const { host, board } = b
  const studio = useContext(RoomContext)
  const doc = b.sources[sourceKey(s)]
  const canvasScenes = host.canvas.nodes.flatMap((n) => {
    const id = n.data.document_id
    return id && n.metadata.type_key === 'core.scene' && b.sources[id + '@']
      ? [{ id, title: n.metadata.title || '3D 场景' }]
      : []
  })
  const [selectedScene, chooseScene] = useState('')
  const sceneId = s.scene || selectedScene || canvasScenes[0]?.id || ''
  const main = b.sources[sceneId + '@']
  const live=b.sources[liveSourceKey(s)]
  const [choice, pick] = useState(
    () => new URLSearchParams(location.hash.split('?')[1]).get('candidate') ?? '',
  )
  const [catalog,setCatalog]=useState<AlbumShot[]>([])
  const [candidateDoc,setCandidateDoc]=useState<SceneDocument>()
  useEffect(()=>{
    if(!shotStudio || !sceneId)return
    const c=new AbortController()
    void listShots(sceneId,c.signal).then(v=>{if(!c.signal.aborted)setCatalog(v.items.filter(x=>!x.archived))}).catch(()=>{if(!c.signal.aborted)setCatalog([])})
    return ()=>c.abort()
  },[sceneId,host.canvas])
  useEffect(()=>{
    if(!choice||!photoID(choice))return
    const c=new AbortController()
    void shotSource(sceneId,choice,undefined,c.signal).then(d=>{if(!c.signal.aborted)setCandidateDoc(d)}).catch(()=>{if(!c.signal.aborted)setCandidateDoc(undefined)})
    return ()=>c.abort()
  },[choice,sceneId])
  const active=photoID(choice)?(candidateDoc?.shot_id===choice&&candidateDoc.id===sceneId?candidateDoc:undefined):choice?main:(live??main)
  const [trial, showTrial] = useState<'lit' | 'clay'>('lit')
  const current = atMarker(live, s.marker)
  const original = atMarker(doc, s.marker)
  const target = atMarker(active, choice || s.marker)
  const other = !!choice && !!target
  const src = other ? active : doc
  const candidate = other
    ? {
        ...s,
        scene: sceneId,
        marker: choice,
        adopted: active!.revision,
        facts: target?.facts,
        still: '',
        lit: '',
        clay: '',
      }
    : s
  const facts = candidate.facts ?? (other ? target : original)?.facts
  const latest = active?.scene.timeline.markers.findLast(
    (m) =>
      m.id !== s.marker &&
      m.variant_of === (current?.m.variant_of ?? s.marker) &&
      !doc?.scene.timeline.markers.some((old) => old.id === m.id),
  )
  const changed = current && original && current.signature !== original.signature
  const node = host.canvas.nodes.find((n) => n.data.document_id === sceneId)
  const images = host.canvas.nodes.filter((n) => n.data.content_revision_id && n.content?.kind === 'image')
  const ref = board.refs.find((r) => r.id === s.reference)
  const layers: Layer[] = []
  if (s.still) layers.push('still')
  if (s.lit || s.marker) layers.push('lit')
  if (s.clay || s.marker) layers.push('clay')
  if (ref) layers.push('reference')
  const [layer, setLayer] = useState<Layer>(layers[0] ?? 'reference')
  const [against, compare] = useState<Layer>((choice ? layers[0] : layers[1]) ?? layer)
  const [mode, setMode] = useState<Mode>(choice && layers.length ? 'compare' : 'view')
  const [split, slide] = useState(50)
  const [line, draw] = useState<Mark>()
  const [note, write] = useState('')
  const [ratio, resize] = useState(0)
  const drag = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const marker = useId()
  const aspect = facts?.aspect.split(':').map(Number)
  const ar = ratio || (aspect ? aspect[0] / aspect[1] : 1)
  const shown: Layer = other ? trial : layer
  const source =
    layer === 'reference' ? ref?.source : s[layer] || [s.scene, s.marker, s.adopted, layer].join('/')
  const marks = (s.annotations ?? []).filter((m) => m.source === source)
  const preview = (v: Layer, old = false) =>
    v === 'reference' ? (
      ref && <Reference item={ref} />
    ) : (
      <ModeImage shot={old ? s : candidate} scene={old ? doc : src} mode={v} />
    )
  const options = layers.map((value) => ({ value, label: titles[value] }))
  function point(e: PointerEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
    }
  }
  function annotate() {
    if (!line || !source || !note.trim()) return
    if ((s.annotations ?? []).length >= 32) {
      b.report('每镜最多保留 32 条批注')
      return
    }
    b.change(s, { annotations: [...(s.annotations ?? []), { ...line, source, note: note.trim() }] })
    draw(undefined)
    write('')
  }
  async function adopt() {
    if (!active || !target?.facts || s.protected || b.busy) return
    b.working(true)
    try {
      if (!(await b.flush())) return
      const id = target.m.id
      const clay = await drawing(active, id, 'clay')
      const lit = await drawing(active, id, 'lit')
      if (!lightStatus(lit.renderCapability).ready) throw Error('实时 GI 未就绪，保留原镜。')
      const file = async (blob: Blob, label: string) =>
        (
          await addReference(
            host.canvas.id,
            new File([blob], s.name + ' · ' + label + '.jpg', { type: blob.type }),
          )
        ).id
      if (!(await verifySource(active))) throw Error('场景有更新，请先重看候选。')
      const snapshot = {
        ...newShot(s.name, active.id, id),
        adopted: active!.revision,
        facts: target.facts,
        clay: await file(clay.image, '结构'),
        lit: await file(lit.image, '试灯'),
      }
      host.refresh()
      if (!(await verifySource(active)))
        throw Error('场景更新过，请核对预演后再采用。')
      b.adopt(s, edition(snapshot))
      selectCandidate('')
    } catch (e) {
      b.report((e as Error).message)
    } finally {
      b.working(false)
    }
  }
  const [confirm, setConfirm] = useState(false)
  function selectCandidate(id: string) {
    pick(id)
    setMode(id && layers.length ? 'compare' : 'view')
    compare(id ? layer : (layers.find((l) => l !== layer) ?? layer))
    draw(undefined)
    resize(0)
    setConfirm(false)
    const query = new URLSearchParams(location.hash.split('?')[1])
    if (id) query.set('candidate', id)
    else query.delete('candidate')
    location.replace(location.href.split('?')[0] + '?' + query.toString())
  }
  const stageOptions: { value: Mode; label: string }[] = [{ value: 'view', label: '单图' }]
  if (layers.length > 1 || (other && layers.length)) stageOptions.push({ value: 'compare', label: '对比' })
  if (!other && layers.length) stageOptions.push({ value: 'annotate', label: '批注' })
  return (
    <>
      <section className="bk-stage">
        <div className="bk-layer">
          <Segmented
            label="查看"
            size="sm"
            value={mode}
            options={stageOptions}
            onChange={(v) => {
              setMode(v)
              draw(undefined)
            }}
          />
          {other && (
            <Segmented
              label="候选画面"
              size="sm"
              value={trial}
              options={[
                { value: 'clay', label: '结构' },
                { value: 'lit', label: '试灯' },
              ]}
              onChange={showTrial}
            />
          )}
          {!other && layers.length > 1 && (
            <Segmented
              label="画面层"
              size="sm"
              value={layer}
              options={options}
              onChange={(l) => {
                if (against === l) compare(layer)
                setLayer(l)
                resize(0)
                draw(undefined)
              }}
            />
          )}
          {mode === 'compare' && (
            <select aria-label="对照画面" value={against} onChange={(e) => compare(e.target.value as Layer)}>
              {options
                .filter((o) => other || o.value !== layer)
                .map((o) => (
                  <option key={o.value} value={o.value}>
                    对照 · {o.label}
                  </option>
                ))}
            </select>
          )}
        </div>
        <div className="bk-mat">
          {layers.length || other ? (
            <div
              className="bk-slide"
              style={{ aspectRatio: ar, width: 'min(100cqw, calc(100cqh * ' + ar + '))' }}
            >
              <div
                className="bk-photo"
                key={shown + choice}
                onLoadCapture={(e) => {
                  if (e.target instanceof HTMLImageElement && e.target.naturalHeight)
                    resize(e.target.naturalWidth / e.target.naturalHeight)
                }}
              >
                {preview(shown)}
              </div>
              {mode === 'compare' && (
                <>
                  <div className="bk-photo bk-overlay" style={{ clipPath: 'inset(0 0 0 ' + split + '%)' }}>
                    {preview(against, true)}
                  </div>
                  <div className="bk-divider" style={{ left: split + '%' }}>
                    <span>‹　›</span>
                  </div>
                  <input
                    type="range"
                    className="bk-slider"
                    aria-label="滑动对比"
                    value={split}
                    onChange={(e) => slide(+e.target.value)}
                  />
                </>
              )}
              {mode === 'annotate' && (
                <svg
                  className="bk-arrows"
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId)
                    drag.current = true
                    const p = point(e)
                    draw({ ...p, toX: p.x, toY: p.y, source: source ?? '', note: '' })
                  }}
                  onPointerMove={(e) => {
                    if (!drag.current) return
                    const p = point(e)
                    draw((old) => old && { ...old, toX: p.x, toY: p.y })
                  }}
                  onPointerCancel={() => {
                    drag.current = false
                  }}
                  onPointerUp={() => {
                    drag.current = false
                  }}
                >
                  <defs>
                    <marker id={marker} markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                      <path d="M0 0 L6 3 L0 6" fill="none" stroke="currentColor" />
                    </marker>
                  </defs>
                  {[...marks, ...(line ? [line] : [])].map((a, i) => (
                    <g key={i}>
                      <line
                        stroke="currentColor"
                        strokeWidth="3"
                        x1={a.x * 100 + '%'}
                        y1={a.y * 100 + '%'}
                        x2={a.toX * 100 + '%'}
                        y2={a.toY * 100 + '%'}
                        markerEnd={'url(#' + marker + ')'}
                      />
                      <circle cx={a.x * 100 + '%'} cy={a.y * 100 + '%'} r="11" fill="currentColor" />
                      <text x={a.x * 100 + '%'} y={a.y * 100 + '%'} dy="4" textAnchor="middle" fill="black">
                        {i + 1}
                      </text>
                    </g>
                  ))}
                </svg>
              )}
            </div>
          ) : (
            <Button onClick={() => input.current?.click()}>添加参考图</Button>
          )}
        </div>
        {mode === 'annotate' ? (
          <form
            className="bk-note"
            onSubmit={(e) => {
              e.preventDefault()
              annotate()
            }}
          >
            <input
              className="sp-input"
              aria-label="批注意图"
              maxLength={300}
              value={note}
              placeholder={line ? '写下你想调整的地方' : '在图上拖出箭头，标出视线、动势或光向'}
              onChange={(e) => write(e.target.value)}
            />
            <Button disabled={!line || !note.trim()} type="submit">
              保存批注
            </Button>
          </form>
        ) : (
          <div className="bk-readout">
            {mode === 'compare' && (other ? '候选' : titles[shown]) + '  /  ' + titles[against] + '　'}
            {facts && cameraLabel(facts)}
          </div>
        )}
        {main && (
          <div className="bk-layer">
            {!s.scene && canvasScenes.length > 1 && (
              <select
                aria-label="画布场景"
                value={sceneId}
                onChange={(e) => {
                  chooseScene(e.target.value)
                  selectCandidate('')
                }}
              >
                {canvasScenes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="场景候选"
              value={choice}
              disabled={b.busy}
              onChange={(e) => selectCandidate(e.target.value)}
            >
              <option value="">{s.scene ? '策划采用版' : '从场景选择分镜'}</option>
              {catalog.filter(c=>c.id!==s.marker||changed).map(c=><option key={c.id} value={c.id} disabled={c.missing}>
                {c.id===s.marker?'手改新版 · ':''}{c.title} · {c.aspect}
              </option>)}
              {main.scene.timeline.markers
                .filter((m) => m.id !== s.marker || changed)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id === s.marker ? '手改新版 · ' : ''}
                    {m.name} · {m.frame}f
                  </option>
                ))}
            </select>
            {other && (
              <Button
                disabled={b.busy || s.protected || !target?.facts}
                variant="primary"
                icon={<Check size={14} />}
                onClick={() => {
                  if (s.still && !confirm) setConfirm(true)
                  else void adopt()
                }}
              >
                {b.busy
                  ? '固定预演中…'
                  : confirm
                    ? poseStudio
                      ? '替换原采用图'
                      : '替换原成图，使用预演'
                    : '用这一版'}
              </Button>
            )}
            {!other && changed && <Button onClick={() => selectCandidate(s.marker)}>对照手改版</Button>}
            {!other && latest && <Button onClick={() => selectCandidate(latest.id)}>看新备选</Button>}
            {node && (target || !s.scene) && (
              <Button
                disabled={b.busy}
                icon={<Box size={14} />}
                onClick={async () => {
                  if (await b.flush()) {
                    if (photographer && target) studio.current?.inspect?.(node, target.m.id)
                    else host.open(node, target?.m.id)
                  }
                }}
              >
                {photographer && target ? '调整分镜' : '3D 调整'}
              </Button>
            )}
          </div>
        )}
      </section>
      <aside className="bk-side">
        <div className="bk-line">
          <input
            className="sp-input"
            aria-label="镜头名"
            value={s.name}
            onChange={(e) => b.change(s, { name: e.target.value }, true)}
          />
          <IconButton
            label={s.protected ? '解锁' : '锁定采用版和助手修改'}
            onClick={() => b.change(s, { protected: !s.protected })}
          >
            {s.protected ? <Lock size={15} /> : <Unlock size={15} />}
          </IconButton>
        </div>
        {other ? (
          <div className="bk-warn">正在比较候选。右侧口令与制作笔记仍属于原镜。</div>
        ) : (
          !photographer && <Direct b={b} shot={s} />
        )}
        {s.performer && <div className="bk-warn">{s.performer}</div>}
        {!!marks.length && (
          <div className="bk-marks">
            {marks.map((a, i) => (
              <div key={i}>
                <p>
                  {i + 1}　{a.note}
                </p>
                <div className="bk-line">
                  <Button size="sm" onClick={() => b.change(s, { cue: a.note })}>
                    用作口令
                  </Button>
                  <IconButton
                    label="移除批注"
                    onClick={() => b.change(s, { annotations: s.annotations?.filter((m) => m !== a) })}
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              </div>
            ))}
          </div>
        )}
        <Field label="动作口令">
          <textarea
            className="sp-input"
            rows={2}
            value={s.cue}
            onChange={(e) => b.change(s, { cue: e.target.value }, true)}
          />
        </Field>
        <div className="bk-pair">
          <Priority b={b} s={s} />
          <Duration b={b} s={s} />
        </div>
        {photographer && (
          <>
            {facts && (
              <div className="pc-lens">
                <strong>{facts.mm} mm</strong>　{facts.aspect}　机高 {facts.camera[1].toFixed(2)} m
                <small>{exposureLabel(facts) ? '预演 · ' + exposureLabel(facts) : '曝光需现场测定'}</small>
              </div>
            )}
            <Field label="现场参数计划">
              <input
                aria-label="现场参数计划"
                className="sp-input"
                placeholder="焦距、光圈、快门、ISO"
                maxLength={120}
                value={s.settings ?? ''}
                onChange={(e) => b.change(s, { settings: e.target.value }, true)}
              />
            </Field>
            <Field label="用光">
              <textarea
                className="sp-input"
                rows={2}
                placeholder="方向、灯具与附件"
                value={s.light}
                onChange={(e) => b.change(s, { light: e.target.value }, true)}
              />
            </Field>
          </>
        )}
        {facts && !!facts.lamps.length && <LightPlan facts={facts} compact />}
        {referenceStudio && !facts?.lamps?.length && <LightGuide light={s.light} />}
        <Fold title="参考图与拍摄方式">
          <input
            ref={input}
            type="file"
            accept="image/jpeg,image/webp,image/png"
            hidden
            onChange={(e) => void b.upload([...(e.target.files ?? [])], s)}
          />
          <Button icon={<ImagePlus size={14} />} onClick={() => input.current?.click()}>
            {ref ? '换参考图' : '添加参考图'}
          </Button>
          {!!images.length && (
            <select
              className="sp-input"
              aria-label="从画布选择参考"
              value=""
              onChange={(e) => {
                const n = images.find((item) => item.id === e.target.value)
                const id = n?.data.content_revision_id
                if (!id || !n) return
                const found = board.refs.find((item) => item.source === id)
                const next = found ?? {
                  id: crypto.randomUUID(),
                  label: '构图',
                  note: n.metadata.title || '',
                  source: id,
                }
                b.submit({
                  ...b.plan,
                  board: { ...board, refs: found ? board.refs : [...board.refs, next] },
                  shots: b.plan.shots.map((item) =>
                    item.id === s.id ? { ...item, reference: next.id } : item,
                  ),
                })
              }}
            >
              <option value="">从画布选择参考</option>
              {images.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.metadata.title || '画布图片'}
                </option>
              ))}
            </select>
          )}
          <Field label="制作方式">
            <select
              className="sp-input"
              value={s.method}
              onChange={(e) => b.change(s, { method: e.target.value })}
            >
              {methods.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </Field>
        </Fold>
        <Fold title="构图、实物与后期">
          {photographer &&
            (['place', 'outfit'] as const).map((k) => (
              <Field key={k} label={k === 'place' ? '地点' : '服装'}>
                <input
                  aria-label={k === 'place' ? '地点' : '服装'}
                  className="sp-input"
                  value={s[k] ?? ''}
                  onChange={(e) => b.change(s, { [k]: e.target.value }, true)}
                />
              </Field>
            ))}
          {(
            [
              ['framing', '构图意图'],
              ['light', '用光'],
              ['practical', '现场实物'],
              ['composite', '合成目标'],
              ['need', '补拍素材'],
            ] as const
          ).map(([key, label]) =>
            photographer && key === 'light' ? null : (
              <Field key={key} label={label}>
                <textarea
                  rows={3}
                  className="sp-input"
                  value={s[key] ?? ''}
                  onChange={(e) => b.change(s, { [key]: e.target.value }, true)}
                />
              </Field>
            ),
          )}
        </Fold>
        <Button
          variant="ghost"
          disabled={s.protected || b.busy}
          icon={<ArrowUpRight size={14} />}
          onClick={() => b.remove(s)}
        >
          移出策划
        </Button>
      </aside>
    </>
  )
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  if (!photographer) return <>{children}</>
  return (
    <details className="pc-fold">
      <summary>{title}</summary>
      {children}
    </details>
  )
}
