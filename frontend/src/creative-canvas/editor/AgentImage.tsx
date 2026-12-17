import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useStore } from 'zustand'
import { noImage, type ImageComposer } from './imageComposer.ts'
import { ApiError } from '../../api/transport.ts'
import type { ImageRunTarget } from './agentBlocks.ts'
import type { RegionPreview, SharedSelection } from '../../creative-image/state/editRegion.ts'

type SelectionProps = {
  draft: SharedSelection
  thumbnail?: HTMLCanvasElement
  disabled?: boolean
  onRemove: () => void
  onUsageChange?: (usage: SharedSelection['usage']) => void
}

// 只读取本地附件。显示缩略图、切换红膜或移除时都不触发上传。
export function ImageSelectionAttachment({ draft, thumbnail, disabled, onRemove, onUsageChange }: SelectionProps) {
  const [mode, setMode] = useState<RegionPreview>('red')
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const target = canvas.current
    if (!target || draft.signal.aborted) return
    const { width, height, pixels } = draft.preview(mode, 240)
    target.width = width
    target.height = height
    const context = target.getContext('2d')
    if (!context) return
    context.putImageData(new ImageData(pixels, width, height), 0, 0)
    if (mode === 'red') {
      context.globalCompositeOperation = 'destination-over'
      if (thumbnail) context.drawImage(thumbnail, 0, 0, width, height)
      context.fillStyle = '#888'
      context.fillRect(0, 0, width, height)
    }
  }, [draft, thumbnail, mode])

  const limited = useSyncExternalStore(notify => {
    const signal = draft.signal
    signal.addEventListener('abort', notify)
    return () => signal.removeEventListener('abort', notify)
  }, () => draft.usage) === 'limited'
  return (
    <fieldset style={{ margin: 0, minWidth: 0, padding: 8, border: 0 }}>
      <legend>共享选区{draft.binding.documentTitle && ' · ' + draft.binding.documentTitle}{draft.binding.layerName && (draft.binding.documentTitle ? '：' : ' · ') + draft.binding.layerName}{draft.binding.face === 'mask' && ' · 蒙版'}</legend>
      <canvas ref={canvas} aria-label={mode === 'red' ? '红色表示选区外' : '白色表示选区内'}
        style={{ display: 'block', width: '100%', maxHeight: 136, objectFit: 'contain' }} />
      <div role="group" aria-label="选区预览" style={{ display: 'flex', gap: 4, marginBlock: 6 }}>
        <button type="button" className="btn is-compact" aria-pressed={mode === 'red'}
          onClick={() => setMode('red')}>红膜</button>
        <button type="button" className="btn is-compact" aria-pressed={mode === 'gray'}
          onClick={() => setMode('gray')}>灰度</button>
        <button type="button" className="btn is-ghost" style={{ marginLeft: 'auto' }} disabled={disabled}
          onClick={() => { draft.remove(); onRemove() }}>移除</button>
      </div>
      <label>
        <input type="checkbox" checked={limited} disabled={disabled} onChange={e => {
          const usage = e.target.checked ? 'limited' : 'reference'
          draft.changeUsage(usage)
          onUsageChange?.(usage)
        }} />
        仅限选区
      </label>
      <div role="status">
        {limited ? '助手只能修改选区内的内容。' : '此选区仅供参考，助手可以修改选区外的内容。'}
      </div>
    </fieldset>
  )
}

export type ImageRunNotice = { documentID: string; runID: string; open: boolean }
export type ImageRunControl = ImageRunTarget & { composer?: import('./imageComposer.ts').ImageComposer; onRun: (runID: string, open: boolean) => void }

// An activity notification may decorate a layer but never opens a panel.
// Read the real document projection only for an active or explicitly opened run.
export function ImageRunLink({ runID, active, onRun }: {
  runID: string; active: boolean; onRun: ImageRunControl['onRun']
}) {
  return <button type="button" className="btn is-compact" onClick={() => onRun(runID, true)}>
    {active ? '查看图像处理进度' : '查看本轮图像改动'}
  </button>
}

type Plan = NonNullable<import('../../api/schema').components['schemas']['CreativeAgentToolPayload']['image_plan']>
type Request = import('../../creative-image/api.ts').ImageResolutionRequest

export function ImagePlanCard({ account, documentID, title, plan, composer }: {
  account: string; documentID: string; title?: string; plan: Plan; composer?: ImageComposer
}) {
  const [response, setResponse] = useState<'delegated' | 'revoked' | 'stale'>()
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState<Request>()
  const [error, setError] = useState('')
  const review = useStore(composer ?? noImage, s => s.review)
  const conflict = plan.operations.includes('resolve_conflict') || !!plan.strategy
  const state = plan.state === 'revoked' ? 'revoked' : response ?? plan.state ?? 'open'
  const reviewable = review && plan.strategy === 'apply_proposal' && plan.operations.length === 1 &&
    plan.operations[0] === 'resolve_conflict'
  function decision(action: 'delegate' | 'revoke'): Request {
    return {
      operation_id: crypto.randomUUID(), client_created_at: new Date().toISOString(),
      payload: {
        action, at_revision: plan.at_revision,
        ...(action === 'delegate' ? { run_id: plan.run_id, strategy: 'apply_destructive' as const } : {}),
      },
    }
  }
  async function decide(request: Request) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const { decideResolution } = await import('../../creative-image/api.ts')
      const receipt = await decideResolution(account, documentID, plan.resolution_id, request)
      setResponse(receipt.state === 'delegated' ? 'delegated' : 'revoked')
      setRetry(undefined)
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        setRetry(undefined)
        if (error.status === 409 || error.status === 404) setResponse('stale')
        else setError(error.message)
      } else {
        setRetry(request)
        setError('未收到回执，请重试确认')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="cc-agent-task cc-agent-image-plan" aria-label="确认图像操作">
      <strong>{title || '图像文档'} · v{plan.at_revision}</strong>
      <p>{conflict ? '局部合并' : plan.operations.join('、')}</p>
      <div className="cc-agent-image-targets" aria-label="影响范围">
        {plan.targets.map((target, index) => <p key={index}>{target}</p>)}
      </div>
      <p>{conflict ? state === 'delegated' ? '已授权助手按确认范围合并，完成前可撤销授权。' :
        reviewable ? '请核对候选和作用范围，确认后助手才能应用。' : '请打开对应图像文档并完成当前编辑，再核对范围。' :
        '确认仅对本次操作有效，完成前可撤销授权。请保持创意空间打开，关闭图像文档或切换画布不影响处理。'}</p>
      <div className="cc-agent-task-line" role="status">
        {state === 'stale' ? '计划已失效，请让助手重新读取图像' :
          state === 'revoked' ? '已拒绝本次操作' :
          retry ? <button type="button" disabled={busy} className="cc-agent-link" onClick={() => void decide(retry)}>重试确认</button> : (
            <>
              {state === 'open' && conflict && <button type="button" disabled={busy || !reviewable} className="btn is-compact"
                onClick={() => review?.({ resolution_id: plan.resolution_id, run_id: plan.run_id, at_revision: plan.at_revision,
                  onDelegated: () => setResponse('delegated') })}>核对合并范围</button>}
              {state === 'open' && !conflict && <button type="button" disabled={busy} className="btn is-compact"
                onClick={() => void decide(decision('delegate'))}>允许本次操作</button>}
              <button type="button" disabled={busy} className="cc-agent-link"
                onClick={() => void decide(decision('revoke'))}>{state === 'delegated' ? '撤销授权' : '拒绝'}</button>
            </>
          )}
      </div>
      {error && <p className="cc-agent-task-error" role="alert">{error}</p>}
    </section>
  )
}
