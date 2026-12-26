import { replaceEdition } from '../shootdemo/editions.ts'
import type { Shot } from '../shootdemo/data.ts'
import { useEffect, useRef, useState } from 'react'
import { Clapperboard } from 'lucide-react'
import type { AdoptProps } from '../shootdirector/studioTools.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { planType, atMarker, newShot, readPlan, writePlan } from '../shootdemo/data.ts'
import { makePlan, titleOf, fetchCanvas } from '../shootexpo/data.ts'
import { adoptedTitle } from '../shootbinding/captions.ts'
import { family, primaryShots, variantLabel } from '../shootroom/order.ts'
import { roomDemo, bindingDemo } from '../shootbinding/version.ts'
import { Dialog } from './Dialog.tsx'

// Adopting a shot does not save a personal asset. Use the same native
// source revision that the photographer actually reviewed.
export function Adopt({ host, frame: liveFrame, image: liveImage, immediate }: AdoptProps) {
  const [selected, pin] = useState<Pick<AdoptProps, 'frame' | 'image'> | undefined>(() =>
    immediate ? { frame: liveFrame, image: liveImage } : undefined,
  )
  const open = !!selected
  const frame = selected ? selected.frame : liveFrame
  const image = selected ? selected.image : liveImage
  const show = (next: boolean) => {
    pin(next ? { frame: liveFrame, image: liveImage } : undefined)
    if (!next) immediate?.()
  }
  const moved =
    open &&
    (frame?.doc.id !== liveFrame?.doc.id ||
      frame?.doc.revision !== liveFrame?.doc.revision ||
      frame?.marker.id !== liveFrame?.marker.id ||
      image?.data.content_revision_id !== liveImage?.data.content_revision_id ||
      image?.id !== liveImage?.id)
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const created = useRef<CanvasNode | undefined>(undefined)
  const plans = host.canvas.nodes.filter((n) => n.metadata.type_key === planType && n.data.document_id)
  const [plan, choose] = useState(() =>
    immediate ? (plans.find((n) => host.selection.includes(n.id))?.id ?? plans[0]?.id ?? '') : '',
  )
  const [dest, replace] = useState('')
  const [options, choices] = useState<Shot[]>([])
  const docID = plans.find((n) => n.id === plan)?.data.document_id
  const [reading, setReading] = useState(false)
  const allMarkers = frame?.doc.scene.timeline.markers ?? []
  const familyOf = (m: string) => family(allMarkers, m)
  const sameFamily = (s: Shot) =>
    !!frame && s.scene === frame.doc.id && familyOf(s.marker) === familyOf(frame.marker.id)
  useEffect(() => {
    let live = true
    choices([])
    replace('')
    setReading(!!open && !!docID)
    if (open && docID)
      void readPlan(docID).then(
        (d) => {
          if (!live) return
          choices(d.plan.shots)
          setReading(false)
          if (roomDemo && frame) {
            const matches = d.plan.shots.filter(
              (s) =>
                s.scene === frame.doc.id &&
                family(frame.doc.scene.timeline.markers, s.marker) ===
                  family(frame.doc.scene.timeline.markers, frame.marker.id),
            )
            if (matches.length === 1 && matches[0].marker !== frame.marker.id && !matches[0].protected)
              replace(matches[0].id)
          }
        },
        () => {
          if (live) {
            setReading(false)
            fail('无法读取目标策划，请重新选择')
          }
        },
      )
    return () => {
      live = false
    }
  }, [open, docID, frame])
  const title =
    bindingDemo && frame
      ? adoptedTitle(frame.doc, frame.marker)
      : frame?.marker.name || (image ? titleOf(image) : '分镜')
  const [entire, all] = useState(false)
  const markers = roomDemo ? primaryShots(allMarkers, frame?.marker) : allMarkers
  const variant = roomDemo && frame ? variantLabel(allMarkers, frame.marker) : ''
  const matching = options.filter(sameFamily)
  const orphan = !!frame?.marker.variant_of && !markers.some((m) => m.id === frame?.marker.id)
  const [name, edit] = useState(title)
  const [cue, direct] = useState('')
  const pending = useRef(false)
  async function adopt() {
    if (pending.current || moved || reading || !name.trim()) return
    pending.current = true
    fail('')
    work(true)
    try {
      const source = frame?.doc
      const selection = frame && atMarker(frame.doc, frame.marker.id)
      if (selection?.problem) throw Error(selection.problem)
      const cam = selection?.camera.camera
      if (frame && !cam) throw Error('这个机位已失效，请重新打开分镜核对')
      const shot: Shot = newShot(name.trim(), source?.id, frame?.marker.id)
      shot.cue = cue.trim()
      if (source && cam) {
        shot.adopted = source.revision
        shot.facts = selection?.facts
      } else if (image?.data.content_revision_id) {
        shot.still = image.data.content_revision_id
      } else throw Error('图片尚不可用')
      const requested =
        entire && source
          ? markers.map((m) => {
              const chosen = atMarker(source, m.id)
              if (chosen?.problem) throw Error(chosen.problem)
              const lens = chosen?.camera.camera
              if (!lens) throw Error('「' + m.name + '」机位已失效，请先回到场景核对')
              if (m.id === frame?.marker.id) return shot
              const next: Shot = newShot(adoptedTitle(source, m), source.id, m.id)
              next.facts = chosen?.facts
              next.adopted = source.revision
              return next
            })
          : [shot]
      const canvas = await fetchCanvas(host.canvas.id)
      if (frame && !canvas.nodes.some((n) => n.data.document_id === frame.doc.id))
        throw Error('选中的场景已离开画布，请取消后重选')
      if (image && canvas.nodes.find((n) => n.id === image.id)?.data.content_revision_id !== shot.still)
        throw Error('画布图片已变化，请重新选择')
      const target = plan
        ? canvas.nodes.find((n) => n.id === plan && n.metadata.type_key === planType)
        : created.current
      if (plan && !target) throw Error('策划已移除，请重新选择')
      const { node, doc } = target
        ? { node: target, doc: await readPlan(target.data.document_id!) }
        : await makePlan(canvas)
      if (!target) created.current = node
      const prior = options.find((s) => s.id === dest)
      if (dest && !entire) {
        if (!prior || doc.id !== docID) throw Error('请重新选择要替换的镜头')
        await writePlan(doc, replaceEdition(doc.plan, prior, shot))
        sessionStorage.setItem(doc.id, prior.id)
      }
      const additions =
        dest && !entire
          ? []
          : requested.filter((candidate) => {
              if (
                roomDemo &&
                entire &&
                candidate.scene &&
                doc.plan.shots.some(
                  (s) =>
                    s.scene === candidate.scene &&
                    familyOf(s.marker) === familyOf(candidate.marker) &&
                    s.marker !== candidate.marker,
                )
              ) {
                throw Error('同一镜已收录其他备选，请先单独选中该镜并确认替换。')
              }
              const previous = doc.plan.shots.find((s) =>
                candidate.still
                  ? s.still === candidate.still
                  : s.scene === candidate.scene && s.marker === candidate.marker,
              )
              if (previous && !candidate.still && previous.adopted !== candidate.adopted)
                throw Error('「' + candidate.name + '」已收录其他版本，请在策划核对后再替换。')
              return !previous
            })
      if (additions.length) {
        await writePlan(doc, {
          ...doc.plan,
          shots: [...doc.plan.shots, ...additions],
          order: [...doc.plan.order, ...additions.map((s) => s.id)],
        })
      }
      sessionStorage.setItem('view-' + doc.id, '3')
      show(false)
      host.refresh([node.id])
      host.open(node)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      work(false)
      pending.current = false
    }
  }
  return (
    <>
      {!immediate && (
        <button
          type="button"
          className="pr-adopt"
          onClick={() => {
            all(false)
            edit(title)
            direct('')
            fail('')
            choose(plans.find((n) => host.selection.includes(n.id))?.id ?? plans[0]?.id ?? '')
            created.current = undefined
            show(true)
          }}
        >
          <Clapperboard size={15} />
          收录到策划
        </button>
      )}
      {open && (
        <Dialog name="收录到策划" close={() => show(false)} busy={busy}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void adopt()
            }}
          >
            <p>
              {frame
                ? '采用 3D 场景 v' +
                  frame.doc.revision +
                  (entire ? ' 的全部机位，依照分镜顺序加入。' : ' 的当前机位。')
                : '采用选中的图片版本。'}
              同一来源已收录时会直接打开策划。个人收藏保持不变。
            </p>
            {moved && (
              <p role="alert" className="pr-failure">
                所选分镜或来源已更新，请取消后重新核对画面。
              </p>
            )}
            {variant && (
              <p>
                <strong>{variant}</strong>　
                {entire
                  ? '整组将用这一版代表原镜，其余镜保留原版。'
                  : matching.length
                    ? '已有同镜。可替换画面，或明确新增一镜。'
                    : '作为独立一镜收录。'}
              </p>
            )}
            {bindingDemo && !orphan && markers.length > 1 && (
              <div className="gr-ui">
                <div className="gr-ways">
                  <button type="button" disabled={busy} aria-pressed={!entire} onClick={() => all(false)}>
                    当前一镜
                  </button>
                  <button type="button" disabled={busy} aria-pressed={entire} onClick={() => all(true)}>
                    整组 · {markers.length} 镜
                  </button>
                </div>
              </div>
            )}
            <fieldset disabled={busy}>
              <label>
                拍摄策划
                <select value={plan} onChange={(e) => choose(e.target.value)}>
                  {plans.map((n) => (
                    <option key={n.id} value={n.id}>
                      {titleOf(n)}
                    </option>
                  ))}
                  <option value="">新建拍摄策划</option>
                </select>
              </label>
              {!entire && options.length > 0 && (
                <label>
                  写入方式
                  <select value={dest} onChange={(e) => replace(e.target.value)}>
                    <option value="">新增分镜 · 同一来源直接打开</option>
                    {options.map((s, i) => (
                      <option key={s.id} value={s.id} disabled={s.protected}>
                        替换 {String(i + 1).padStart(2, '0')} · {s.name}
                        {s.protected ? '（已锁定）' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {dest && !entire ? (
                <p>仅替换这镜的画面与来源。原镜号、名称、笔记和进度保留。可从修改记录取回。</p>
              ) : (
                <>
                  <label>
                    {entire ? '当前镜头名称' : '镜头名称'}
                    <input maxLength={80} required value={name} onChange={(e) => edit(e.target.value)} />
                  </label>
                  <label>
                    {entire ? '当前镜头的现场口令' : '现场口令'}
                    <textarea
                      placeholder="可选，给出镜者的一句话"
                      rows={2}
                      maxLength={600}
                      value={cue}
                      onChange={(e) => direct(e.target.value)}
                    />
                  </label>
                </>
              )}
            </fieldset>
            {error && (
              <p role="alert" className="pr-failure">
                {error}
              </p>
            )}
            <footer className="pr-row">
              <span className="pr-grow" />
              <button type="button" className="pr-action" disabled={busy} onClick={() => show(false)}>
                取消
              </button>
              <button className="pr-key" disabled={busy || reading || moved || !name.trim()}>
                {busy ? '正在收录…' : dest && !entire ? '确认替换并打开' : '收录并打开策划'}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  )
}
