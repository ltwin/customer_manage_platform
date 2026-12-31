import { ShotStrip } from '../creative-scene/shots/Album.tsx'
import type { Album } from '../creative-scene/shots/useAlbum.ts'
import { Choice } from '../shootpose/Choice.tsx'
import { partNames } from '../shootpose/adjust.ts'
import { poseParts } from '../creative-scene/pose/semantic.ts'
import { fixtureStudio, poseViewport, shotStudio } from '../shootbinding/version.ts'
import { sheet, observeStrip } from './stripFrames.ts'
import { FixtureRack } from './FixtureRack.tsx'
import { SiteRack } from './SiteRack.tsx'
import { LightScope, Place, ResourceRack } from './ResourceRack.tsx'
import { useServices } from './session.ts'
import { useState, useMemo, useEffect, useRef } from 'react'
import {
  Aperture,
  Warehouse,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  CopyPlus,
  Film,
  LampDesk,
  Octagon,
  Package,
  Palette,
  PersonStanding,
  Plus,
  ScanSearch,
  Search,
  UserRoundPlus,
  X,
} from 'lucide-react'
import { currentAccount } from '../creative-canvas/editor/api.ts'
import { builtinModelThumbnail, builtinPoseThumbnail } from '../creative-canvas/assets/builtin.ts'
import { builtinModels } from '../creative-scene/models/catalog.ts'
import { filterBuiltinPoses } from '../creative-scene/pose/builtin.ts'
import { Photo } from '../shootpose/Library.tsx'
import { Preview } from '../shootdemo/Preview.tsx'
import { atMarker } from '../shootdemo/data.ts'
import { camera, fit, relativeLens, type Lens } from '../shootpose/frame.ts'
import { readBuiltin, hasGuide, builtinCard } from '../shootpose/builtin.ts'
import { useAssets } from './audition.ts'
import { itemKinds, propIDs } from '../shootpose/props.ts'
import { useStudio } from './session.ts'
import { fixtures, type Fixture } from './spatial.ts'
import type { SceneDocument, Marker } from '../creative-scene/api.ts'

const groups = [
  ['shots', '分镜', Film],
  ['timeline','时间轴', ScanSearch],
  ['sets', '场地', Warehouse],
  ['people', '人物', UserRoundPlus],
  ['poses', '姿态预设', PersonStanding],
  ['cams', '摄影机预设', Aperture],
  ['lights', '灯具', LampDesk],
  ['modifiers', '控光附件', Octagon],
  ['items', '道具库', Package],
  ['materials', '材质', Palette],
] as const
export type ShelfName = (typeof groups)[number][0]
const shortNames: Partial<Record<ShelfName, string>> = {
  poses: '姿态',
  cams: '机位',
  items: '道具',
  modifiers: '附件',
}
type Options = {
  album?: Album
  timeline?: import('react').ReactNode
  library: boolean
  current: ShelfName
  show: (id: ShelfName) => void
  folded: boolean
  fold: () => void
}
const digits = (n: number) => String(n).padStart(2, '0')
export function FixtureIcon({ id }: { id: Fixture }) {
  const pair = id === 'pair'
  const shape = (key: string, fill: string) => (
    <g>
      <path d="M38 27v31l-15 10m15-10 17 9m-17-9v12" stroke="#a8afbc" strokeWidth="2.1" fill="none" />
      <path d="M37 50h3M37 44h3" stroke="#ffbb70" strokeWidth="4" />
      {key === 'strip' || key === 'box' ? (
        <>
          <path fill="#191b20" stroke="#69707a" d="M19 7L42 4L57 20V34L42 52L19 49Z" />
          <path fill={fill} d={key === 'strip' ? 'M25 10L40 8V48L25 46Z' : 'M11 8L41 6V49L11 46Z'} />
        </>
      ) : key === 'spot' ? (
        <>
          <path fill="#14161b" stroke="#69707a" d="M16 11L39 17H57V33H39L16 41Z" />
          <ellipse cx="16" cy="26" rx="6" ry="15" fill={fill} />
          <path d="M44 17v16" stroke="#cc904a" />
        </>
      ) : key === 'point' ? (
        <>
          <rect fill="#121317" x="32" y="30" width="14" height="13" />
          <circle cx="39" cy="20" r="13" fill={fill} />
        </>
      ) : (
        <>
          <path fill="#191b20" stroke="#686e77" d="M32 3L51 12L61 25L58 36L40 50L24 49Z" />
          <path
            stroke="#202329"
            strokeWidth="3"
            d="M24 4L40 7L50 17L48 36L36 49L19 47L8 35L9 16Z"
            fill={fill}
          />
          <path stroke="#51535b" fill="none" d="M39 8L58 25M49 36L59 33" />
        </>
      )}
    </g>
  )
  return (
    <svg className="ph-icon-art" viewBox="0 0 78 74" aria-hidden="true">
      {pair ? (
        <>
          <g transform="translate(22 8) scale(.81)">{shape('strip', '#ffad76')}</g>
          <g transform="translate(-4 3) scale(.85)">{shape('soft', '#91beff')}</g>
        </>
      ) : (
        shape(id, '#eff0f3')
      )}
    </svg>
  )
}
function Things({ people }: { people: boolean }) {
  const { ready } = useStudio()
  const assets = useAssets()
  const [hand, hold] = useState<'floor' | 'left' | 'right'>('floor')
  const models = builtinModels
    .filter((m) =>
      people ? m.category === 'humanoid' : ['weapon', 'handheld', 'support'].includes(m.category),
    )
    .sort((a, b) => Number(b.category === 'support') - Number(a.category === 'support'))
  return (
    <>
      {!people && (
        <div className="ph-small-options">
          <label>
            放置方式
            <select
              aria-label="放置方式"
              value={hand}
              onChange={(e) => {
                assets.dismiss()
                hold(e.target.value as typeof hand)
              }}
            >
              <option value="floor">放到场地</option>
              <option value="right" disabled={!ready}>
                右手持握
              </option>
              <option value="left" disabled={!ready}>
                左手持握
              </option>
            </select>
          </label>
        </div>
      )}
      <div className="ph-rack">
        {models.map((m) => {
          const kind = itemKinds.find((k) => propIDs[k] === m.id)
          const img = <img draggable={false} alt="" loading="lazy" src={builtinModelThumbnail(m.id)} />
          if (!people && hand !== 'floor')
            return (
              kind && (
                <Place key={m.id} item={{ kind: 'hand', side: hand, item: kind }} title={m.label}>
                  {img}
                </Place>
              )
            )
          return (
            <Place key={m.id} item={{ kind: people ? 'actor' : 'model', id: m.id }} title={m.label}>
              {img}
            </Place>
          )
        })}
        {people && <small>拖入影棚后点选人物，可分别摆姿。</small>}
      </div>
    </>
  )
}
function Actions({ library }: { library: boolean }) {
  const { focus, ready } = useStudio()
  const a = useAssets()
  const { both, gear } = a.options
  const onlyPose = a.trial?.guide === false || (!!a.options.part && a.options.part !== 'all')
  const [q, query] = useState('')
  const builtins = filterBuiltinPoses(q).sort((a, b) => Number(hasGuide(b.id)) - Number(hasGuide(a.id)))
  return (
    <>
      <div className={poseViewport ? 'ph-small-options pv-local-pose' : 'ph-small-options'}>
        {library ? (
          <b className="ph-recent">最近试用</b>
        ) : (
          <label className="ph-filter">
            <Search />
            <input
              type="search"
              aria-label="搜索姿态预设"
              placeholder="搜索姿态"
              value={q}
              onChange={(e) => query(e.target.value)}
            />
          </label>
        )}
        {poseViewport && (
          <Choice
            name="套用范围"
            value={a.options.part ?? 'all'}
            change={(part) => a.change({ both, gear, part })}
            options={poseParts.map((value) => ({ value, label: partNames[value] }))}
          />
        )}
        <label>
          <input
            type="checkbox"
            checked={!onlyPose && both}
            disabled={onlyPose || !ready || a.loading}
            onChange={(e) => a.change({ gear, both: e.target.checked })}
          />
          同时套用摄影机
        </label>
        <label>
          <input
            type="checkbox"
            disabled={onlyPose || !ready || a.loading}
            checked={!onlyPose && gear}
            onChange={(e) => a.change({ both, gear: e.target.checked })}
          />
          带入道具
        </label>
      </div>
      <div className="ph-rack">
        {(library ? a.recent : builtins.map(builtinCard)).map((card) => {
          const guide = 'builtin' in card && hasGuide(card.id)
          return (
            <button
              key={card.id}
              className="ph-place"
              title={
                card.title + ' · 单击预览，拖到人物套用' + ('builtin' in card && !guide ? ' · 仅姿态' : '')
              }
              aria-label={'预览姿态 ' + card.title}
              data-picked={a.trial?.asset.kind === 'pose' && a.trial.asset.card.id === card.id}
              disabled={!ready}
              draggable
              onDragStart={(e) => a.drag(e, { kind: 'pose', card }, card.title)}
              onDragEnd={a.end}
              onClick={(e) =>
                (e.detail > 1 ? a.direct : a.preview)({ kind: 'pose', card }, card.title, focus.id)
              }
            >
              <div>
                {'builtin' in card ? (
                  <img draggable={false} alt="" loading="lazy" src={builtinPoseThumbnail(card.id)} />
                ) : (
                  <Photo asset={card} />
                )}
                {guide && <Camera />}
              </div>
              <span>{card.title}</span>
            </button>
          )
        })}
        {library && !a.recent.length && <small>点选库里的姿态，在这里回看和切换。</small>}
        {!library && !builtins.length && <small>没有符合条件的姿态</small>}
      </div>
    </>
  )
}
type Saved = { name: string; id: string; lens: Lens }
function Proof({ lens }: { lens: Lens }) {
  const { proof } = useStudio()
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    let release: (() => void) | undefined
    const watch = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) release ??= proof.attach(canvas, lens)
      else {
        release?.()
        release = undefined
      }
    })
    watch.observe(canvas)
    return () => {
      release?.()
      watch.disconnect()
    }
  }, [lens, proof])
  return <canvas ref={ref} aria-label="当前人物构图预览" />
}
function Cameras() {
  const { b, focus, message } = useStudio()
  const a = useAssets()
  const edit = a.committed
  const key = 'v33.camera.' + currentAccount()
  const [local, keep] = useState<Saved[]>(() => {
    try {
      const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
      return Array.isArray(rows)
        ? rows.filter((row) => row?.lens?.target?.length === 3 && row.lens.mm > 0)
        : []
    } catch {
      return []
    }
  })
  const [name, type] = useState('')
  const save = (next: Saved[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(next))
      keep(next)
      type('')
    } catch {
      message('浏览器空间不足，未保存预设')
    }
  }
  const [q, query] = useState('')
  const sources = useMemo(
    () =>
      b.doc.scene.timeline.markers.flatMap((m) => {
        const shot = atMarker(b.doc, m.id)
        if (!shot || shot.problem) return []
        const actor = shot.frame.objects.find((o) => o.id === b.actor.id)
        const lens = relativeLens(shot.frame.objects, shot.camera, actor)
        return lens ? [{ ...m, lens }] : []
      }),
    [b],
  )
  const rows = useMemo(
    () =>
      filterBuiltinPoses(q)
        .filter((p) => hasGuide(p.id))
        .flatMap((p) => {
          const lens = readBuiltin(p).guide?.lens
          return lens ? [{ id: p.id, name: p.label, lens }] : []
        }),
    [q],
  )
  const common = useMemo(() => {
    const { rig } = b
    const t = edit.take
    const specs = [
      ['全身竖幅', '2:3', 50, 0, 4, 0],
      ['低机位广角', '16:9', 24, -22, -13, 0],
      ['半身肖像', '2:3', 85, 14, 3, 0],
      ['斜构图', '21:9', 28, 30, -8, 10],
      ['面部特写', '4:5', 105, -8, 1, 0],
    ] as const
    return specs.map(([name, aspect, mm, yaw, elevation, roll], i) => {
      let lens: Lens = { ...t.lens, aspect, mm, yaw, elevation, roll }
      if (i === 2 || i === 4) {
        rig.set(t.pose)
        const head = rig.point('head'),
          hips = rig.point('hips')
        const height = i === 2 ? head.distanceTo(hips) + 0.5 : 0.48
        lens = {
          ...lens,
          target: head.lerp(hips, i === 2 ? 0.42 : 0).toArray(),
          distance: height / (2 * Math.tan((camera(lens).fov * Math.PI) / 360)),
        }
      } else lens = fit(rig, { ...t, lens }, 1.12)
      return { id: 'base' + i, name, lens }
    })
  }, [b, edit.take])
  function card(p: Saved, group: string, remembered = false) {
    return (
      <div className="ph-saved" key={p.id}>
        <button
          className="ph-place"
          aria-label={'预览机位 ' + p.name}
          title={'单击预览，拖入影棚套用机位 · ' + p.name + ' · ' + p.lens.aspect + ' · ' + p.lens.mm + ' mm'}
          data-picked={a.trial?.asset.kind === 'camera' && a.trial.asset.id === p.id}
          draggable
          onDragStart={(e) => a.drag(e, { kind: 'camera', id: p.id, lens: p.lens }, p.name)}
          onDragEnd={a.end}
          onClick={(e) =>
            (e.detail > 1 ? a.direct : a.preview)(
              { kind: 'camera', id: p.id, lens: p.lens },
              p.name,
              focus.id,
            )
          }
        >
          <div>
            <Proof lens={p.lens} />
            <small>
              {+p.lens.mm.toFixed(1)} mm · {p.lens.aspect}
            </small>
          </div>
          <span>
            <i>{group}</i>
            {p.name}
          </span>
        </button>
        {remembered && (
          <button
            aria-label={'移除本机预设 ' + p.name}
            title="移除本机预设"
            disabled={a.showing}
            onClick={() => save(local.filter((x) => x.id !== p.id))}
          >
            <X />
          </button>
        )}
      </div>
    )
  }
  return (
    <>
      <div className="ph-small-options">
        <label className="ph-filter">
          <Search />
          <input
            type="search"
            placeholder="搜索机位"
            aria-label="搜索机位"
            value={q}
            onChange={(e) => query(e.target.value)}
          />
        </label>
        <input
          aria-label="机位预设名称"
          maxLength={25}
          placeholder="新机位名称"
          value={name}
          onChange={(e) => type(e.target.value)}
        />
        <button
          disabled={a.showing}
          title="本机保存相对人物的机位、焦距与画幅"
          onClick={() =>
            save([
              {
                id: crypto.randomUUID(),
                name: name.trim() || '机位 ' + digits(local.length + 1),
                lens: edit.take.lens,
              },
              ...local,
            ])
          }
        >
          <Plus />
          存为机位预设
        </button>
      </div>
      <div className="ph-rack">
        {local.filter((p) => p.name.includes(q)).map((p) => card(p, '本机', true))}
        {common.filter((p) => p.name.includes(q)).map((p) => card(p, '常用'))}
        {sources.filter((m) => m.name.includes(q)).map((m) => card(m, '分镜'))}
        {rows.map((p) => card(p, '示范'))}
      </div>
    </>
  )
}

function ShotProof({ doc, marker }: { doc: SceneDocument; marker: Marker }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    delete canvas.dataset.ready
    delete canvas.dataset.composition
    canvas.removeAttribute('title')
    let detach: (() => void) | undefined
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) detach ??= sheet(doc).attach(marker, canvas)
      else {
        detach?.()
        detach = undefined
      }
    })
    observer.observe(canvas)
    return () => {
      detach?.()
      observer.disconnect()
    }
  }, [doc, marker])
  return (
    <div className="v8-frame ph-proof">
      <canvas ref={ref} aria-label={marker.name + ' · 布光缩略图'} />
      <small>{poseViewport ? '准备构图…' : '待取景'}</small>
      {poseViewport && <small className="pv-composition">白模</small>}
      <small>点按回看</small>
    </div>
  )
}

type Capture = {
  quick: boolean
  busy: boolean
  blocked: boolean
  dirty: boolean
  title: string
  name: (s: string) => void
  capture: (mode: 'take' | 'update' | 'alternate') => void
  compare: (id: string) => void
  visit: (m: Marker) => void
  favorite?: () => void
}
function Shots({ compare, visit, favorite }: Pick<Capture, 'compare' | 'visit' | 'favorite'>) {
  const { b, memory } = useStudio()
  const stage = memory.viewport?.stage
  const [menu, options] = useState<{ id: string; x: number; y: number }>()
  const ms = b.doc.scene.timeline.markers
  const saved = b.shot.id
  useEffect(() => (fixtureStudio ? observeStrip(b.doc, stage) : undefined), [b.doc, stage])
  useEffect(() => {
    if (!menu) return
    const close = () => options(undefined)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])
  useEffect(() => {
    const row = document.querySelector('.ph-strip button[aria-pressed=true]')
    row?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [saved, ms.length])
  return (
    <div className="ph-strip" aria-label="分镜条">
      {!ms.length && <small>拍摄后可以在分镜条回看与比较。</small>}
      {ms.map((m, i) => {
        const lens = b.doc.scene.objects.find((o) => o.id === m.camera_object_id)?.camera
        return (
          <button
            key={m.id}
            title={m.name}
            aria-label={'查看 ' + m.name}
            aria-pressed={saved === m.id}
            onClick={() => {
              if (saved !== m.id) visit(m)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              options({
                id: m.id,
                x: Math.max(8, Math.min(innerWidth - 176, e.clientX)),
                y: Math.min(innerHeight - 12, e.clientY),
              })
            }}
          >
            <div className="ph-still">
              {fixtureStudio ? <ShotProof doc={b.doc} marker={m} /> : <Preview doc={b.doc} id={m.id} />}
            </div>
            <span>
              <b>{digits(i + 1)}</b>
              {m.name.replace(/^\d+\s*·\s*/, '')}
              <small>
                {lens?.focal_mm} mm　{lens?.aspect}
              </small>
            </span>
          </button>
        )
      })}
      {menu && (
        <div
          className="ph-clip-menu"
          style={{ left: menu.x, bottom: innerHeight - menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              compare(menu.id)
              options(undefined)
            }}
          >
            与当前取景对比
          </button>
          {menu.id === saved && favorite && <button onClick={favorite}>收藏分镜</button>}
        </div>
      )}
    </div>
  )
}
export function Shelf(p: Options & Capture) {
  const s = useStudio()
  const a = useAssets()
  const { current, show, folded, fold, quick, blocked, dirty, title, name, capture, busy, compare } = p
  const services = useServices()
  const [collection, switchSource] = useState<ShelfName>()
  const stored = current === collection
  const categories = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const strip = categories.current
    if (!strip) return
    const reveal = () => {
      const active = strip.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
      if (!active) return
      const view = strip.getBoundingClientRect()
      const item = active.getBoundingClientRect()
      strip.scrollLeft += Math.min(0, item.left - view.left) + Math.max(0, item.right - view.right)
    }
    const resize = new ResizeObserver(reveal)
    resize.observe(strip)
    return () => resize.disconnect()
  }, [current])
  const groupsAvailable = services && ['sets', 'items', 'lights'].includes(current)
  const ms = s.b.doc.scene.timeline.markers
  return (
    <footer className="ph-bottom" data-folded={folded}>
      <div className="ph-bin">
        <div className="ph-tabs">
          <div className="ph-categories" ref={categories} role="group" aria-label="器材分类">
            {groups
              .filter(
                ([id]) =>
                  (id !== 'timeline' || !!p.album) &&
                  (id !== 'modifiers' || fixtureStudio) &&
                  !(quick && id === 'shots') &&
                  ((id !== 'materials' && id !== 'sets') || !!services),
              )
              .map(([id, title, Icon]) => (
                <button
                  key={id}
                  aria-label={title}
                  aria-pressed={id === current}
                  onClick={() => {
                    if (stored) a.dismiss()
                    switchSource(undefined)
                    show(id)
                  }}
                >
                  <Icon />
                  {shortNames[id] ? (
                    <>
                      <span className="ph-tab-long">{title}</span>
                      <span className="ph-tab-short">{shortNames[id]}</span>
                    </>
                  ) : (
                    title
                  )}
                  {id === 'shots' && <b>{p.album?.items.length ?? ms.length}</b>}
                </button>
              ))}
          </div>
          <span className="ph-fill" />
          {groupsAvailable && (
            <button
              aria-pressed={stored}
              onClick={() => {
                a.dismiss()
                switchSource(stored ? undefined : current)
                if (folded) show(current)
              }}
            >
              {stored ? '返回器材' : '我的组合'}
            </button>
          )}
          {current !== 'shots' && current !== 'timeline' && (
            <small className="ph-drag-hint">
              {stored
                ? '单击预览 · 拖入影棚'
                : current === 'sets'
                  ? p.album ? '拖到地面放置' : '整场共享 · 拖到地面放置'
                  : current === 'modifiers'
                    ? '单击试装 · 拖到灯上换装'
                    : current === 'materials'
                      ? p.album ? '拖到目标物件' : '整场共享 · 拖到目标物件'
                      : current === 'poses'
                        ? '单击预览 · 拖到人物套用'
                        : services && (current === 'items' || current === 'people')
                          ? p.album ? '拖入当前现场' : '落地后整场共享'
                          : '单击预览 · 拖入影棚'}
            </small>
          )}
          {current === 'poses' &&
            !p.library &&
            (s.ready ? (
              <button onClick={s.showPoses}>全部姿态</button>
            ) : (
              <button className="ph-action" onClick={s.showPeople}>
                先添加人物
              </button>
            ))}
          {!p.album && ms.length > 0 && current === 'shots' && (
            <button
              disabled={busy}
              onClick={() => {
                const index = ms.findIndex((m) => m.id === s.b.shot.id)
                const adjacent = fixtureStudio ? (p.dirty ? ms[index] : ms[index - 1]) : undefined
                compare(adjacent?.id ?? ms.find((m) => m.id !== s.b.shot.id)?.id ?? s.b.shot.id)
              }}
            >
              <ScanSearch />
              对比
            </button>
          )}
          <button className="ph-fold-shelf" onClick={fold} aria-label={folded ? '展开器材栏' : '折叠器材栏'}>
            {folded ? <ChevronUp /> : <ChevronDown />}
          </button>
        </div>
        {!folded && (
          <div className="ph-scrollbox">
            {groupsAvailable && stored ? (
              <ResourceRack category="assemblies" />
            ) : (
              <>
                {current === 'sets' && <SiteRack />}
                {current === 'shots' && (p.album
                  ? <ShotStrip album={p.album} blocked={busy||a.showing} />
                  : <Shots {...p} />)}
                {current==='timeline' && <div className="sa-timeline" data-scene-commands="">{p.timeline}</div>}
                {current === 'poses' && <Actions library={p.library} />}
                {current === 'cams' && <Cameras />}
                {services && (current === 'items' || current === 'people' || current === 'materials') ? (
                  <ResourceRack key={current} category={current} />
                ) : (
                  (current === 'items' || current === 'people') && (
                    <Things key={current} people={current === 'people'} />
                  )
                )}
                {current === 'lights' && services && <LightScope />}
                {fixtureStudio && (current === 'lights' || current === 'modifiers') && (
                  <FixtureRack mounting={current === 'modifiers'} />
                )}
                {current === 'lights' && !fixtureStudio && (
                  <div className="ph-rack">
                    {(Object.keys(fixtures) as Fixture[]).map((f) => (
                      <Place
                        key={f}
                        item={{ kind: 'fixture', id: f }}
                        title={fixtures[f][0]}
                        detail={fixtures[f][1]}
                      >
                        <FixtureIcon id={f} />
                      </Place>
                    ))}
                    <small>
                      拖到影棚或顶视图
                      <br />
                      单击可预览
                    </small>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {a.showing ? (
        <TrialControls />
      ) : (
        <div className="ph-capture">
          <input
            maxLength={42}
            aria-label="新分镜名称"
            placeholder="分镜名称（可选）"
            value={title}
            onChange={(e) => name(e.target.value)}
          />
          {!p.album && s.b.hasMarker && (
            <div className="ph-line">
              <button disabled={blocked || (!dirty && !title.trim())} onClick={() => capture('update')}>
                <Check />
                更新本镜
              </button>
              <button disabled={blocked} onClick={() => capture('alternate')}>
                <CopyPlus />
                存为备选
              </button>
            </div>
          )}
          <button className="pr-key" disabled={blocked || (p.album && (!p.album.writable || !!p.album.busy || !!p.album.active?.missing))} onClick={() => capture('take')}>
            <Camera />
            {quick ? '应用到场景' : p.album?.active ? '另拍一镜' : '拍摄分镜'}
          </button>
        </div>
      )}
    </footer>
  )
}

function TrialControls() {
  const a = useAssets()
  const { trial, original, loading } = a
  const { focus } = useStudio()
  const useGlobal = !!useServices()
  const kind = trial?.asset.kind
  const label =
    trial?.asset.kind === 'site' && trial.asset.replace
      ? '确认替换'
      : kind === 'modifier'
        ? '确认换装'
        : kind === 'finish'
          ? '应用材质'
          : kind === 'pose'
            ? '套用姿态'
            : kind === 'camera'
              ? '套用机位'
              : kind === 'hand'
                ? '确认持握'
                : '确认放置'
  return (
    <div className="ph-capture ph-confirm" aria-label="资产预览">
      <div className="ph-trial-label" role="status">
        <b>{loading ? '加载预览…' : original ? '原画面' : trial?.name}</b>
        {trial && (
          <small>
            {kind === 'pose' || kind === 'hand'
              ? focus.name + (trial.guide === false ? ' · 仅姿态' : '')
              : kind === 'camera'
                ? trial.draft.take.lens.mm + ' mm · ' + trial.draft.take.lens.aspect
                : kind === 'modifier'
                  ? '沿用原灯位与输出'
                  : kind === 'finish'
                    ? trial.install?.label
                    : trial.asset.kind === 'site' && trial.asset.replace
                      ? shotStudio ? '替换当前现场的布景' : '替换原组合 · 全部分镜'
                      : trial.localLight && useGlobal
                        ? '只给当前分镜布光'
                        : trial.install && useGlobal
                          ? shotStudio ? '放置到当前现场' : '放置到整个场景'
                          : '可拖至影棚指定位置'}
          </small>
        )}
      </div>
      <div className="ph-line">
        <button
          title="按住对比原画面"
          disabled={loading}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            a.compare(true)
          }}
          onLostPointerCapture={() => a.compare(false)}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') a.compare(true)
          }}
          onKeyUp={() => a.compare(false)}
          onBlur={() => a.compare(false)}
        >
          按住对比
        </button>
        <button title="取消预览 (Esc)" onClick={a.dismiss}>
          取消预览
        </button>
      </div>
      <button className="pr-key" disabled={!trial || loading || original} onClick={a.accept}>
        <Check />
        {label}
      </button>
    </div>
  )
}
