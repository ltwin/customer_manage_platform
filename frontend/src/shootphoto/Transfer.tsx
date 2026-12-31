import { listShots, shotOperation } from '../creative-scene/shots/api.ts'
import { poseTransfer } from '../creative-scene/shots/poseTransfer.ts'
import { sceneKey, fromDocument, type Shot } from '../creative-scene/shots/address.ts'
import { shotStudio } from '../shootbinding/version.ts'
import { sharedStudio } from '../shootbinding/version.ts'
import { groupedSite } from './sites.ts'
import { useEffect, useMemo, useState, useRef } from 'react'
import type { DocumentHost } from '../creative-canvas/editor/documentExtension.ts'
import { readScene, type SceneDocument, type EvaluatedScene } from '../creative-scene/api.ts'
import { evaluateChannelsAt } from '../creative-scene/timeline/evaluate.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { summaryOf } from '../creative-scene/models/catalog.ts'
import { createScene } from '../shootpose/bridge.ts'
import { commit } from '../shootcamera/session.ts'
import { stages } from '../shootdirector/briefing.ts'
import { retarget } from '../shootpose/retarget.ts'
import { syncGrip } from '../shootbinding/grip.ts'
import { type Base, type Draft, enter, capture, actorType, materialize, freeze } from './scene.ts'
import { grounds } from './grounds.ts'
import { Monitor } from './Monitor.tsx'
import { Meter } from '../shootpose/Inspector.tsx'

export type Quick = { host: DocumentHost; asset?: string; key: string; finish: () => void }
type TransferProps = {
  quick: Quick
  b: Base
  edit: Draft
  name: string
  state: EvaluatedScene
  close: () => void
}
export function Transfer({ quick, b, edit, name, state, close }: TransferProps) {
  const { host } = quick
  const nodes = host.canvas.nodes.filter((n) => n.metadata.type_key === 'core.scene' && n.data.document_id)
  const [existing, mode] = useState(false),
    [site, place] = useState('empty')
  const [picked, pick] = useState(nodes[0]?.id ?? '')
  const node = nodes.find((n) => n.id === picked)
  const docID = existing ? node?.data.document_id : undefined
  const [album, changeAlbum] = useState<Shot[]>([])
  const [origin, setOrigin] = useState('')
  const [target, load] = useState<SceneDocument>()
  const [who, cast] = useState(''),
    [withGear, carry] = useState(true),
    [relative, reframe] = useState(true),
    [lights, illuminate] = useState(true)
  const [marker, cut] = useState('')
  const [dest, open] = useState<Base>()
  const [message, fail] = useState(''),
    [busy, wait] = useState(false)
  const [title, rename] = useState(name.trim() || '新分镜')
  const [zoom, adjust] = useState(1)
  const pending = useRef<ReturnType<typeof createScene> | undefined>(undefined)
  const submitting = useRef(false)
  const pendingShot = useRef<ReturnType<typeof shotOperation> | undefined>(undefined)
  const doc = target?.id === docID && (target?.shot_id ?? '') === origin ? target : undefined
  const source = useMemo(
    () =>
      doc?.shot_id && doc.shot_frame
        ? { id: 'view:' + doc.shot_frame.camera_object_id, frame: doc.shot_frame.frame }
        : (doc?.scene.timeline.markers.find((m) => m.id === marker) ?? doc?.scene.timeline.markers.at(-1)),
    [doc, marker],
  )
  useEffect(() => {
    setOrigin('')
    changeAlbum([])
  }, [docID])
  useEffect(() => {
    let live = true
    if (docID)
      void (async () => {
        if (!shotStudio) return readScene(docID)
        const data = await listShots(docID)
        const items = data.items.filter((s) => !s.archived && !s.missing)
        if (live) changeAlbum(items)
        const current = items.find((s) => s.id === origin)
        if (origin && !current) throw Error('所选分镜已移除')
        return readScene(sceneKey(docID, current))
      })().then(
        (d) => {
          if (live) load(d)
        },
        (e) => {
          if (live) fail(e.message)
        },
      )
    return () => {
      live = false
    }
  }, [docID, origin])
  const raw = doc && evaluateChannelsAt(doc.scene, source?.frame ?? 0)
  const visible = shownIn(raw?.objects ?? [])
  const people =
    raw?.objects.filter((o) => actorType(o) || summaryOf(doc?.models ?? {}, o.model)?.rig?.humanoid) ?? []
  const ready = people.filter((o) => actorType(o) && !o.locked && visible(o.id))
  const actor = who || (ready.length === 1 ? ready[0].id : !ready.length ? 'new' : '')
  useEffect(() => {
    let live = true
    if (doc && actor)
      void enter(
        doc,
        source?.frame ?? 0,
        source?.id,
        actor,
        actor === 'new' ? edit.take.body : undefined,
      ).then(
        (next) => {
          if (live) open(next)
        },
        (e) => {
          if (live) fail(e.message)
        },
      )
    return () => {
      live = false
    }
  }, [doc, actor, source, edit.take.body])
  const active =
    dest &&
    doc === dest.doc &&
    actor === (dest.added ? 'new' : dest.actor.id) &&
    (!source || source.id === dest.shot.id || doc?.shot_id === dest.shot.id)
      ? dest
      : undefined
  const preview = useMemo(() => {
    try {
      if (!existing) {
        const shape = sharedStudio ? groupedSite(site) : grounds(site)
        const included = withGear
          ? state
          : materialize(b, { ...edit, take: { ...edit.take, gear: [], seat: undefined } })
        const objects = [...included.objects.filter((o) => lights || !o.light), ...shape]
        const scene = { ...included, objects }
        return { view: freeze(b, scene), state: scene }
      }
      if (!active) return
      const now = active.initial
      const take = retarget(b.rig, active.rig, edit.take)
      const lens = relative ? take.lens : now.take.lens
      const next = syncGrip(
        active.rig,
        {
          ...take,
          ...(!withGear ? { gear: now.take.gear, seat: undefined } : {}),
          lens: { ...lens, distance: lens.distance * zoom },
        },
        b.rig.id !== active.rig.id && withGear,
      )
      const scene = materialize(active, { ...now, take: next })
      return { view: freeze(active, scene), state: scene }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [existing, b, edit, state, lights, withGear, site, active, relative, zoom])
  const add = async () => {
    if (!preview?.state || submitting.current || !title.trim()) return
    submitting.current = true
    wait(true)
    fail('')
    try {
      let n = node,
        markerID: string
      if (!existing) {
        const scene = preview.state
        pending.current ??= createScene(host.canvas.id, title, {
          objects: scene.objects.map((o, order) => ({ ...o, order })),
          cameraID: b.shot.camera_object_id,
          ...(shotStudio ? { markers: [] } : {}),
          environment: scene.environment,
          render: scene.render,
        })
        n = await pending.current()
        const fresh = await readScene(n.data.document_id!)
        if (shotStudio) {
          const cam = fresh.scene.objects.find((o) => !!o.camera)
          if (!cam) throw Error('未找到取景机位')
          pendingShot.current ??= shotOperation(fresh.id, {
            action: 'capture',
            catalog_revision: (await listShots(fresh.id)).revision,
            source: fromDocument(fresh),
            camera_object_id: cam.id,
            title,
            frame: 0,
          })
          markerID = (await pendingShot.current()).shot_id!
        } else markerID = fresh.scene.timeline.markers[0].id
      } else if (shotStudio) {
        if (!active || !n) throw Error('请重新选择目标场景')
        const d = active.doc,
          frame = active.shot.frame
        const take = poseTransfer(
          d.scene,
          active.recorded,
          preview.state,
          active.shot.camera_object_id,
          frame,
        )
        pendingShot.current ??= shotOperation(d.id, {
          action: 'capture',
          catalog_revision: (await listShots(d.id)).revision,
          source: fromDocument(d),
          title,
          ...take,
        })
        markerID = (await pendingShot.current()).shot_id!
      } else {
        if (!active || !n) throw Error('请重新选择目标场景')
        const result = capture(active, preview.state, title)
        const saved = await commit(host.canvas.id, {
          origin: active.doc,
          operations: result.ops,
          markers: [result.marker],
        })
        markerID = result.marker.id
        if (!saved.scene.timeline.markers.some((m) => m.id === markerID))
          throw Error('未能确认分镜，请重新读取场景。')
      }
      host.refresh([n.id])
      quick.finish()
      host.open(n, markerID)
    } catch (e) {
      if ((e as { status?: number }).status && (e as { status: number }).status < 500)
        pendingShot.current = undefined
      fail((e as Error).message)
    } finally {
      wait(false)
      submitting.current = false
    }
  }
  const clear = () => {
    pendingShot.current = undefined
    fail('')
    cast('')
    open(undefined)
    adjust(1)
  }
  return (
    <div className="ph-guard">
      <div className="ph-transfer">
        {preview?.view ? (
          <Monitor key={preview.view.id} doc={preview.view} />
        ) : (
          <div className="ph-empty">
            {preview?.error || (existing && !actor ? '选择要套用的角色' : '正在读取场景…')}
          </div>
        )}
        <div className="ph-post">
          <h2>应用到场景</h2>
          <fieldset disabled={busy || !!pending.current || !!pendingShot.current}>
            <div className="ph-line ph-switch">
              <button
                aria-pressed={!existing}
                onClick={() => {
                  mode(false)
                  clear()
                }}
              >
                新建场景
              </button>
              <button
                aria-pressed={existing}
                disabled={!nodes.length}
                title={!nodes.length ? '画布中还没有 3D 场景' : undefined}
                onClick={() => {
                  mode(true)
                  clear()
                }}
              >
                已有场景
              </button>
            </div>
            <label>
              分镜名称
              <input
                aria-label="分镜名称"
                value={title}
                maxLength={42}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            {!existing ? (
              <>
                <label>
                  场地预设
                  <select value={site} onChange={(e) => place(e.target.value)} aria-label="场地预设">
                    <option value="empty">空场景</option>
                    {stages
                      .filter((o) => o.group !== '自定义')
                      .map((o) => (
                        <option key={o.key} value={o.key}>
                          {o.group} · {o.title}　{o.note}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  <input type="checkbox" checked={lights} onChange={(e) => illuminate(e.target.checked)} />
                  导入预演灯光
                </label>
              </>
            ) : (
              <>
                <label>
                  画布场景
                  <select
                    aria-label="画布场景"
                    value={picked}
                    onChange={(e) => {
                      clear()
                      cut('')
                      pick(e.target.value)
                    }}
                  >
                    {nodes.map((n) => (
                      <option value={n.id} key={n.id}>
                        {n.metadata.title}
                      </option>
                    ))}
                  </select>
                </label>
                {doc && (
                  <>
                    {shotStudio && album.length > 0 && (
                      <label>
                        来源现场
                        <select
                          value={origin}
                          onChange={(e) => {
                            clear()
                            cut('')
                            setOrigin(e.target.value)
                          }}
                        >
                          <option value="">主世界</option>
                          {album.map((s) => (
                            <option value={s.id} key={s.id}>
                              {s.title}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {source && !doc.shot_id && (
                      <label>
                        沿用场地与站位
                        <select
                          aria-label="沿用场地与站位"
                          value={source.id}
                          onChange={(e) => {
                            clear()
                            cut(e.target.value)
                          }}
                        >
                          {doc.scene.timeline.markers.map((m, i) => (
                            <option key={m.id} value={m.id}>
                              {i + 1} · {m.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label>
                      目标人物
                      <select
                        aria-label="目标人物"
                        value={actor}
                        onChange={(e) => {
                          clear()
                          cast(e.target.value)
                        }}
                      >
                        {!actor && <option value="">请选择人物</option>}
                        {people.map((o, i) => (
                          <option key={o.id} disabled={!ready.includes(o)} value={o.id}>
                            {i + 1} · {o.name}
                            {!actorType(o)
                              ? ' · 需通用模式'
                              : o.locked
                                ? ' · 已锁定'
                                : !visible(o.id)
                                  ? ' · 已隐藏'
                                  : ''}
                          </option>
                        ))}
                        <option value="new">新增当前素体</option>
                      </select>
                    </label>
                    <div className="ph-line ph-switch">
                      <button
                        aria-pressed={relative}
                        onClick={() => {
                          reframe(true)
                          adjust(1)
                        }}
                      >
                        沿用预演构图
                      </button>
                      <button
                        aria-pressed={!relative}
                        disabled={shotStudio ? !raw?.objects.some((o) => o.camera) : !source}
                        onClick={() => {
                          reframe(false)
                          adjust(1)
                        }}
                      >
                        保留现场机位
                      </button>
                    </div>
                    {relative && (
                      <Meter
                        name="调整退距"
                        value={zoom}
                        min={0.5}
                        max={2}
                        step={0.01}
                        unit="×"
                        onChange={adjust}
                      />
                    )}
                    <p>
                      {shotStudio
                        ? '另拍一镜，保留来源现场的位置与灯光。'
                        : '保留原场景灯光。新增独立摄影机和第 ' +
                          (doc.scene.timeline.markers.length + 1) +
                          ' 镜。'}
                    </p>
                  </>
                )}
              </>
            )}
            <label>
              <input type="checkbox" checked={withGear} onChange={(e) => carry(e.target.checked)} />
              {existing ? '采用预演道具（取消则沿用现场道具）' : '带入武器与道具'}
            </label>
          </fieldset>
          {message && <p role="alert">{message}</p>}
          <div className="ph-line">
            <button disabled={busy} onClick={close}>
              返回调整
            </button>
            <button
              className="pr-key"
              disabled={!preview?.state || !title.trim() || busy}
              onClick={() => void add()}
            >
              {busy
                ? '正在写入…'
                : pending.current || pendingShot.current
                  ? '重试保存'
                  : existing
                    ? '添加分镜'
                    : '创建场景与分镜'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
