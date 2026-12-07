import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { read, send, type CanvasNode, type Content } from './api.ts'
import {
  createEditRunner,
  fitRatio,
  isWholeImage,
  outcomeSummary,
  ratioValue,
  roundBox,
  sourceSize,
  wholeImage,
  type Box,
  type CropRatio,
  type EditLifecycleHooks,
  type EditPhase,
  type EditRequest,
  type EditTransport,
  type ImageEditApplyResult,
  type ImageEditCapabilities,
  type ImageEditRender,
  type Outcome,
  type Size,
} from './imageEditModel.ts'

// 图片编辑的网络适配：把 imageEditModel 的流程接到真实接口上。

let capabilities: Promise<ImageEditCapabilities | null> | null = null

/** 部署的开关与静态策略；读不到时当作未开启，入口不展示。 */
export function useImageEditCapabilities(): ImageEditCapabilities | null {
  const [value, setValue] = useState<ImageEditCapabilities | null>(null)
  useEffect(() => {
    let live = true
    capabilities ??= read<ImageEditCapabilities>('/image-edit-capabilities').catch(() => {
      // 下次挂载再试，不把一次网络失败记成永久关闭。
      capabilities = null
      return null
    })
    void capabilities.then((c) => {
      if (live) setValue(c)
    })
    return () => {
      live = false
    }
  }, [])
  return value
}

export function imageEditTransport(account: string): EditTransport {
  return {
    uuid: () => crypto.randomUUID(),
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms)
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true },
        )
      }),
    create: (body) =>
      send<ImageEditRender>(account, '/image-edit-renders', JSON.stringify(body), body.operation_id),
    get: (id) => read<ImageEditRender>(`/image-edit-renders/${encodeURIComponent(id)}`),
    discard: (id) =>
      send<ImageEditRender>(account, `/image-edit-renders/${encodeURIComponent(id)}/discard`, '{}', crypto.randomUUID()),
    // ApiError 带状态码和错误码；断网等错误没有状态码，流程当作结果未知。
    apply: (canvasID, nodeID, body) =>
      send<ImageEditApplyResult>(
        account,
        `/canvases/${encodeURIComponent(canvasID)}/nodes/${encodeURIComponent(nodeID)}/image-edits/apply`,
        JSON.stringify(body),
        body.operation_id,
      ),
  }
}

/** 一次「应用」的执行者：可取消，关闭界面后仍会把已发出的采用确认完并通知工作区收敛。 */
export function useEditRun(
  account: string,
  onSettled: (o: Outcome) => void,
  hooks?: EditLifecycleHooks,
) {
  const [phase, setPhase] = useState<EditPhase | null>(null)
  const accountRef = useRef(account)
  accountRef.current = account
  const settledRef = useRef(onSettled)
  settledRef.current = onSettled
  const hooksRef = useRef(hooks)
  hooksRef.current = hooks
  const [runner] = useState(() =>
    createEditRunner(() => imageEditTransport(accountRef.current), {
      onPhase: setPhase,
      onSettled: (o) => settledRef.current(o),
      hooks: () => hooksRef.current,
    }),
  )
  useEffect(() => {
    runner.mount()
    return () => runner.unmount()
  }, [runner])
  const run = useCallback(
    (req: EditRequest) => {
      void runner.run(req)
    },
    [runner],
  )
  /** 还在编码或采用前等待时取消并丢弃；返回 false 表示采用已发出，取消不了。 */
  const cancel = useCallback(() => runner.cancel(), [runner])
  return { phase, run, cancel }
}

export type CropSession = {
  nodeID: string
  /** 进入裁切时固定的源图修订。 */
  source: Content
  size: Size
  box: Box
  ratio: CropRatio
  phase: EditPhase | null
  error: { message: string; busyRenderID?: string } | null
}

/** 画布内裁切的会话：进入、调整、取消、应用。同一时间只裁一张图。 */
export function useImageCrop({
  account,
  canvasID,
  dataRevision,
  onNotice,
  onBeforeApply,
  onApplyStarted,
  onApplied,
  onApplyFinished,
  refresh,
}: {
  account: string
  canvasID: string
  dataRevision: (nodeID: string) => string
  onNotice: (message: string) => void
  onBeforeApply?: EditLifecycleHooks['onBeforeApply']
  onApplyStarted?: EditLifecycleHooks['onApplyStarted']
  onApplied?: EditLifecycleHooks['onApplied']
  onApplyFinished?: EditLifecycleHooks['onApplyFinished']
  refresh?: EditLifecycleHooks['refresh']
}) {
  const [session, setSession] = useState<CropSession | null>(null)
  const current = useRef(session)
  current.current = session
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const { phase, run, cancel } = useEditRun(
    account,
    (o) => {
      const s = current.current
      if (o.kind === 'applied') {
        if (mounted.current) setSession(null)
        onNotice(outcomeSummary(o, 'crop'))
        return
      }
      if (!s || !mounted.current) {
        // 裁切界面已经退出或组件已卸载：结果只能用提示告诉摄影师。
        onNotice(outcomeSummary(o, 'crop'))
        return
      }
      setSession({
        ...s,
        error: {
          message: outcomeSummary(o, 'crop'),
          busyRenderID: o.kind === 'failed' ? o.busyRenderID : undefined,
        },
      })
    },
    { onBeforeApply, onApplyStarted, onApplied, onApplyFinished, refresh },
  )
  const start = useCallback((node: CanvasNode) => {
    const size = sourceSize(node.content)
    if (!node.content || !size) return
    setSession({ nodeID: node.id, source: node.content, size, box: wholeImage(size), ratio: 'free', phase: null, error: null })
  }, [])
  const exit = useCallback(() => {
    if (phase && !cancel()) {
      onNotice('裁切结果正在确认，完成后会提示')
    }
    setSession(null)
  }, [phase, cancel, onNotice])
  const setBox = useCallback((box: Box) => setSession((s) => (s ? { ...s, box, error: null } : s)), [])
  const setRatio = useCallback(
    (ratio: CropRatio) =>
      setSession((s) => {
        if (!s) return s
        const r = ratioValue(ratio, s.size)
        return { ...s, ratio, box: r === null ? s.box : fitRatio(s.box, r, s.size), error: null }
      }),
    [],
  )
  const reset = useCallback(() => setSession((s) => (s ? { ...s, ratio: 'free', box: wholeImage(s.size), error: null } : s)), [])
  const apply = useCallback(() => {
    const s = current.current
    if (!mounted.current || !s || phase || isWholeImage(s.box, s.size)) return
    setSession({ ...s, error: null })
    run({
      canvasID,
      nodeID: s.nodeID,
      sourceRevisionID: s.source.id,
      action: 'crop',
      parameters: roundBox(s.box, s.size),
      dataRevision: () => dataRevision(s.nodeID),
    })
  }, [phase, run, canvasID, dataRevision])
  const discardBusy = useCallback(
    (id: string) => {
      void imageEditTransport(account)
        .discard(id)
        .catch(() => undefined)
        .then(apply)
    },
    [account, apply],
  )
  // 同一份会话对象一直传到节点数据里：只在内容变化时换新，避免画布节点反复重算。
  const view = useMemo(() => session && { ...session, phase }, [session, phase])
  return { session: view, start, exit, setBox, setRatio, reset, apply, discardBusy }
}
