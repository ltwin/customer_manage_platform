import { useContext, useRef, useState } from 'react'
import { useThumbnails } from '../creative-canvas/editor/MediaView.tsx'
import { itemKinds, implementsList } from '../shootpose/props.ts'
import { Check, Pencil } from 'lucide-react'
import { RoomContext } from '../shootroom/host.ts'
import { StudyConversation } from './scope.ts'
import { DraftDialog } from './DraftDialog.tsx'
import { currentJob, recovery, phase } from './jobState.ts'
import type { ReviewProps } from './Planner.tsx'
import type { Picture } from './group.ts'
import { replaceRow } from './group.ts'
import { Photo } from './Picker.tsx'
import { compositionLabel } from './optics.ts'
import { numberLabel } from './choices.ts'
import { fileGroup } from './file.ts'
import { visibleSelection } from './materials.ts'
import { referenceScene } from './previs.ts'
import { rehearsal } from './script.ts'
import { activePicture, currentRows, inPlan, mergeFiled, optionsFor, selectFor } from './art.ts'
import './art.css'

export function ArtDesk({
  g,
  update,
  close,
  edit,
  initial,
  locked,
  notice,
  canvas: snapshot,
  pending,
}: ReviewProps & { edit: (id: string) => void; initial: string }) {
  const bridge = useContext(RoomContext)
  const conversation = useContext(StudyConversation)
  const host = bridge.current?.host
  const canvas = host?.canvas.id
  const nodes =
    host?.canvas.nodes.filter((n) => n.content?.kind === 'image' && n.data.content_revision_id) ?? []
  const available = new Set(nodes.map((n) => n.data.content_revision_id!))
  const images = g.rows.map((r) => activePicture(r, available))
  const thumbs = useThumbnails(
    images.map((pic) => nodes.find((n) => n.data.content_revision_id === pic?.source)?.content),
  )
  const [focus, onFocus] = useState(
    initial ||
      g.rows.find((r) => {
        const j = currentJob(g, r)
        return j?.done && phase(j) !== 'ready'
      })?.id ||
      g.rows[0].id,
  )
  const index = Math.max(
      0,
      g.rows.findIndex((r) => r.id === focus),
    ),
    row = g.rows[index]
  const options = optionsFor(row, available),
    pic = activePicture(row, available)
  const [gray, grayOn] = useState(false)
  const [review, setReview] = useState(false)
  const [ids, check] = useState(() =>
    g.rows.filter((r) => activePicture(r, available) && !inPlan(g, r)).map((r) => r.id),
  )
  const canFile = ids.length > 0 && g.rows.every((r, i) => !ids.includes(r.id) || !!images[i])
  const [error, fail] = useState(''),
    [busy, setBusy] = useState(false)
  const gate = useRef(false)
  const disabled = busy || locked
  const include = (id: string, on: boolean) =>
    check((old) => (on ? [...new Set([...old, id])] : old.filter((k) => k !== id)))
  function prop(handProp: typeof row.handProp) {
    update(replaceRow(g, row.id, { handProp }))
  }
  function pick(p: Picture) {
    if (disabled) return
    update(replaceRow(g, row.id, selectFor(row, p)))
    include(row.id, true)
    fail('')
  }
  async function run(action: 'file' | 'camera' | 'agent') {
    const room = bridge.current
    if (!room || !canvas || gate.current || disabled) return
    gate.current = true
    setBusy(true)
    fail('')
    const assertLive = () => {
      if (bridge.current?.host.canvas.id !== canvas) throw Error('已切换画布，请在原项目核对。')
      if (bridge.current.host.agentState) throw Error('请等助手完成当前回复。')
    }
    try {
      assertLive()
      if (action === 'camera') {
        if (!room.camera) throw Error('当前画布无法打开预演。')
        const draft = pic ? replaceRow(g, row.id, selectFor(row, pic)) : g
        const { scene, request } = await referenceScene(canvas, draft, index, (created) => {
          if (bridge.current?.host.canvas.id === canvas) update({ ...draft, scene: created })
        })
        assertLive()
        update({ ...draft, scene })
        room.host.refresh()
        close()
        room.camera(request)
        return
      }
      if (action === 'file') {
        const part = currentRows(g, ids, available)
        const node = await fileGroup(
          canvas,
          part,
          (next) => update(mergeFiled(g, next)),
          g.rows.map((s) => s.id),
        )
        assertLive()
        room.host.refresh([node.id])
        close()
        room.host.open(node)
        return
      }
      const rows = g.rows
        .filter((r) => ids.includes(r.id))
        .map((r) => {
          const image = activePicture(r, available)
          if (!image && r.chosen) throw Error('已选图片已变化，请重新选图。')
          return image
            ? { ...selectFor(r, image), pick_revisions: [image.source] }
            : { ...r, pick_revisions: [] }
        })
      if (!rows.length || rows.length !== ids.length) throw Error('请重新勾选要试摆的镜头。')
      const req = rehearsal({ ...g, rows }, review)
      const live = req.ids.length
        ? await visibleSelection(canvas, { ...g, rows: rows.filter((r) => r.chosen) })
        : room.host.canvas
      const refs = req.ids.map((id) =>
        live.nodes.find((n) => n.data.content_revision_id === id && n.content?.kind === 'image'),
      )
      if (refs.some((n) => !n)) throw Error('参考已变化，请重新选图。')
      assertLive()
      room.host.refresh()
      room.follow(
        req.text,
        'shoot-audition',
        true,
        refs.filter((n) => !!n),
        conversation,
      )
      close()
    } catch (e) {
      fail(e instanceof Error ? e.message : '操作未完成，请核对画布。')
    } finally {
      gate.current = false
      setBusy(false)
    }
  }
  return (
    <DraftDialog title="核对分镜" close={close} busy={busy}>
      <div className="art-body">
        <nav aria-label="选择分镜">
          {g.rows.map((r, i) => {
            const image = images[i]
            const job = currentJob(g, r)
            return (
              <div className="art-tab" key={r.id} data-current={r.id === row.id}>
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={ids.includes(r.id)}
                  aria-label={'勾选第 ' + (i + 1) + ' 镜'}
                  onChange={(e) => include(r.id, e.target.checked)}
                />
                <button
                  disabled={busy}
                  onClick={() => {
                    onFocus(r.id)
                    fail('')
                  }}
                  aria-pressed={r.id === row.id}
                >
                  {image && thumbs[image.source] && <img alt="" src={thumbs[image.source]} />}
                  <span>
                    {numberLabel(i)}　{r.title}
                  </span>
                  <small>
                    {[
                      r.aspect,
                      r.framing,
                      job && phase(job) !== 'ready'
                        ? recovery(job, snapshot?.nodes).title
                        : inPlan(g, r)
                          ? '已收录'
                          : image
                            ? ''
                            : '待选图',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </button>
              </div>
            )
          })}
        </nav>
        <section key={row.id}>
          <div className="art-line">
            <b>{row.title}</b>
            <small>{row.method}</small>
            <button disabled={!pic} aria-pressed={gray} onClick={() => grayOn(!gray)}>
              {gray ? '看原色' : '看灰度'}
            </button>
            <button
              disabled={disabled}
              onClick={() => {
                close()
                edit(row.id)
              }}
            >
              <Pencil size={13} />
              修改这镜
            </button>
          </div>
          <small>{[compositionLabel(row), row.story, row.mood].filter(Boolean).join(' · ')}</small>
          {!busy && notice(row)}
          {pic && (
            <div className="art-img" data-gray={gray}>
              <Photo key={pic.source} pic={pic} />
              <span>
                {pic.origin} ·{' '}
                {pic.origin === '画布参考'
                  ? nodes.find((n) => n.data.content_revision_id === pic.source)?.metadata.title || pic.label
                  : pic.label}
              </span>
            </div>
          )}
          <div className="art-line">
            {(options.length > 1 || !pic) &&
              options.map((p) => (
                <button
                  className="art-choice"
                  key={p.source}
                  aria-pressed={p.source === pic?.source}
                  disabled={disabled}
                  onClick={() => pick(p)}
                >
                  <Photo pic={p} />
                  {p.label}
                  {p.source === pic?.source && <Check size={14} />}
                </button>
              ))}
            <select
              aria-label="改用画布图片"
              value=""
              disabled={disabled || !nodes.length}
              onChange={(e) => {
                const source = e.target.value
                if (!available.has(source)) return
                pick({ source, label: '自选图', origin: '画布参考', revision: row.revision })
              }}
            >
              <option value="">{nodes.length ? '从画布选图' : '可先试机位或回画布添加图片'}</option>
              {nodes.map((n) => (
                <option key={n.id} value={n.data.content_revision_id!}>
                  {n.metadata.title || n.id}
                </option>
              ))}
            </select>
          </div>
          <p>{row.beat}</p>
          {row.inspiration && (
            <p className="art-borrow">
              <b>脚本依据</b>　{row.inspiration}
            </p>
          )}
          <p>{row.camera}</p>
          <details>
            <summary>布光与现场准备</summary>
            {[row.light, row.practical, row.post].map((v, i) => v && <p key={i}>{v}</p>)}
          </details>
          {!g.scene && (
            <details className="art-gear" open={row.handProp ? true : undefined}>
              <summary>试机位的手持道具</summary>
              <div className="art-line">
                <select
                  aria-label="手持道具"
                  disabled={disabled}
                  value={row.handProp?.kind ?? ''}
                  onChange={(e) => {
                    const kind = itemKinds.find((k) => k === e.target.value)
                    prop(kind ? { kind, side: row.handProp?.side ?? 'right', size: 1 } : undefined)
                  }}
                >
                  <option value="">空手</option>
                  {itemKinds.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
                {row.handProp && (
                  <>
                    <select
                      aria-label="持物手"
                      disabled={disabled}
                      value={row.handProp.side}
                      onChange={(e) =>
                        row.handProp &&
                        prop({ ...row.handProp, side: e.target.value === 'left' ? 'left' : 'right' })
                      }
                    >
                      <option value="right">右手</option>
                      <option value="left">左手</option>
                    </select>
                    <label>
                      缩放{' '}
                      <input
                        aria-label="道具缩放"
                        type="range"
                        min="0.5"
                        max="1.5"
                        step="0.01"
                        value={row.handProp.size}
                        disabled={disabled}
                        onChange={(e) =>
                          row.handProp && prop({ ...row.handProp, size: e.target.valueAsNumber })
                        }
                      />
                      {Math.round(row.handProp.size * implementsList[row.handProp.kind] * 100)} cm
                    </label>
                  </>
                )}
              </div>
              <small>按镜设置，一次建整组。场景建好后在预演中转腕，换道具在完整 3D 中操作。</small>
            </details>
          )}
          <button className="art-camera" disabled={disabled || pending} onClick={() => void run('camera')}>
            {g.scene ? '继续手调这镜' : '我来试机位 · 建共用场景'}
          </button>
        </section>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <small>
          {pending
            ? '可以先选图。其余初稿返回后再收录或试摆。'
            : ids.length
              ? '已选 ' + ids.length + ' 镜 · 只处理勾选镜头'
              : '勾选分镜可试摆，有图可直接收录。'}
        </small>
        <label>
          <input
            type="checkbox"
            disabled={disabled}
            checked={review}
            onChange={(e) => setReview(e.target.checked)}
          />
          独立审片
        </label>
        <button disabled={disabled || pending || !ids.length} onClick={() => void run('agent')}>
          让助手试摆
        </button>
        <button
          disabled={disabled || pending || !canFile}
          className="rs-primary"
          onClick={() => void run('file')}
        >
          {busy ? '处理中…' : g.plan ? '更新拍摄策划' : '收录到拍摄策划'}
        </button>
      </footer>
    </DraftDialog>
  )
}
