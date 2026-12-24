import { useRef, useState } from 'react'
import { Clapperboard } from 'lucide-react'
import type { AdoptProps } from '../shootdirector/studioTools.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { planType, atMarker, newShot, readPlan, writePlan } from '../shootdemo/data.ts'
import { makePlan, titleOf, fetchCanvas } from '../shootexpo/data.ts'
import { adoptedTitle } from '../shootbinding/captions.ts'
import { bindingDemo } from '../shootbinding/version.ts'
import { Dialog } from './Dialog.tsx'

// Adopting a shot does not save a personal asset. Use the same native
// source revision that the photographer actually reviewed.
export function Adopt({ host, frame, image }: AdoptProps) {
  const [open, show] = useState(false)
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const created = useRef<CanvasNode | undefined>(undefined)
  const plans = host.canvas.nodes.filter((n) => n.metadata.type_key === planType && n.data.document_id)
  const [plan, choose] = useState('')
  const title =
    bindingDemo && frame
      ? adoptedTitle(frame.doc, frame.marker)
      : frame?.marker.name || (image ? titleOf(image) : '分镜')
  const [entire, all] = useState(false)
  const markers = frame?.doc.scene.timeline.markers ?? []
  const [name, edit] = useState(title)
  const [cue, direct] = useState('')
  const pending = useRef(false)
  async function adopt() {
    if (pending.current || !name.trim()) return
    pending.current = true
    fail('')
    work(true)
    try {
      const source = frame?.doc
      const cam = frame && atMarker(frame.doc, frame.marker.id)?.camera.camera
      if (frame && !cam) throw Error('这个机位已失效，请返回选片台核对')
      const shot = newShot(name.trim(), source?.id, frame?.marker.id)
      shot.cue = cue.trim()
      if (source && cam) {
        shot.adopted = source.revision
        shot.framing = cam.focal_mm + ' mm · ' + cam.aspect
      } else if (image?.data.content_revision_id) {
        shot.still = image.data.content_revision_id
      } else throw Error('图片尚不可用')
      const requested =
        entire && source
          ? markers.map((m) => {
              const lens = atMarker(source, m.id)?.camera.camera
              if (!lens) throw Error('「' + m.name + '」机位已失效，请先回到场景核对')
              if (m.id === frame?.marker.id) return shot
              const next = newShot(adoptedTitle(source, m), source.id, m.id)
              next.adopted = source.revision
              next.framing = lens.focal_mm + ' mm · ' + lens.aspect
              return next
            })
          : [shot]
      const canvas = await fetchCanvas(host.canvas.id)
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
      const additions = requested.filter((candidate) => {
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
            {bindingDemo && markers.length > 1 && (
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
              <button className="pr-key" disabled={busy || !name.trim()}>
                {busy ? '正在收录…' : '收录并打开策划'}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  )
}
