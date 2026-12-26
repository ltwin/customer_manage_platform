import { placeSketch } from './place.ts'
import { durable } from '../shootroom/requests.ts'
import { useState, useContext, useEffect } from 'react'
import { Download, Quote, Scan, Columns2, Plus, Check } from 'lucide-react'
import StudioDialog from '../creative-canvas/editor/StudioDialog.tsx'
import { RoomContext } from '../shootroom/host.ts'
import { type Sketch, preview, readSketch, quoteSketch, attach, rehearsal } from './visual.ts'
import type { Canvas } from '../creative-canvas/editor/api.ts'
import './visual.css'

export function Visual({
  v,
  canvas,
  readOnly = false,
  onLeave,
}: {
  v: Sketch
  canvas: Canvas
  readOnly?: boolean
  onLeave?: () => void
}) {
  const room = useContext(RoomContext)
  const [large, show] = useState(false)
  const [parent, setParent] = useState<Sketch>()
  const [error, fail] = useState('')
  const [broken, mark] = useState(false)
  const [busy, wait] = useState(false)
  const [pending, pendingID] = useState('')
  const [saved, save] = useState('')
  const pinned = canvas.nodes.find(
    (n) => n.content?.kind === 'image' && n.data.content_revision_id === (saved || v.id),
  )
  const candidates = pinned
    ? ''
    : canvas.nodes
        .filter(
          (n) =>
            n.content?.kind === 'image' &&
            n.metadata.title === '草图 · ' + v.title.replace(/[/\\]/g, ' ') + '.png',
        )
        .map((n) => n.data.content_revision_id)
        .join('/')
  // On reopening the conversation, a title is only a hint. Compare the original
  // vector source to avoid confusing same-named drafts or replacement images.
  useEffect(() => {
    if (!candidates) return
    const ctl = new AbortController()
    void (async () => {
      for (const id of candidates.split('/')) {
        const original = await readSketch(canvas.id, id, ctl.signal).catch(() => undefined)
        if (ctl.signal.aborted) return
        if (original?.svg === v.svg && original.intent === v.intent) {
          save(id)
          return
        }
      }
    })()
    return () => ctl.abort()
  }, [candidates, canvas.id, v.svg, v.intent])
  async function pin() {
    const s = room.current
    if (!s || s.host.canvas.id !== canvas.id || s.host.agentState) {
      fail('请在当前画布的助手空闲时添加。')
      return
    }
    fail('')
    wait(true)
    try {
      const id = pending || (await placeSketch(canvas.id, v))
      pendingID(id)
      await attach(canvas.id, id, v)
      pendingID('')
      save(id)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      if (room.current?.host.canvas.id === canvas.id) room.current.host.refresh()
      wait(false)
    }
  }
  const locked = readOnly || canvas.archived || busy
  const close = () => {
    setParent(undefined)
    show(false)
  }
  async function compare() {
    if (!v.parent) return
    wait(true)
    fail('')
    try {
      setParent(await readSketch(canvas.id, v.parent))
      show(true)
    } catch {
      fail('原稿已过期或移除，当前版本仍可使用。')
    } finally {
      wait(false)
    }
  }
  function quote(previs = false) {
    const s = room.current
    if (!s || s.host.canvas.id !== canvas.id || s.host.agentState) {
      fail('请在当前画布的助手空闲时引用。')
      return
    }
    close()
    onLeave?.()
    const source = pinned ? { ...v, id: pinned.data.content_revision_id! } : v
    const scenes = canvas.nodes
      .filter((n) => n.metadata.type_key === 'core.scene' && n.data.document_id)
      .map((n) => n.metadata.title || '现有布景')
    const brief =
      s.conditions &&
      (s.conditions.theme || s.conditions.venue || s.conditions.limits || s.conditions.research)
        ? durable(s.conditions)
        : ''
    s.follow(
      previs ? rehearsal(source, !!pinned, scenes, brief) : quoteSketch(source),
      previs ? 'shoot-previs' : 'shoot-direction',
      false,
      pinned ? [pinned] : undefined,
    )
  }
  const actions = (
    <div className="sv-actions">
      {!readOnly && !v.diagram && (
        <button className="sv-go" type="button" disabled={locked} onClick={() => quote(true)}>
          带入预演
        </button>
      )}
      {!readOnly && (
        <button type="button" disabled={locked} onClick={() => quote(false)}>
          <Quote size={14} />
          引用修改
        </button>
      )}
      {v.parent && !parent && (
        <button type="button" disabled={busy} onClick={() => void compare()}>
          <Columns2 size={14} />
          对比原稿
        </button>
      )}
      {!readOnly &&
        (pinned ? (
          <button
            type="button"
            onClick={() => {
              close()
              onLeave?.()
              room.current?.host.focus?.([pinned.id], true)
            }}
          >
            <Check size={14} />
            定位
          </button>
        ) : (
          <button type="button" disabled={locked} onClick={() => void pin()}>
            <Plus size={14} />
            {pending ? '重试保存源图' : busy ? '处理中…' : '加入画布'}
          </button>
        ))}
      <a
        className="sv-download"
        download={v.title + '.svg'}
        title="下载 SVG"
        aria-label="下载 SVG"
        href={preview(v)}
      >
        <Download size={15} />
      </a>
    </div>
  )
  return (
    <section className={v.diagram ? 'sv-sketch sv-diagram' : 'sv-sketch'} aria-label={'草图 · ' + v.title}>
      <button
        className="sv-view"
        type="button"
        aria-label={'放大草图 · ' + v.title}
        onClick={() => show(true)}
      >
        <img src={preview(v)} alt={v.title} onError={() => mark(true)} />
        <span>
          <Scan size={16} />
        </span>
      </button>
      <div className="sv-caption">
        <strong>{v.title}</strong>
        <p>{v.intent}</p>
      </div>
      {broken && <p role="alert">草图未能载入，请助手修订。</p>}
      {actions}
      {!large && error && <p role="alert">{error}</p>}
      {large && (
        <StudioDialog
          title={parent ? '对比草图' : v.title}
          onClose={close}
          overlayClassName={v.diagram ? 'sv-dialog sv-diagram' : 'sv-dialog'}
        >
          <div className={parent ? 'sv-compare' : 'sv-zoom'}>
            {(parent ? [parent, v] : [v]).map((x, i) => (
              <figure key={i}>
                <img src={preview(x)} alt={x.title} />
                <figcaption>
                  {parent && (
                    <strong>
                      {i ? '本版' : '原稿'} · {x.title}　
                    </strong>
                  )}
                  {x.intent}
                </figcaption>
              </figure>
            ))}
          </div>
          {actions}
          {error && <p role="alert">{error}</p>}
        </StudioDialog>
      )}
    </section>
  )
}
