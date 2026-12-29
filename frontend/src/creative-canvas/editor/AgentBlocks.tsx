import { watchPainting, paintProgressText, type PaintProgress } from '../../creative-image/host/paintProgress.ts'
import { SharedBrushCard } from './SharedBrushCard.tsx'
import {messagePreview} from './messagePreview.ts'
import { useDocumentExtension } from './documentExtension.ts'
import { ImagePlanCard, ImageRunLink, type ImageRunControl } from './AgentImage.tsx'
import { memo, useContext, useEffect, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronRight,
  FoldVertical,
  Lightbulb,
  ListChecks,
  Scan,
  Wrench,
  X,
} from 'lucide-react'
import type { components } from '../../api/schema'
import * as api from './api.ts'
import {
  blockTask,
  imageDecisionPlan,
  imageTrials,
  sharedBrushes,
  imageWriteBlock,
  layout,
  newerTask,
  nodeRefs,
  planSteps,
  renderable,
  seconds,
  segmentOpen,
  segmentSummary,
  text,
  isFinished,
  type AgentBlock,
  type ToolTask,
} from './agentBlocks.ts'
import {
  AgentTurnContext,
  controlToolTask,
  isCharacterToolKey,
  setOpen,
  shownRun,
  useAgentRuns,
} from './agentRuns.ts'
import { AgentCharacterCard } from './AgentCharacterCard.tsx'
import { runFailure } from './agentState.ts'
import { AgentMarkdown } from './AgentMarkdown.tsx'
import {
  SceneRunChanges,
  SceneShot,
  ObservationShot,
} from './AgentScene.tsx'
import { messageParts, type MessagePart } from './agentOutgoing.ts'
import { tokenLabel } from './agentContext.ts'
import { AgentReference } from './AgentReference.tsx'
import { sceneWriteTools, selectionLabel } from './agentScene.ts'
import { MediaFigure } from './MediaView.tsx'
import { isMediaKind } from './media.ts'

type Detail = components['schemas']['CreativeAgentBlockDetail']
type InputPayload = components['schemas']['CreativeAgentInputPayload']

function Chevron({ open }: { open: boolean }) {
  return (
    <span className={`cc-agent-chev${open ? ' open' : ''}`}>
      <ChevronRight size={12} />
    </span>
  )
}

function useOpen(id: string): boolean | undefined {
  return useAgentRuns((state) => state.open[id])
}

function ThinkingRow({ block }: { block: AgentBlock }) {
  const open = useOpen(block.id) ?? false
  const live = block.state === 'streaming'
  const summary = text(block.payload.summary)
  const took = Number(block.payload.duration_ms) || 0
  return (
    <div>
      <button
        className="cc-agent-row"
        aria-expanded={open}
        onClick={() => setOpen(block.id, !open)}
      >
        <span className="cc-agent-ico">
          <Lightbulb size={14} />
        </span>
        <span
          className={`cc-agent-row-title${live ? ' cc-agent-shimmer' : ''}`}
        >
          {live ? '思考中' : took ? `已思考 ${seconds(took)}` : '已思考'}
        </span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div className="cc-agent-think">
          <AgentMarkdown source={summary} streaming={live} />
        </div>
      ) : (
        live &&
        summary && (
          <div className="cc-agent-peek">
            {summary.split('\n').filter(Boolean).at(-1)}
          </div>
        )
      )}
    </div>
  )
}

function toolMeta(block: AgentBlock): string {
  if (block.state === 'failed') return '失败'
  if (block.state === 'skipped') return '已跳过'
  if (block.state === 'interrupted') return '已停止'
  const took = Number(block.payload.duration_ms) || 0
  return block.state === 'succeeded' && took ? seconds(took) : ''
}

// Only display the server's fixed diagnostic fields, including older
// receipts whose short message omitted the actual reason.
function paintIssue(task: ToolTask) {
  const r = task.result
  if (!r || task.state !== 'failed' || !['paint_image', 'edit_image_doc'].includes(task.tool_key)) return
  const code = text(r.code)
  if (!/^paint_[a-z_]+$/.test(code)) return
  const field = text(r.field), hint = text(r.hint)
  const at = /^(?:layers\[(\d+)\]\.(mask\.)?)?ops\[(\d+)\]|^operations\[(\d+)\]/.exec(field)
  const pos = /^code:(\d+):(\d+)$/.exec(field)
  const point = /\.(?:points|samples)\[(\d+)\]$/.exec(field)
  const layer = /^layers\[(\d+)\]/.exec(field)
  const part = [
    layer && '本批第 ' + (Number(layer[1]) + 1) + ' 层',
    at?.[2] && '蒙版',
    at && '第 ' + (Number(at[3] ?? at[4]) + 1) + ' 条指令',
    point && '第 ' + (Number(point[1]) + 1) + ' 个点',
    pos && '代码第 ' + pos[1] + ' 行第 ' + pos[2] + ' 列',
  ].filter(Boolean).join(' · ')
  const message = text(r.message)
  const fallback = message === '这次绘画未完成，原图未改动。'
  const reason = fallback && hint ? hint.split('。')[0] + '。本次未改动原图。' : message
  let counts = ''
  const u = r.usage
  if (u && typeof u === 'object' && 'used' in u && 'limit' in u && 'unit' in u &&
      typeof u.used === 'number' && typeof u.limit === 'number' && u.used > u.limit) {
    const format = new Intl.NumberFormat('zh-CN')
    counts = '已达 ' + format.format(u.used) + ' ' + text(u.unit) + '，上限 ' + format.format(u.limit) +
      '，超出 ' + format.format(u.used - u.limit)
  }
  const advice = hint.replace('本次没有写入，请修正后再试。', '')
  return { reason, part, counts, hint: code === 'paint_work'
    ? '旧版页面按整批估算。请在新版绘画页重新提交完整笔组。'
    : counts && code !== 'paint_document_layers'
    ? '可分次提交完整笔组，保留笔触细节。' : advice.split('。').filter(s => s && !reason.startsWith(s)).join('。'),
    detail: [code, field, hint].filter(Boolean).join('\n') }
}

function ToolDetail({ block }: { block: AgentBlock }) {
  const [detail, setDetail] = useState<Detail | null>(null)
  const [failed, setFailed] = useState(false)
  // The result arrives when the tool finishes, so a finished state reads again.
  useEffect(() => {
    const abort = new AbortController()
    setFailed(false)
    void api
      .read<Detail>(
        `/agent-runs/${encodeURIComponent(block.run_id)}/blocks/${encodeURIComponent(block.id)}/detail`,
        abort.signal,
      )
      .then(setDetail)
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true)
      })
    return () => abort.abort()
  }, [block.run_id, block.id, block.state])
  if (failed) return <p className="cc-agent-row-error">详情暂时无法读取</p>
  if (!detail) return <p className="cc-agent-peek">正在读取…</p>
  const task = blockTask(block)
  const result = task?.state === 'failed' && isImageTask(task)
    ? paintIssue(task)?.detail ?? (text(task.result?.message) || '图像处理未完成，请稍后重试')
    : detail.result
  return (
    <dl className="cc-agent-detail">
      <dt>参数</dt>
      <dd>
        <pre>{JSON.stringify(detail.arguments, null, 2)}</pre>
      </dd>
      {result !== undefined && (
        <>
          <dt>结果</dt>
          <dd>
            <pre>{result}</pre>
          </dd>
        </>
      )}
    </dl>
  )
}

// Results a tool produced, shown under its row. Nodes that have left the
// canvas simply have no preview.
function ToolThumbs({ ids }: { ids: string[] }) {
  const { canvas } = useContext(AgentTurnContext)
  const nodes = ids.flatMap((id) => {
    const node = canvas?.nodes.find((item) => item.id === id)
    return node?.content && isMediaKind(node.content.kind) ? [node] : []
  })
  if (!nodes.length) return null
  return (
    <div className="cc-agent-thumbs">
      {nodes.map((node) =>
        node.content?.kind === 'image' ? (
          <MediaFigure
            key={node.id}
            content={node.content}
            kind="image"
            title={node.metadata.title || '生成结果'}
          />
        ) : (
          <figure key={node.id} className="cc-agent-media-result">
            <MediaFigure
              content={node.content}
              kind={node.content?.kind ?? ''}
              title={node.metadata.title || '生成结果'}
              controls
            />
            <figcaption>{node.metadata.title || '生成结果'}</figcaption>
          </figure>
        ),
      )}
    </div>
  )
}

function ToolRetry({ block }: { block: AgentBlock }) {
  const { retry } = useContext(AgentTurnContext)
  const finished = useAgentRuns((state) => {
    const view = state.runs[block.run_id]
    return !!view && isFinished(view.run)
  })
  const step = text(block.payload.step_id)
  if (!retry || !finished || !step) return null
  return (
    <button className="cc-agent-link" onClick={() => retry(block.run_id, step)}>
      重试这一步
    </button>
  )
}

const taskLabels: Record<ToolTask['state'], string> = {
  running: '正在等待',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  expired: '已过期',
}

function isImageTask(task: ToolTask) {
  return ['edit_image_doc', 'paint_image', 'transform_image_layer', 'inspect_image', 'get_image_selection', 'export_image'].includes(task.tool_key)
}

function usePainting(account?: string, step?: string) {
  const [current, setCurrent] = useState<{ account: string; step: string; value: PaintProgress }>()
  useEffect(() => {
    if (account && step) return watchPainting(account, step, p => {
      setCurrent(p ? { account, step, value: p } : undefined)
    })
  }, [account, step])
  return current && current.account === account && current.step === step ? current.value : undefined
}

function ToolTaskStatus({ task, stopped, trial }: { task: ToolTask; stopped: boolean; trial: boolean }) {
  const { account, taskReadOnly, stopRun } = useContext(AgentTurnContext)
  const control = useAgentRuns((state) => state.taskControls[task.handle])
  const settled = newerTask(task, control?.receipt)
  const ended = settled.state !== 'running'
  const background = settled.mode === 'background'
  const sending = !ended && control?.phase === 'sending' &&
    (control.action !== 'detach' || !background)
  const unknown = !ended && control?.phase === 'unknown' &&
    (control.action !== 'detach' || !background)
  const detaching = (sending || unknown) && control?.action === 'detach'
  const scene = settled.tool_key === 'write_model' || settled.tool_key === 'export_shots'
  const image = isImageTask(settled)
  const issue = image && paintIssue(settled)
  const interrupted = !ended && stopped && !background
  const painting = settled.tool_key === 'paint_image'
  const progress = usePainting(account, !ended && !interrupted && (painting || settled.tool_key === 'edit_image_doc')
    ? settled.tool_step_id : undefined)
  const canStop = !ended && !background && !stopped && !sending && !unknown && !taskReadOnly &&
    (painting || progress) && stopRun?.id === settled.run_id
  const action = unknown ? control?.action : background ? 'cancel' : 'detach'
  const showAction = !ended && !taskReadOnly && !!account &&
    (background || (!trial && !stopped && !['render_view', 'inspect_image', 'get_image_selection', 'edit_image_doc'].includes(settled.tool_key)))
  const status = ended ? taskLabels[settled.state]
    : interrupted ? '已停止本轮'
    : unknown ? '等待确认'
    : sending ? (detaching ? '正在转到后台' : '正在取消')
    : background ? '后台运行中' : progress ? '本机处理中' : taskLabels.running
  return (
    <div className="cc-agent-task" data-mode={background || detaching ? 'background' : 'foreground'} data-state={settled.state}>
      <div className="cc-agent-task-line">
        <span role="status">{status}</span>
        {canStop && (
          <button type="button" className="cc-agent-link" onClick={stopRun.stop}>停止本轮</button>
        )}
        {showAction && action && (
          <button
            type="button"
            className="cc-agent-link"
            disabled={control?.phase === 'sending'}
            onClick={() => void controlToolTask(account, settled, action)}
          >
            {unknown ? '重试确认' : action === 'detach' ? '转后台' : '取消'}
          </button>
        )}
      </div>
      {progress && !sending && !unknown &&
        <p className="cc-agent-paint-progress" aria-live="off">{paintProgressText(progress)}</p>}
      {!ended && !interrupted && image && <p>可切换画布，请保持创意空间打开。</p>}
      {issue ? (
        <div className="cc-agent-paint-issue" role="status">
          <strong>{issue.reason}</strong>
          {issue.part && <span>{issue.part}</span>}
          {issue.counts && <span>{issue.counts}</span>}
          {issue.hint && <span>{issue.hint}</span>}
        </div>
      ) : ended && image && settled.state !== 'succeeded' && text(settled.result?.message) &&
        <p role="status" className="cc-agent-task-error">{text(settled.result?.message)}</p>}
      {!ended && (background || detaching) && scene &&
        <p>请保持创意空间页面打开。</p>}
      {!ended && background && settled.tool_key === 'generate_node' && showAction &&
        <p>已发出的生成仍会扣费。</p>}
      {!ended && (unknown || (control?.phase === 'rejected' &&
        (control.action !== 'detach' || !background))) &&
        <p role="status" className="cc-agent-task-error">{control?.error}</p>}
    </div>
  )
}

function ToolRow({ block }: { block: AgentBlock }) {
  const open = useOpen(block.id) ?? false
  const running = block.state === 'running'
  const key = text(block.payload.tool_key)
  const refs = nodeRefs(block)
  const task = blockTask(block)
  return (
    <div className={`cc-agent-tool is-${block.state}`}>
      <button
        className="cc-agent-row"
        aria-expanded={open}
        onClick={() => setOpen(block.id, !open)}
      >
        <span className="cc-agent-ico">
          {running ? (
            <span className="cc-agent-spin" />
          ) : block.state === 'failed' ? (
            <X size={14} />
          ) : key.startsWith('read') ? (
            <Scan size={14} />
          ) : (
            <Wrench size={14} />
          )}
        </span>
        <span className="cc-agent-row-title">
          {text(block.payload.title) || key}
        </span>
        <span className="cc-agent-row-meta">{task ? null : toolMeta(block)}</span>
        <Chevron open={open} />
      </button>
      {task && <ToolTaskStatus task={task} stopped={block.state === 'interrupted'} trial={block.payload.trial_action === 'draw'} />}
      {block.state === 'failed' && key === 'read_skill_resource' && (
        <ToolRetry block={block} />
      )}
      {refs.length > 0 && <ToolThumbs ids={refs} />}
      {key === 'render_view' && block.state === 'succeeded' && (
        <SceneShot block={block} />
      )}
      {isCharacterToolKey(key) && block.state === 'succeeded' && (
        <AgentCharacterCard block={block} />
      )}
      {open && <ToolDetail block={block} />}
    </div>
  )
}

function PlanCard({ block }: { block: AgentBlock }) {
  const steps = planSteps(block)
  const done = steps.filter((step) => step.state === 'done').length
  return (
    <div className="cc-agent-plan">
      <div className="cc-agent-plan-head">
        <ListChecks size={13} />
        <span>计划</span>
        <span className="cc-agent-plan-count">
          {done}/{steps.length}
        </span>
      </div>
      <ol>
        {steps.map((step) => (
          <li key={step.key} className={`is-${step.state}`}>
            <span className="cc-agent-plan-box">
              {step.state === 'done' ? (
                <Check size={10} />
              ) : step.state === 'doing' && block.state === 'active' ? (
                <span className="cc-agent-spin" />
              ) : null}
            </span>
            <span>{step.title}</span>
            {step.state === 'skipped' && (
              <span className="cc-agent-row-meta">已跳过</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}

// Where earlier turns became a summary. The conversation above it is still
// all there; what changed is what the assistant carries from here on.
function CompactionDivider({ block }: { block: AgentBlock }) {
  const open = useOpen(block.id) ?? false
  const manual = block.payload.trigger === 'manual'
  const before = Number(block.payload.tokens_before) || 0
  const after = Number(block.payload.tokens_after) || 0
  const summary = text(block.payload.summary)
  if (block.state === 'running')
    return (
      <div className="cc-agent-compaction is-running" role="status">
        <span className="cc-agent-compaction-label cc-agent-shimmer">
          正在整理上下文…
        </span>
      </div>
    )
  if (block.state !== 'complete')
    return (
      <div className="cc-agent-compaction is-quiet" role="status">
        <span className="cc-agent-compaction-label">
          {text(block.payload.message) || '上下文整理未完成'}
        </span>
      </div>
    )
  return (
    <div className="cc-agent-compaction">
      <button
        className="cc-agent-compaction-label"
        aria-expanded={open}
        onClick={() => setOpen(block.id, !open)}
        title="展开查看交接摘要"
      >
        <FoldVertical size={13} />
        <span>
          上下文已压缩 · {manual ? '手动' : '自动'}
          {before > 0 && after > 0 && (
            <> · 约 {tokenLabel(before)} → {tokenLabel(after)} token</>
          )}
        </span>
        <Chevron open={open} />
      </button>
      {open && (
        <div className="cc-agent-compaction-summary">
          {text(block.payload.focus) && (
            <p className="cc-agent-peek">保留重点：{text(block.payload.focus)}</p>
          )}
          <AgentMarkdown source={summary} />
          <p className="cc-agent-peek">
            对话很长时，较早的细节可能不准确；助手需要时会回看原文。
          </p>
        </div>
      )}
    </div>
  )
}

// One block. A block object is replaced only when it changes, so a streamed
// answer re-renders its own block and nothing else.
export const BlockView = memo(function BlockView({
  block,
}: {
  block: AgentBlock
}) {
  let body: ReactNode
  if (!renderable(block))
    body = <p className="cc-agent-peek">此内容需要更新页面后查看</p>
  else if (block.type === 'text')
    body = (
      <AgentMarkdown
        source={text(block.payload.markdown)}
        streaming={block.state === 'streaming'}
      />
    )
  else if (block.type === 'thinking') body = <ThinkingRow block={block} />
  else if (block.type === 'tool') body = <ToolRow block={block} />
  else if (block.type === 'plan') body = <PlanCard block={block} />
  else if (block.type === 'compaction') body = <CompactionDivider block={block} />
  else if (block.type === 'input') body = <InputMessage block={block} />
  else body = <p className="cc-agent-note">{text(block.payload.message)}</p>
  return (
    <div
      className="cc-agent-block"
      data-block={block.id}
      data-type={block.type}
      data-state={block.state}
    >
      {body}
    </div>
  )
})

// 运行中插进来的一条：和对话里的用户消息一样画。运行在助手读到它之前就结束了，
// 照实说出来，不让人以为它被回答了。
function InputMessage({ block }: { block: AgentBlock }) {
  const { titleOf } = useContext(AgentTurnContext)
  const payload = block.payload as unknown as InputPayload
  const parts = messageParts(payload.body.blocks, titleOf ?? (() => undefined))
  return (
    <>
      <UserMessage parts={parts} />
      {block.state === 'interrupted' && (
        <p className="cc-agent-note">助手没有读到这条</p>
      )}
    </>
  )
}

// What the creator sent: their words, with what they referenced as chips. A
// message still on its way is drawn the same, only fainter.
export function UserMessage({
  parts,
  sending = false,
}: {
  parts: MessagePart[]
  sending?: boolean
}) {
  const compact=useDocumentExtension()?.compactActivity
  const summary = compact ? messagePreview(parts) : undefined
  // 选中的物体单独一行，挂在气泡上方。
  const scenes = parts.filter(
    (part): part is Extract<MessagePart, { kind: 'scene' }> =>
      part.kind === 'scene',
  )
  const original = parts.map((part, index) =>
        part.kind==='scene'?null:part.kind==='command'?(
          <span key={index}>
            <span className="cc-agent-command">/{part.command}</span>
            {part.text && ` ${part.text}`}
          </span>
        ):part.kind==='text'?<span key={index}>{part.text}</span>:<AgentReference key={index} part={part}/>
  )
  return (
    <>
      {scenes.map((part, index) => {
        const { label, detail } = selectionLabel(part.names)
        return (
          <div className="cc-agent-user-scene" key={index}>
            <AgentReference
              part={{ kind: 'chip', title: label, scene: true, sceneTitle: '发送时选中的物件', detail }}
              legacySelection
            />
          </div>
        )
      })}
      <div className="cc-agent-user" aria-busy={sending || undefined}>
        {summary?<details className="cc-brief-message"><summary><span>{summary}</span><small>完整消息</small></summary><div>{original}</div></details>:original}
        {sending && <span className="sr-only">发送中</span>}
      </div>
    </>
  )
}

function Segment({
  id,
  blocks,
  settled,
  compact,
}: {
  compact?: boolean
  id: string
  blocks: AgentBlock[]
  settled: boolean
}) {
  // The segment is named after its first block; its own choice needs its own key.
  const key = `segment:${id}`
  const busy = blocks.some((block) => blockTask(block)?.mode === 'background' || blockTask(block)?.state === 'running')
  const fold = compact && !busy
  const open = segmentOpen(useOpen(key), !!fold || settled && !busy)
  const characterBlocks = blocks.filter(
    (block) =>
      block.type === 'tool' &&
      block.state === 'succeeded' &&
      isCharacterToolKey(text(block.payload.tool_key)),
  )
  const rows = blocks.map((block) => <BlockView key={block.id} block={block} />)
  if (!settled && !fold) return <div data-segment={id}>{rows}</div>
  return (
    <div data-segment={id}>
      <button
        className="cc-agent-fold"
        aria-expanded={open}
        onClick={() => setOpen(key, !open)}
      >
        <Chevron open={open} />
        {fold && !settled ? '查看进度 · ' + blocks.filter(b=>b.type==='tool').length+' 次操作' : segmentSummary(blocks)}
      </button>
      {open ? (
        <div className="cc-agent-fold-body">{rows}</div>
      ) : (
        characterBlocks.map((block) => (
          <AgentCharacterCard key={block.id} block={block} />
        ))
      )}
    </div>
  )
}

// The blocks of one run, in the order they happened.
export function RunTurn({ runID, imageRunControl, request, latest, studio }: { studio?: boolean; latest?: boolean; runID: string; imageRunControl?: ImageRunControl; request?: components['schemas']['CreativeAgentMessageBlock'][] }) {
  const { Results, compactActivity, foldActivity, replyDetails, ReplyIssue } = useDocumentExtension() ?? {}
  const { account, taskReadOnly, canvas, chooseTrial } = useContext(AgentTurnContext)
  const view = useAgentRuns((state) => shownRun(state, runID))
  if (!view) return <TurnLoading />
  const items = layout(view.blocks)
  const details = !view.outdated && view.run.state === 'succeeded' ? replyDetails?.(view.blocks) : undefined
  const fold = !view.outdated && view.run.state === 'succeeded' ? foldActivity?.(view.blocks) : undefined
  const tail = items.at(-1)
  const keepLast = !details && tail?.kind === 'block' && tail.block.type === 'text'
  const finished = isFinished(view.run)
  const imageWrites = imageRunControl ? view.blocks.filter(b => imageWriteBlock(b, imageRunControl)) : []
  const { run } = view
  const wrote=compactActivity && view.blocks.some(b=>b.type==='tool'&&b.state==='succeeded'&&sceneWriteTools.has(String(b.payload.tool_key)))
  const rendered = items.map((item, index) =>
        item.kind === 'block' ? (
          !fold && details && item.block.type === 'text' ? (
            <details key={item.block.id} className="cc-turn-history">
              <summary>{details}</summary>
              <BlockView block={item.block} />
            </details>
          ) : (
            <BlockView key={item.block.id} block={item.block} />
          )
        ) : (
          <Segment
            key={item.id}
            id={item.id}
            blocks={item.blocks}
            compact={compactActivity}
            settled={finished || index < items.length - 1}
          />
        ),
      )
  return (
    <div className="cc-agent-turn" data-run={runID} data-state={run.state}>
      {run.trigger_kind === 'background_tool' &&
        <p className="cc-agent-automatic">助手自动继续</p>}
      {fold ? (
        <>
          <details className="cc-turn-history">
            <summary>{fold}</summary>
            {keepLast ? rendered.slice(0,-1) : rendered}
          </details>
          {keepLast && rendered.at(-1)}
        </>
      ) : rendered}
      {view.outdated && (
        <p className="cc-agent-note">助手有新的内容形式，刷新页面后查看。</p>
      )}
      {!view.outdated && account && !taskReadOnly && view.blocks.map(block => {
        const target = imageDecisionPlan(block, runID, finished)
        if (!target) return null
        const title = canvas?.nodes.find(node => node.data.document_id === target.documentID)?.metadata.title
        return <ImagePlanCard key={target.plan.resolution_id} account={account} title={title} {...target}
          composer={target.documentID === imageRunControl?.documentID ? imageRunControl.composer : undefined} />
      })}
      {run.state === 'waiting_input' && !view.outdated && (
        <div className="cc-trial-options">
          {imageTrials(view.blocks, runID).map(trial => (
            <section key={trial.id}>
              <span>试画 {trial.ordinal} · 底稿 v{trial.base}</span>
              {trial.views.length === 0 && <p>尚无回看图</p>}
              {trial.views.map(v => <div key={v.revision}>
                <ObservationShot revision={v.revision} title={'试画 ' + trial.ordinal} />
                <span>{v.backdrop === 'light' ? '浅底' : v.backdrop === 'dark' ? '深底' : '原位合成'}</span>
              </div>)}
              {chooseTrial && !taskReadOnly && <button className="btn is-compact" type="button"
                onClick={() => chooseTrial(runID, trial.ordinal, trial.id)}>填入选择</button>}
            </section>
          ))}
        </div>
      )}
      {!view.outdated && account && !taskReadOnly && imageRunControl?.composer && view.blocks.map(block => {
        const brushes = sharedBrushes(block, runID, imageRunControl.documentID)
        return brushes && <SharedBrushCard key={block.id} account={account} brushes={brushes}
          documentID={imageRunControl.documentID} composer={imageRunControl.composer!} />
      })}
      {imageRunControl && imageWrites.length > 0 &&
        <ImageRunLink runID={runID} active={imageWrites.some(b => b.state === 'running' || blockTask(b)?.state === 'running')}
          onRun={imageRunControl.onRun} />}
      {!view.outdated && Results && canvas && (
        <Results
          studio={studio}
          latest={latest}
          succeeded={run.state === 'succeeded'}
          conversation={run.conversation_id}
          blocks={view.blocks}
          canvas={canvas}
          readOnly={!!taskReadOnly}
          running={!finished}
          request={request}
          sentAt={run.created_at}
        />
      )}
      {finished && (!studio && Results && view.blocks.some(b=>b.type==='tool'&&b.state==='succeeded'&&sceneWriteTools.has(String(b.payload.tool_key)))
        ? <details className="cc-turn-history"><summary>场景改动与撤销</summary><SceneRunChanges runID={runID} blocks={view.blocks}/></details>
        : <SceneRunChanges runID={runID} blocks={view.blocks}/> )}
      {finished && run.state !== 'succeeded' && (
        <p className="cc-agent-note">
          {run.state === 'cancelled' ? (
            wrote ? '已停止 · 已写入的版本仍可回看' : '已停止'
          ) : (
            <>
              {wrote && '场景改动已保留。'}
              {ReplyIssue && canvas && (
                run.error_code === 'creative_model_providers_exhausted' ||
                (replyDetails && (
                  run.error_code === 'creative_run_failed' ||
                  run.error_code === 'creative_model_empty_result'
                ))
              ) ? (
                <ReplyIssue canvas={canvas.id} run={runID} code={run.error_code} latest={latest && !taskReadOnly} />
              ) : wrote && run.error_code === 'creative_llm_budget_exceeded'
                ? '这轮后续回复超出当时可用的模型额度。'
                : runFailure(run.error_code) || '本次执行未能完成'}
            </>
          )}
        </p>
      )}
    </div>
  )
}

// The outline of an answer while its run is still being read.
export function TurnLoading() {
  return (
    <div className="cc-agent-loading-answer" aria-hidden="true">
      <span className="cc-agent-bone" />
      <span className="cc-agent-bone" />
      <span className="cc-agent-bone is-short" />
    </div>
  )
}
