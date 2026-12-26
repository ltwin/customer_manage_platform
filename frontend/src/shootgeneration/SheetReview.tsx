import { useContext, useEffect, useRef, useState } from 'react'
import { Check, ArrowUpRight } from 'lucide-react'
import { styleNames, characterOf, allViews } from '../creative-canvas/assets/character.ts'
import type { Canvas, CanvasNode } from '../creative-canvas/editor/api.ts'
import { fetchCanvas } from '../shootexpo/data.ts'
import { RoomContext } from '../shootroom/host.ts'
import { approvalKey, loadApproval, remember, type Approval } from './approval.ts'
import { visibleImage } from './role.ts'
import { finishRole } from './finishRole.ts'
import { emptyStudy } from '../shootroom/study.ts'
import type { Review } from './review.ts'
import { Photo } from './RoleDetails.tsx'

const owns = (n: CanvasNode | undefined, pic: string, e?: string) =>
  !!e &&
  n?.status.generation_state === 'succeeded' &&
  n.status.apply_state === 'applied' &&
  n.status.latest_execution_id === e &&
  n.data.content_revision_id === pic &&
  n.content?.id === pic
const savedCard = (canvas: Canvas, pic: string) =>
  canvas.nodes.find((n) => {
    const c = characterOf(n.content)
    return c && allViews(c).some((v) => v.view === 'turnaround' && v.content_revision_id === pic)
  })
const message = (e: unknown) => (e instanceof Error ? e.message : '请重新核对图片与角色卡。')

async function exclusive<T>(key: string, fn: () => Promise<T>) {
  if (!navigator.locks) return fn()
  return navigator.locks.request(key, fn)
}

// Only the persisted, photographer-approved execution may be attached to
// a review. Opening a historical assistant turn never calls the provider.
export function SheetReview({
  canvas,
  node,
  picture,
  entry,
  active,
  changed,
}: {
  canvas: Canvas
  node: CanvasNode
  picture: string
  entry: Approval
  active: boolean
  changed: (v: Approval) => void
}) {
  const room = useContext(RoomContext)
  const key = approvalKey(canvas.id, node.id)
  const [error, fail] = useState('')
  const keyRef = useRef('')
  const role = entry.role
  const matches =
    owns(node, picture, entry.execution) &&
    entry.operation.payload.draft_revision === node.prompt?.draft_revision
  const saved = savedCard(canvas, picture)
  const canStart = !!(
    matches &&
    active &&
    !saved &&
    role?.inspect &&
    !entry.stopped &&
    !entry.review &&
    !entry.saved
  )
  useEffect(() => {
    if (!canStart) return
    let live = true
    const request = async () => {
      if (!live || document.visibilityState !== 'visible' || keyRef.current === picture) return
      const a = loadApproval(key)
      if (!a || a.review || a.stopped || !a.role?.inspect || a.execution !== entry.execution) return
      const c = await fetchCanvas(canvas.id)
      const target = c.nodes.find((n) => n.id === node.id)
      if (
        !target ||
        !owns(target, picture, a.execution) ||
        target.prompt?.draft_revision !== a.operation.payload.draft_revision ||
        savedCard(c, picture)
      )
        return
      const session = room.current
      if (
        !live ||
        !session ||
        session.host.canvas.id !== c.id ||
        session.host.agentState ||
        session.host.active ||
        !session.host.agentOpen
      )
        return
      const current = loadApproval(key)
      if (!current || current.stopped || current.review || current.execution !== a.execution) return
      const { style, card } = a.role
      const pictures = card.sources.map((s) => visibleImage(c.nodes, s.content_revision_id))
      if (pictures.includes(undefined)) throw Error('参考已移除，请手动核对。')
      const text = [
        '请核对第一张生成结果能否作为' +
          styleNames[style] +
          '三视图。' +
          (pictures.length ? '后附选定造型参考。' : ''),
        '核对资料（只读） ' + [card.name, card.variant, card.appearance].filter(Boolean).join(' · '),
        '只交回目检结论，不出新图，不提前写方向。',
      ]
        .join('\n')
        .replaceAll('@[', '＠[')
      const marked = { ...a, review: picture }
      remember(key, marked)
      keyRef.current = picture
      changed(marked)
      session.follow(text, 'generation-review', true, [
        target,
        ...pictures.flatMap((p) => (p ? [p] : [])).slice(0, 3),
      ])
    }
    const tryOnce = () =>
      void exclusive(key, request).catch((e) => {
        if (live) fail(message(e))
      })
    const timer = setTimeout(tryOnce, 300)
    document.addEventListener('visibilitychange', tryOnce)
    return () => {
      live = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tryOnce)
    }
  }, [canStart, canvas.id, changed, entry.execution, key, node.id, picture, room])
  if (!role) return null
  if (saved || entry.saved)
    return saved && active ? (
      <ContinueRole canvas={canvas} node={saved} ticket={key} picture={picture} />
    ) : null
  if (!matches) return <small>画布已换版，未自动使用这张图。</small>
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {active && role.inspect && !entry.stopped && (
        <div className="sg-tools">
          <small>{entry.review ? '已交给助手核对' : '准备核对画面'}</small>
          <button
            onClick={() => {
              const a = loadApproval(key)
              if (a && a.execution === entry.execution) {
                const next = { ...a, stopped: true }
                remember(key, next)
                changed(next)
              }
            }}
          >
            改为自己核对
          </button>
        </div>
      )}
      {((active && (!role.inspect || entry.stopped || !!error)) || (!active && !entry.review)) && (
        <AdoptSheet canvas={canvas} entry={entry} picture={picture} auto={false} follow={active} />
      )}
    </>
  )
}

function AdoptSheet({
  canvas,
  entry,
  picture,
  auto,
  follow,
}: {
  canvas: Canvas
  entry: Approval
  picture: string
  auto: boolean
  follow: boolean
}) {
  const room = useContext(RoomContext)
  const [warning, fail] = useState('')
  const [busy, set] = useState(false)
  const [applied, done] = useState<string>()
  const tried = useRef(false)
  const key = approvalKey(canvas.id, entry.output)
  const latest = useRef({ canvas, entry, follow })
  latest.current = { canvas, entry, follow }
  const live = useRef(true)
  const adopt = async (manual: boolean) => {
    if (tried.current && !manual) return
    tried.current = true
    set(true)
    fail('')
    try {
      await exclusive(key, async () => {
        const { canvas: c, entry: shown } = latest.current
        const a = loadApproval(key)
        if (
          !a ||
          !a.role ||
          !a.execution ||
          a.execution !== shown.execution ||
          a.offer !== shown.offer ||
          !live.current ||
          room.current?.host.canvas.id !== c.id
        )
          throw Error('草稿或会话发生变化，请回到原画布核对。')
        if (!manual && (a.stopped || a.review !== picture || !latest.current.follow || !a.role.inspect))
          return
        if (a.saved) {
          done(a.saved)
          return
        }
        const saveOp = a.saveOp ?? { id: crypto.randomUUID(), created: new Date().toISOString() }
        const { role } = a
        remember(key, { ...a, saveOp })
        const fresh = await fetchCanvas(c.id)
        const output = fresh.nodes.find((n) => n.id === a.output)
        if (
          !owns(output, picture, a.execution) ||
          output?.prompt?.draft_revision !== a.operation.payload.draft_revision
        )
          throw Error('已换图或更改草稿，未覆盖角色卡。')
        const existing = savedCard(fresh, picture)
        const result =
          existing ??
          (await finishRole(fresh, role.research, role.card, picture, role.style, true, saveOp, {
            output: a.output,
            execution: a.execution,
          }))
        const current = loadApproval(key)
        if (!current || current.execution !== a.execution) return
        remember(key, {
          ...current,
          saved: result.id,
          savedRevision: result.data.content_revision_id ?? undefined,
        })
        // The canvas stream may already have removed this component. Resume
        // from the saved card's owner, after the previous turn actually idles.
        if (!existing && latest.current.follow && role.research.after) {
          pendingContinuations.set(key, { picture, expires: Date.now() + 30000 })
        }
        done(result.id)
        if (room.current?.host.canvas.id === c.id) room.current.host.refresh()
      })
    } catch (e) {
      fail(message(e))
    } finally {
      set(false)
    }
  }
  const start = useRef(adopt)
  start.current = adopt
  useEffect(() => {
    live.current = true
    const timer = auto ? setTimeout(() => void start.current(false), 350) : undefined
    return () => {
      live.current = false
      clearTimeout(timer)
    }
  }, [auto])
  if (applied || entry.saved) return <small>角色卡已在画布。</small>
  return (
    <div className="sg-tools">
      {warning && <p role="alert">{warning}</p>}
      {busy ? (
        <small>保存画布角色卡…</small>
      ) : (
        <button onClick={() => void adopt(true)}>
          {warning ? '只重试建卡' : auto ? '采用并建卡' : '我已核对，用这张建卡'}
        </button>
      )}
    </div>
  )
}

// Only the tab that just completed a save can auto-continue. After a
// reload, a conflict or a timeout, the photographer can explicitly resume.
const pendingContinuations = new Map<string, { picture: string; expires: number }>()
function ContinueRole({
  canvas,
  node,
  ticket,
  picture,
}: {
  canvas: Canvas
  node: CanvasNode
  ticket: string
  picture: string
}) {
  const room = useContext(RoomContext)
  const [notice, show] = useState('')
  const [pending, wait] = useState(false)
  const [done, finish] = useState(false)
  const latest = useRef(node)
  latest.current = node
  const live = useRef(true)
  const attempt = async (manual: boolean) => {
    await exclusive(ticket, async () => {
      if (!live.current) return
      const a = loadApproval(ticket)
      const x = latest.current
      const grant = pendingContinuations.get(ticket)
      if (!a?.saved || a.saved !== x.id || !a.role?.research.after || a.continued) return
      if (!manual && (!grant || grant.picture !== picture || grant.expires < Date.now())) return
      const current = room.current
      if (
        document.visibilityState !== 'visible' ||
        !current?.host.agentOpen ||
        current.host.canvas.id !== canvas.id ||
        current.host.active ||
        current.host.agentState
      ) {
        if (manual) show('请等待当前操作完成。')
        return
      }
      pendingContinuations.delete(ticket)
      wait(true)
      const c = await fetchCanvas(canvas.id)
      const saved = savedCard(c, picture)
      if (
        !saved ||
        saved.id !== x.id ||
        saved.data.content_revision_id !== (a.savedRevision ?? x.data.content_revision_id) ||
        c.archived
      )
        throw Error('画布角色卡已经变化，请沿用最新版重新委托。')
      const session = room.current
      if (
        !live.current ||
        session?.host.canvas.id !== canvas.id ||
        session.host.agentState ||
        session.host.active ||
        !session.host.agentOpen ||
        document.visibilityState !== 'visible'
      )
        return
      const check = loadApproval(ticket)
      if (check?.execution !== a.execution || check?.continued || check?.saved !== x.id) return
      remember(ticket, { ...a, continued: true })
      finish(true)
      session.roleReady(saved, a.role.research)
    })
      .catch((e) => show(message(e)))
      .finally(() => {
        if (live.current) wait(false)
      })
  }
  const act = useRef(attempt)
  act.current = attempt
  useEffect(() => {
    live.current = true
    const started = Date.now()
    const timer = setInterval(() => {
      const grant = pendingContinuations.get(ticket)
      if ((!grant && Date.now() - started > 3000) || (grant && grant.expires < Date.now())) {
        clearInterval(timer)
        if (grant?.picture === picture) pendingContinuations.delete(ticket)
        return
      }
      if (grant?.picture === picture) void act.current(false)
    }, 300)
    return () => {
      live.current = false
      clearInterval(timer)
    }
  }, [ticket, picture])
  const entry = loadApproval(ticket)
  const goal = entry?.role?.research.after
  if (done || !goal || entry?.saved !== node.id || entry?.continued) return null
  return (
    <>
      {notice && <small role="alert">{notice}</small>}
      <button className="sg-go" disabled={pending} onClick={() => void attempt(true)}>
        {goal === 'idea' ? '继续聊拍法' : '继续设计分镜'}
      </button>
    </>
  )
}

export function ReviewResult({
  canvas,
  review: v,
  active,
}: {
  canvas: Canvas
  review: Review
  active: boolean
}) {
  const room = useContext(RoomContext)
  const current = loadApproval(approvalKey(canvas.id, v.output))
  const n = canvas.nodes.find((x) => x.id === v.output)
  const saved = savedCard(canvas, v.picture)
  const match =
    current?.execution === v.execution && current?.review === v.picture && owns(n, v.picture, v.execution)
  if (!saved && !match) return <p className="cc-agent-note">原图已变化或没有本机建卡确认，请从画布核对。</p>
  return (
    <section className="sr-sheet sg-card" aria-label="三视图核对结果">
      <div className="sg-line">
        <Photo id={v.picture} label="三视图结果" />
        <div>
          <strong>
            {saved ? '已建立画布角色卡' : v.verdict === 'pass' ? '三视图核对通过' : '请核对三视图'}
          </strong>
          <small>{v.note}</small>
        </div>
        {saved && (
          <button onClick={() => room.current?.host.focus?.([saved.id], true)} title="定位到角色卡">
            <ArrowUpRight size={16} />
          </button>
        )}
      </div>
      {saved ? (
        <div className="sg-tools">
          <button onClick={() => room.current?.study({ ...emptyStudy(), cardNode: saved.id })}>
            <Check size={14} />
            查看画布卡
          </button>
          {active && current && match && (
            <ContinueRole
              canvas={canvas}
              node={saved}
              ticket={approvalKey(canvas.id, v.output)}
              picture={v.picture}
            />
          )}
        </div>
      ) : (
        current &&
        match &&
        active && (
          <AdoptSheet
            canvas={canvas}
            entry={current}
            picture={v.picture}
            auto={v.verdict === 'pass' && !current.stopped && !!current.role?.inspect}
            follow={active}
          />
        )
      )}
    </section>
  )
}
