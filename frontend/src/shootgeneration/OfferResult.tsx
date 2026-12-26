import { Evidence } from '../shootvisual/Evidence.tsx'
import { visualDemo } from '../shootbinding/version.ts'
import { useContext, useEffect, useState } from 'react'
import { ArrowUpRight, Check, Image, RefreshCcw } from 'lucide-react'
import type { Canvas } from '../creative-canvas/editor/api.ts'
import { executionLabel } from '../creative-canvas/editor/generation.ts'
import type { Research } from '../shootroom/study.ts'
import { RoomContext } from '../shootroom/host.ts'
import { approvalKey, loadApproval, recoverExecution, type Approval } from './approval.ts'
import { ShotOffer } from './ShotOffer.tsx'
import { GenerationCard } from './GenerationCard.tsx'
import { SheetReview } from './SheetReview.tsx'
import { Photo } from './RoleDetails.tsx'
import { useAdoption } from './useAdoption.ts'
import { corrected } from './roleDraft.ts'
import { matchingRole } from './role.ts'
import type { Offer } from './parameters.ts'

export type OfferProps = {
  canvas: Canvas
  offer: Offer
  research?: Research
  latest: boolean
  readOnly: boolean
}

export function OfferResult({ canvas, offer, research: r, latest, readOnly }: OfferProps) {
  const room = useContext(RoomContext)
  const key = approvalKey(canvas.id, offer.id)
  const [entry, track] = useState<Approval | undefined>(() => loadApproval(key))
  const [retry, edit] = useState(false)
  const n = canvas.nodes.find((x) => x.id === offer.id)
  const used = useAdoption(
    canvas,
    offer.shot && n?.status.apply_state === 'applied' ? n.data.content_revision_id : null,
  )
  const missing = !n
  const state = n?.status.generation_state
  const unverified = n?.status.error === 'generation_unverified'
  const sent = entry?.execution
  const waiting =
    !!n?.status.active_execution_id ||
    !!(sent && n?.status.latest_execution_id !== sent && !n?.status.latest_execution_id)
  const isSheet = offer.purpose === 'character_sheet'
  const Options = offer.purpose === 'storyboard' ? ShotOffer : GenerationCard
  const proposal = isSheet && r ? corrected(canvas.id, entry?.role?.research ?? r) : undefined
  const found = proposal
    ? matchingRole(canvas.nodes, proposal.originalCard ? proposal : { ...proposal, style: 'unclassified' })
    : undefined
  const [reopen, resume] = useState(false)
  const canResume = !!offer.art && !readOnly && !canvas.archived && !latest
  const canAct = (latest || (canResume && reopen)) && !readOnly && !canvas.archived
  const refresh = () => room.current?.host.refresh()
  const execution = n?.status.active_execution_id || n?.status.latest_execution_id
  const [check, again] = useState(0)
  const [unresolved, warn] = useState(false)
  useEffect(() => {
    if (!canAct || !execution || sent === execution) return
    const local = loadApproval(key)
    if (!local || local.offer !== offer.block || (local.execution && local.execution !== execution)) return
    const ctl = new AbortController()
    const read = async () => {
      const ticket = local.execution ? local : await recoverExecution(canvas.id, key, local, ctl.signal)
      if (!ctl.signal.aborted && ticket.execution === execution) {
        track(ticket)
        warn(false)
      }
    }
    void read().catch(() => {
      if (!ctl.signal.aborted) warn(true)
    })
    return () => ctl.abort()
  }, [key, canvas.id, offer.block, execution, sent, canAct, check, state])
  useEffect(() => {
    if (!latest) return
    const reload = () => {
      if (room.current?.host.canvas.id === canvas.id) room.current.host.refresh()
    }
    if (missing) reload()
    if (!waiting) return
    const timer = setInterval(reload, 2400)
    return () => clearInterval(timer)
  }, [canvas.id, room, waiting, missing, latest])
  if (!n || !n.prompt)
    return (
      <section className="sr-sheet sg-card">
        <small>生成草稿未同步或已移除。</small>
        <button onClick={refresh}>
          <RefreshCcw size={14} />
          重新读取
        </button>
      </section>
    )
  if (
    canAct &&
    !waiting &&
    (!found || r?.originalCard === found.data.content_revision_id) &&
    (state === 'idle' || retry)
  )
    return (
      <Options
        canvas={canvas}
        node={n}
        offer={offer}
        research={r}
        submitted={(value) => {
          track(value)
          edit(false)
          refresh()
        }}
      />
    )
  const done = state === 'succeeded' && n.status.apply_state === 'applied' && n.data.content_revision_id
  return (
    <section className="sr-sheet sg-card" aria-label="生成记录">
      <div className="sg-line">
        {found ? <Check size={15} /> : <Image size={15} />}
        <div>
          <strong>{n.metadata.title}</strong>
          <small>
            {found
              ? '已有画布角色卡'
              : waiting
                ? '正在生成…'
                : state === 'idle'
                  ? '历史草稿'
                  : unverified
                    ? '受理情况待核对'
                    : executionLabel(state!)}
          </small>
        </div>
        <button onClick={() => room.current?.host.focus?.([found?.id ?? n.id], true)}>
          定位
          <ArrowUpRight size={14} />
        </button>
      </div>
      {visualDemo && isSheet && r && <Evidence r={r} compact />}
      {canResume && !found && state === 'idle' && !waiting && (
        <div className="sg-tools">
          <button onClick={() => resume(true)}>重新打开草稿</button>
        </div>
      )}
      {done && n.content?.kind === 'image' && (
        <div className="sg-result">
          <Photo id={done} label="画布图片" />
        </div>
      )}
      {done && offer.shot && (
        <div className="sg-foot">
          {used.length ? (
            <button onClick={() => room.current?.history(n.id)}>对照原镜</button>
          ) : (
            <small>已生成</small>
          )}
          {used.length ? (
            <button
              className="sg-go"
              title={used[0].metadata.title}
              onClick={() => {
                const host = room.current?.host
                const selected =
                  host?.canvas.id === canvas.id && host.canvas.nodes.find((x) => x.id === used[0].id)
                if (!host || !selected || !selected.data.document_id) return
                sessionStorage.setItem('view-' + selected.data.document_id, '3')
                host.open(selected)
              }}
            >
              <Check size={13} />
              已收录 · 查看策划
            </button>
          ) : (
            <button className="sg-go" onClick={() => room.current?.history(n.id)}>
              对照与收录
            </button>
          )}
        </div>
      )}
      {canAct && unresolved && sent !== execution && (
        <div className="sg-tools">
          <small>未能关联本次回执。</small>
          <button onClick={() => again((x) => x + 1)}>重新读取回执</button>
        </div>
      )}
      {done && entry?.offer === offer.block && isSheet && sent && (
        <SheetReview canvas={canvas} node={n} picture={done} entry={entry} changed={track} active={canAct} />
      )}
      {unverified && !waiting && (
        <small role="alert">上次任务未拿到完整回执，请核对供应商记录。再次提交可能重复计费。</small>
      )}
      {canAct && !waiting && !found && (state === 'failed' || state === 'cancelled') && (
        <button onClick={() => edit(true)}>修改方案</button>
      )}
    </section>
  )
}
