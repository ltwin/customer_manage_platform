import { useContext, useState, useRef, useEffect, useEffectEvent } from 'react'
import { artStudio } from '../shootbinding/version.ts'
import { RoomContext } from '../shootroom/host.ts'
import { ModelSheet } from './Generation.tsx'
import {
  importResults,
  runOrders,
  readJob,
  canvasBatches,
  attachBatch,
  retryOrder,
  sameRetryPrice,
  type Order,
} from './jobs.ts'
import { priceText, type Quote } from '../shootgeneration/parameters.ts'
import type { PanelProps } from './Planner.tsx'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { ready, type Job, type Row } from './group.ts'
import { JobNotice } from './JobNotice.tsx'
import { currentJob, phase, replaceJob, label, recovery } from './jobState.ts'

type Props = PanelProps & { storyboard?: boolean }
export function useGeneration(p: Props) {
  const { g, update, locked, storyboard } = p
  const room = useContext(RoomContext)
  const nodes = p.canvas?.nodes ?? room.current?.host.canvas.nodes
  const [sheet, show] = useState(false)
  const [dispatching, set] = useState(false)
  const [issue, fail] = useState<{ node: string; text: string; price?: Quote }>()
  const gate = useRef(false)
  const [attempt, recheck] = useState(0)
  const jobs = g.jobs ?? []
  const pending = jobs.some((j) => !j.done)
  // Rendering a new chat token changes the identity of update, not the job.
  const commit = useEffectEvent((next: typeof g) => update(next))
  useEffect(() => {
    if (dispatching || !pending || locked || sheet) return
    let live = true
    const timer = window.setTimeout(async () => {
      const canvas = room.current?.host.canvas.id
      if (!canvas) {
        recheck((n) => n + 1)
        return
      }
      let next = g
      let changed = false
      for (const j of g.jobs ?? []) {
        if (j.done) continue
        try {
          const r = await readJob(canvas, j, next)
          changed ||= r.g !== next
          next = replaceJob(r.g, r.job)
        } catch (e) {
          next = replaceJob(next, { ...j, error: (e as Error).message })
        }
        if (!live || gate.current || room.current?.host.canvas.id !== canvas) return
      }
      if (changed) room.current?.host.refresh()
      if (changed || JSON.stringify(next.jobs) !== JSON.stringify(g.jobs)) commit(next)
      else recheck((n) => n + 1)
    }, 4000)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [g, room, locked, pending, dispatching, attempt, sheet])

  async function recover(j: Job, node?: CanvasNode) {
    const canvas = room.current?.host.canvas.id
    if (!canvas || (p.canvas && p.canvas.id !== canvas) || gate.current || locked) return
    gate.current = true
    set(true)
    fail(undefined)
    try {
      let next
      if (node) next = await attachBatch(canvas, g, j, node)
      else {
        const r = phase(j) === 'partial' ? await importResults(canvas, j, g) : await readJob(canvas, j, g)
        next = replaceJob(r.g, r.job)
      }
      if (room.current?.host.canvas.id !== canvas) return
      update(next)
      room.current.host.refresh()
    } catch {
      fail({ node: j.node, text: '暂时没有可补入的结果，请核对画布。没有重新提交。' })
    } finally {
      gate.current = false
      set(false)
    }
  }
  const start = async (request: Order[] | Job) => {
    const canvas = room.current?.host.canvas.id
    if (!canvas || (p.canvas && p.canvas.id !== canvas) || gate.current || locked) return
    gate.current = true
    set(true)
    fail(undefined)
    let next = g
    try {
      let orders: Order[]
      if (Array.isArray(request)) orders = request
      else {
        const retry = request
        const action = recovery(retry, nodes).action
        if (!action) return
        const order = await retryOrder(canvas, g, retry, async (replacement) => {
          if (action !== 'rebuild') throw Error('节点已删除，请点击「重建并生成」。')
          if (room.current?.host.canvas.id !== canvas) throw Error('画布已切换。')
          next = replaceJob(g, replacement)
          if (p.checkpoint) await p.checkpoint(next)
          else update(next)
          if (room.current?.host.canvas.id !== canvas) throw Error('画布已切换。')
        })
        if (room.current?.host.canvas.id !== canvas) return
        const cost = order.target.quote
        if (!sameRetryPrice(retry, cost, issue?.node === retry.node ? issue.price : undefined)) {
          fail({
            node: retry.node,
            price: cost,
            text: '报价已变更，未提交。按新报价重试将收取 ' + priceText(cost) + '。',
          })
          return
        }
        orders = [order]
      }
      await runOrders(orders, (job) => {
        next = replaceJob(next, job)
        update(next)
      })
      show(false)
    } catch (e) {
      if (Array.isArray(request)) throw e
      fail({ node: request.node, text: e instanceof Error ? e.message : '重试未完成，请先核对原任务。' })
    } finally {
      if (room.current?.host.canvas.id === canvas) room.current.host.refresh()
      gate.current = false
      set(false)
    }
  }
  const notice = (row: Row) => {
    const job = currentJob(g, row)
    if (!job || phase(job) === 'ready') return null
    return (
      <JobNotice
        key={job.node}
        job={job}
        nodes={nodes}
        disabled={locked || dispatching}
        again={() => void start(job)}
        price={issue?.node === job.node ? issue.price : undefined}
        readBack={() => void recover(job)}
        batches={canvasBatches(nodes ?? [], g)}
        attach={(n) => void recover(job, n)}
        error={issue?.node === job.node ? issue.text : undefined}
      />
    )
  }
  const controls = (
    <>
      {!!jobs.length && (
        <details className="rs-records" open={!storyboard && (pending || jobs.some((j) => j.error))}>
          <summary>
            生成记录 · 成功 {jobs.filter((j) => phase(j) === 'ready').length}/{jobs.length} 次
          </summary>
          {jobs.map((j) => (
            <small key={j.operation ?? j.node + '-' + (j.execution ?? '')}>
              {j.label} · {j.model} · {j.aspect} · {label(j)}
              {j.estimate != null && ' · 预估 $' + j.estimate / 1e6}
              {!storyboard && j.error && j.execution && (
                <button disabled={locked || dispatching} onClick={() => void recover(j)}>
                  重新取图
                </button>
              )}
            </small>
          ))}
          {pending && <button onClick={() => recheck((n) => n + 1)}>继续查询</button>}
          {!storyboard && issue && <p role="alert">{issue.text}</p>}
        </details>
      )}
      {sheet ? (
        <ModelSheet {...p} busy={dispatching} cancel={() => show(false)} start={start} />
      ) : (
        <button
          className={
            (
              storyboard
                ? !artStudio && !g.rows.some((s) => s.pictures.length)
                : g.rows.some((s) => !s.pictures.length)
            )
              ? 'rs-primary'
              : ''
          }
          disabled={pending || locked || dispatching || !!(storyboard && !ready(g))}
          onClick={() => show(true)}
        >
          {storyboard
            ? pending
              ? '正在生成初稿…'
              : artStudio
                ? '另做 MJ 概念图…'
                : g.rows.some((s) => s.pictures.length)
                  ? '补做初稿'
                  : '确认脚本，准备 MJ 初稿'
            : jobs.length
              ? '另做一版'
              : '生成参考图'}
        </button>
      )}
    </>
  )
  return { notice, controls, busy: dispatching }
}
