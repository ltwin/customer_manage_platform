import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, Columns2, Layers, RotateCcw } from 'lucide-react'
import { generateLayerID, type ImageCanvas, type ImageLayer } from '../creative-image/api.ts'
import type { ImageOperation } from '../creative-image/state/apply.ts'
import { withImageTiles, type DecodedTileBatch, type DecodedTileSlice } from '../creative-image/state/imageDecode.ts'
import type { Selection, SelectionCommand } from '../creative-image/state/selection.ts'
import type { ImageSession } from '../creative-image/state/session.ts'
import {
  VfxComposerDock,
  type Nb3EngineMode,
  type Nb3EngineStatus,
  type Nb3ModelOption,
  type VfxGeneratingPhase,
  type VfxWorkflowStep,
} from './VfxComposerDock.tsx'
import {
  buildDualLayerMasks,
  canvasToPngBlob,
  compositeLiveCandidate,
  loadDemoImage,
  renderAnnotatedGuideDataUrl,
  renderDualMaskOverlayCanvas,
  renderMaskBinaryDataUrl,
  rightEmptyZonePolygon,
  silhouetteToLassoPolygon,
  splitWhiteboxSubjectAndShadow,
} from './vfxCompositeMath.ts'
import {
  DEMO_REFERENCES,
  type Scene3DChannelAPayload,
  type Scene3DChannelBPayload,
  type VfxAgentCommand,
  type VfxLayerCarrier,
  type VfxReferenceItem,
  type VfxSidecarPass,
  type VfxStage,
} from './vfxTypes.ts'

export type VfxDemoBridge = {
  agentCommand: { seq: number; cmd: VfxAgentCommand } | null
  incomingChannelA: { seq: number; payload: Scene3DChannelAPayload } | null
  incomingChannelB: { seq: number; payload: Scene3DChannelBPayload } | null
  onEnter3D: (plateSnapshotUrl: string, reeditLayer?: { id: string; name: string } | null) => void
  onNb3ReadyChange?: (ready: boolean) => void
  onAgentBusyChange: (busy: boolean) => void
  onAgentNotice: (text: string, actions?: { label: string; cmd: VfxAgentCommand }[]) => void
  onDemoReset: () => void
}

type HookArgs = {
  bridge: VfxDemoBridge | undefined
  sessionRef: React.RefObject<ImageSession | null>
  gpuDevice: GPUDevice | null
  viewportCanvasRef: React.RefObject<HTMLCanvasElement | null>
  activeCanvas: ImageCanvas
  activeLayers: readonly ImageLayer[]
  selection: Selection | null
  executeSelection: (cmd: SelectionCommand | null) => Promise<void>
  selectLayer: (id: string, multi: boolean) => void
  openExport: () => void
  canvasTopLeft: { x: number; y: number }
  canvasScreenW: number
  canvasScreenH: number
}

type Nb3JobSnapshot = {
  jobId: string
  modelId: string
  modelLabel: string
  endpoint: string
  status: 'uploading' | 'running' | 'done' | 'failed'
  message: string
  probeNote: string
  candidates: {
    index: number
    status: 'queued' | 'running' | 'ready' | 'safety_rejected' | 'failed'
    imageUrl?: string
    durationMs?: number
    errorCode?: string
    errorMessage?: string
    billable?: boolean
  }[]
}

async function collectTiles(batches: AsyncIterable<DecodedTileBatch>): Promise<DecodedTileSlice[]> {
  const out: DecodedTileSlice[] = []
  for await (const b of batches) out.push(...b.tiles)
  return out
}

async function urlToJpegOrPngDataUrl(src: string, maxSide = 1200): Promise<string> {
  if (src.startsWith('data:image/png;base64,') || src.startsWith('data:image/jpeg;base64,')) {
    return src
  }
  const img = await loadDemoImage(src)
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height))
  const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale))
  const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  c.getContext('2d')!.drawImage(img, 0, 0, w, h)
  return c.toDataURL('image/jpeg', 0.92)
}

export function useVfxExtension(args: HookArgs) {
  const {
    bridge,
    sessionRef,
    gpuDevice,
    viewportCanvasRef,
    activeCanvas,
    activeLayers,
    selection,
    executeSelection,
    selectLayer,
    openExport,
    canvasTopLeft,
    canvasScreenW,
    canvasScreenH,
  } = args

  const enabled = Boolean(bridge)

  // 工作流核心态
  const [stage, setStage] = useState<VfxStage>('idle')
  const [collapsed, setCollapsed] = useState(false)
  const [references, setReferences] = useState<VfxReferenceItem[]>(() => DEMO_REFERENCES.map((r) => ({ ...r })))
  const [prompt, setPrompt] = useState('在右侧空地按 3D 空间结构植入蓝白街灯路牌和机械邦布，保持现场冷蓝反光与长枪前景遮挡')

  // 双层语义蒙版 + 3D 通道 A 结构联动态
  const [ringWidthPx, setRingWidthPx] = useState(48)
  const [protectSpear, setProtectSpear] = useState(true)
  const [showMaskOverlay, setShowMaskOverlay] = useState(true)
  const [structure3D, setStructure3D] = useState<Scene3DChannelAPayload | null>(null)
  const [show3DContour, setShow3DContour] = useState(false)

  // RunningHub NB3 实机引擎与本地回放切换
  const [engineMode, setEngineMode] = useState<Nb3EngineMode>('nb3-live')
  const [nb3Status, setNb3Status] = useState<Nb3EngineStatus>({
    ready: false,
    loading: true,
    models: [],
    selectedModelId: 'nano-banana-pro',
    endpointHint: '',
    error: null,
  })
  const [batchCount, setBatchCount] = useState<1 | 2>(1)
  const [resolution, setResolution] = useState<'1k' | '2k'>('1k')

  // 生成队列与候选状态
  const [queueProgress, setQueueProgress] = useState(0)
  const [genPhase, setGenPhase] = useState<VfxGeneratingPhase>('uploading')
  const [genElapsedSec, setGenElapsedSec] = useState(0)
  const [genStatusText, setGenStatusText] = useState<string | null>(null)
  const [c1Url, setC1Url] = useState<string | null>(null)
  const [c2Url, setC2Url] = useState<string | null>(null)
  const [c1Ready, setC1Ready] = useState(false)
  const [c2Ready, setC2Ready] = useState(false)
  const [activeScheme, setActiveScheme] = useState<'c1' | 'c2' | 'blend'>('c1')
  const [compBrushActive, setCompBrushActive] = useState(false)
  const [compBrushTarget, setCompBrushTarget] = useState<'c1' | 'c2'>('c2')
  const [compareEnabled, setCompareEnabled] = useState(false)
  const [compareRatio, setCompareRatio] = useState(0.5)
  const [busyCommit, setBusyCommit] = useState(false)

  // 图层元数据（AI 主体 / 估计融合影 / 3D 随行通道）
  const [vfxMetaByLayer, setVfxMetaByLayer] = useState<Record<string, VfxLayerCarrier>>({})
  const [sidecarPass, setSidecarPass] = useState<VfxSidecarPass | null>(null)
  const [shiftBannerLayer, setShiftBannerLayer] = useState<{ id: string; name: string } | null>(null)

  const timersRef = useRef<number[]>([])
  const pollTimerRef = useRef<number | null>(null)
  const elapsedTimerRef = useRef<number | null>(null)
  const activeJobIdRef = useRef<string | null>(null)
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const maskOverlayRef = useRef<HTMLCanvasElement>(null)
  const blendMaskRef = useRef<HTMLCanvasElement | null>(null)
  const brushDragRef = useRef<{ lastX: number; lastY: number } | null>(null)
  const wipeDragRef = useRef(false)
  const lastHandledCmdSeqRef = useRef(0)
  const lastHandledChASeqRef = useRef(0)
  const lastHandledChBSeqRef = useRef(0)

  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) window.clearTimeout(t)
    timersRef.current = []
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current)
      elapsedTimerRef.current = null
    }
  }, [])

  useEffect(() => clearTimers, [clearTimers])

  // 启动时查询本地 RunningHub NB3 实机调用桥可用模型
  useEffect(() => {
    if (!enabled) return
    let live = true
    void fetch('/__cg-demo/nb3/status')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data: { ready?: boolean; defaultModelId?: string; models?: Nb3ModelOption[] }) => {
        if (!live) return
        const ready = Boolean(data.ready)
        const models = data.models ?? []
        const selectedModelId = data.defaultModelId || models[0]?.id || 'nano-banana-pro'
        const selected = models.find((m) => m.id === selectedModelId)
        setNb3Status({
          ready,
          loading: false,
          models,
          selectedModelId,
          endpointHint: selected?.endpoint ?? '',
          error: ready ? null : '未检测到 RUNNINGHUB_API_KEY，已自动切至本地即时回放',
        })
        if (!ready) setEngineMode('local-replay')
        bridge?.onNb3ReadyChange?.(ready)
      })
      .catch(() => {
        if (!live) return
        setNb3Status({
          ready: false,
          loading: false,
          models: [],
          selectedModelId: 'nano-banana-pro',
          endpointHint: '',
          error: '本地 NB3 桥暂未就绪，已切换本地回放模式',
        })
        setEngineMode('local-replay')
        bridge?.onNb3ReadyChange?.(false)
      })
    return () => {
      live = false
    }
  }, [enabled, bridge])

  // 实时计算双层语义蒙版（Selection / 3D 通道 A 投影 + 0–160px 融合外环 + 前景长枪 Holdout + 面部硬锁）
  const dualMasks = useMemo(() => {
    if (!enabled || activeCanvas.width <= 0 || activeCanvas.height <= 0) return null
    const hasInput = Boolean((selection && selection.max > 0) || structure3D?.silhouetteCanvas)
    if (!hasInput && stage === 'idle') return null
    return buildDualLayerMasks({
      width: activeCanvas.width,
      height: activeCanvas.height,
      selection,
      structureSilhouette: structure3D?.silhouetteCanvas ?? null,
      ringWidthPx,
      protectSpear,
      protectFace: true,
    })
  }, [enabled, activeCanvas.width, activeCanvas.height, selection, structure3D, ringWidthPx, protectSpear, stage])

  // 在 2D 视口精确叠加绘制双层语义蒙版与 3D 轮廓校验线
  useEffect(() => {
    const canvas = maskOverlayRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const shouldDrawOverlay = Boolean(
      dualMasks && (stage === 'compose' || stage === 'safety' || dualMasks.faceConflict) && showMaskOverlay,
    )
    const shouldDrawContour = Boolean(show3DContour && structure3D?.contourDataUrl)
    if (!shouldDrawOverlay && !shouldDrawContour) {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    if (dualMasks) {
      renderDualMaskOverlayCanvas(canvas, dualMasks, {
        showOverlay: shouldDrawOverlay,
        contourDataUrl: structure3D?.contourDataUrl ?? null,
        showContour: shouldDrawContour,
      })
    } else if (shouldDrawContour && structure3D?.contourDataUrl) {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      void loadDemoImage(structure3D.contourDataUrl).then((img) => {
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      })
    }
  }, [dualMasks, stage, showMaskOverlay, show3DContour, structure3D])

  // 创作者使用真实套索 L / 选框 M 拉出选区时自动进入配置态
  useEffect(() => {
    if (!enabled) return
    if (selection && selection.max > 0 && stage === 'idle') {
      setStage('compose')
      setCollapsed(false)
    }
  }, [enabled, selection, stage])

  // 监测移动工具 V 拖移 AI 主体层 → 联动标黄主体与估计光影层「需重融」
  useEffect(() => {
    if (!enabled) return
    let shifted: { id: string; name: string } | null = null
    setVfxMetaByLayer((prev) => {
      let dirty = false
      const next = { ...prev }
      for (const layer of activeLayers) {
        const meta = next[layer.id]
        if (meta?.kind === 'ai-insert') {
          const moved =
            Math.abs(layer.offset_x - meta.bakedOffsetX) > 4 ||
            Math.abs(layer.offset_y - meta.bakedOffsetY) > 4
          if (moved && !meta.needsRefuse) {
            next[layer.id] = { ...meta, needsRefuse: true }
            dirty = true
            if (meta.linkedShadowLayerId && next[meta.linkedShadowLayerId]?.kind === 'ai-shadow') {
              const sh = next[meta.linkedShadowLayerId] as Extract<VfxLayerCarrier, { kind: 'ai-shadow' }>
              next[meta.linkedShadowLayerId] = { ...sh, needsRefuse: true }
            }
          }
          if (moved || meta.needsRefuse) {
            shifted = { id: layer.id, name: layer.name }
          }
        }
      }
      return dirty ? next : prev
    })
    setShiftBannerLayer(shifted)
  }, [enabled, activeLayers])

  // 抓取当前真实 2D WebGPU 合成画面（供进入 3D 空间叠底或发送给真实 NB3）
  const captureCurrent2DSnapshot = useCallback(async (): Promise<string> => {
    const vp = viewportCanvasRef.current
    if (vp && canvasScreenW > 10 && canvasScreenH > 10) {
      try {
        const snap = document.createElement('canvas')
        snap.width = activeCanvas.width
        snap.height = activeCanvas.height
        const sctx = snap.getContext('2d')!
        const dpr = window.devicePixelRatio || 1
        sctx.drawImage(
          vp,
          canvasTopLeft.x * dpr,
          canvasTopLeft.y * dpr,
          canvasScreenW * dpr,
          canvasScreenH * dpr,
          0,
          0,
          activeCanvas.width,
          activeCanvas.height,
        )
        // 检查是否非空黑帧
        const sample = sctx.getImageData(Math.floor(activeCanvas.width / 2), Math.floor(activeCanvas.height / 2), 1, 1).data
        if (sample[3]! > 0) {
          return snap.toDataURL('image/jpeg', 0.92)
        }
      } catch {
        // 回退原片底图
      }
    }
    return urlToJpegOrPngDataUrl('/cg-demo-assets/base-plate.jpg')
  }, [viewportCanvasRef, activeCanvas.width, activeCanvas.height, canvasTopLeft.x, canvasTopLeft.y, canvasScreenW, canvasScreenH])

  // 通过真实 ImageEditor 的 WebGPU 512×512 管线写入新图层或原位更新既有图层
  const stageBlobToManifest = useCallback(
    async (blob: Blob) => {
      const session = sessionRef.current
      if (!session) throw new Error('图像会话未就绪')
      const { decoded, tiles } = await withImageTiles(blob, gpuDevice, undefined, async (size, batches) => ({
        decoded: size,
        tiles: await collectTiles(batches),
      }))
      const manifestID = await session.stagePixels({ x: 0, y: 0, ...decoded }, tiles, 512)
      return { decoded, manifestID }
    },
    [sessionRef, gpuDevice],
  )

  const commitLayersBatch = useCallback(
    async (
      label: string,
      entries: {
        name: string
        blob: Blob
        blendMode?: ImageLayer['blend_mode']
        opacity?: number
        colorTag?: ImageLayer['color_tag']
        meta: (layerId: string) => VfxLayerCarrier
      }[],
    ): Promise<string[]> => {
      const session = sessionRef.current
      if (!session || entries.length === 0) return []
      setBusyCommit(true)
      try {
        let nextOrder = activeLayers.reduce((m, l) => Math.max(m, l.order), 1000)
        const layersToAdd: ImageLayer[] = []
        const metasToSet: Record<string, VfxLayerCarrier> = {}
        for (const entry of entries) {
          const { decoded, manifestID } = await stageBlobToManifest(entry.blob)
          nextOrder += 100
          const layerId = generateLayerID()
          layersToAdd.push({
            id: layerId,
            kind: 'pixel',
            name: entry.name,
            parent_id: null,
            order: nextOrder,
            visible: true,
            blend_mode: entry.blendMode ?? 'normal',
            opacity: entry.opacity ?? 1,
            fill_opacity: 1,
            color_tag: entry.colorTag ?? 'blue',
            locked_position: false,
            locked_all: false,
            offset_x: 0,
            offset_y: 0,
            pixel_bounds: { x: 0, y: 0, width: decoded.width, height: decoded.height },
            manifest_root_id: manifestID,
          })
          metasToSet[layerId] = entry.meta(layerId)
        }
        const ops: ImageOperation[] = [{ op: 'add_layers', layers: layersToAdd }]
        await session.commitOps({ label, ops })
        setVfxMetaByLayer((prev) => ({ ...prev, ...metasToSet }))
        const topId = layersToAdd[layersToAdd.length - 1]!.id
        selectLayer(topId, false)
        return layersToAdd.map((l) => l.id)
      } finally {
        setBusyCommit(false)
      }
    },
    [sessionRef, activeLayers, stageBlobToManifest, selectLayer],
  )

  const handleQuickSelectRight = useCallback(async () => {
    await executeSelection({
      type: 'draw',
      shape: {
        kind: 'lasso',
        points: rightEmptyZonePolygon(activeCanvas.width, activeCanvas.height),
      },
      op: 'replace',
      feather: 12,
    })
    setShowMaskOverlay(true)
    setStage('compose')
    setCollapsed(false)
  }, [executeSelection, activeCanvas.width, activeCanvas.height])

  const resetBlendMask = useCallback(() => {
    const c = document.createElement('canvas')
    c.width = activeCanvas.width
    c.height = activeCanvas.height
    blendMaskRef.current = c
  }, [activeCanvas.width, activeCanvas.height])

  // 绘制原地候选预览（支持真实 NB3 URL 与本地回放 URL，严格经由双层蒙版像素锁定）
  const redrawLivePreview = useCallback(async () => {
    const canvas = previewCanvasRef.current
    if (!canvas) return
    const showPreview = (stage === 'review' || (stage === 'generating' && c1Ready)) && Boolean(c1Url)
    if (!showPreview || !c1Url) {
      const ctx = canvas.getContext('2d')
      ctx?.clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    const masks =
      dualMasks ??
      buildDualLayerMasks({
        width: activeCanvas.width,
        height: activeCanvas.height,
        selection,
        structureSilhouette: structure3D?.silhouetteCanvas ?? null,
        ringWidthPx,
        protectSpear,
        protectFace: true,
      })
    const patch = await compositeLiveCandidate({
      width: activeCanvas.width,
      height: activeCanvas.height,
      primaryUrl: c1Url,
      secondaryUrl: c2Url,
      scheme: activeScheme,
      finalEditableMaskCanvas: masks.finalEditableMaskCanvas,
      blendMaskCanvas: blendMaskRef.current,
    })
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(patch, 0, 0, canvas.width, canvas.height)
  }, [
    stage,
    c1Ready,
    c1Url,
    c2Url,
    dualMasks,
    activeCanvas.width,
    activeCanvas.height,
    selection,
    structure3D,
    ringWidthPx,
    protectSpear,
    activeScheme,
  ])

  useEffect(() => {
    if (!enabled) return
    void redrawLivePreview()
  }, [enabled, redrawLivePreview])

  // 本地零消耗回放生成（便于无余额/离线验证全部交互）
  const startLocalReplayGenerate = useCallback(
    (forceCount?: 1 | 2) => {
      clearTimers()
      resetBlendMask()
      const count = forceCount ?? batchCount
      setStage('generating')
      setCollapsed(false)
      setC1Ready(false)
      setC2Ready(false)
      setC1Url(null)
      setC2Url(null)
      setActiveScheme('c1')
      setCompBrushActive(false)
      setGenPhase('running-1')
      setGenElapsedSec(0)
      setGenStatusText('本地回放模式 · 正在生成第 1 版像素对齐候选（零 API 消耗）…')
      setQueueProgress(22)

      timersRef.current.push(
        window.setTimeout(() => {
          setC1Url('/cg-demo-assets/cand-1-street.jpg')
          setC1Ready(true)
          setGenElapsedSec(1)
          if (count === 1) {
            setQueueProgress(100)
            setGenPhase('finalizing')
            setStage('review')
          } else {
            setQueueProgress(58)
            setGenPhase('running-2')
            setGenStatusText('第 1 版已直接贴合显示 · 第 2 版串行生成中…')
          }
        }, 700),
      )

      if (count === 2) {
        timersRef.current.push(
          window.setTimeout(() => {
            setC2Url('/cg-demo-assets/cand-2-beacon.jpg')
            setC2Ready(true)
            setQueueProgress(100)
            setGenElapsedSec(2)
            setGenPhase('finalizing')
            setStage('review')
          }, 1650),
        )
      }
    },
    [clearTimers, resetBlendMask, batchCount],
  )

  // 真实 RunningHub NB3 / Nano Banana / GPT-2.6 实机调用
  const startLiveNb3Generate = useCallback(
    async (opts: { localCropHint?: boolean } = {}) => {
      clearTimers()
      resetBlendMask()
      setStage('generating')
      setCollapsed(false)
      setC1Ready(false)
      setC2Ready(false)
      setC1Url(null)
      setC2Url(null)
      setActiveScheme('c1')
      setCompBrushActive(false)
      setGenPhase('uploading')
      setGenElapsedSec(0)
      setQueueProgress(12)
      setGenStatusText('正在准备原片、双层蒙版引导图、3D 通道参考并上传至 RunningHub…')

      const startedAt = Date.now()
      elapsedTimerRef.current = window.setInterval(() => {
        setGenElapsedSec(Math.floor((Date.now() - startedAt) / 1000))
      }, 1000)

      try {
        const masks =
          dualMasks ??
          buildDualLayerMasks({
            width: activeCanvas.width,
            height: activeCanvas.height,
            selection,
            structureSilhouette: structure3D?.silhouetteCanvas ?? null,
            ringWidthPx,
            protectSpear,
            protectFace: true,
          })

        const baseImageDataUrl = await captureCurrent2DSnapshot()
        const baseImg = await loadDemoImage(baseImageDataUrl)
        const visualOverlayDataUrl = renderAnnotatedGuideDataUrl(baseImg, masks)
        const maskImageDataUrl = renderMaskBinaryDataUrl(masks.finalEditableMaskCanvas)

        const egressRefs = references.filter((r) => r.egress)
        const encodedRefs = await Promise.all(
          egressRefs.map(async (r) => ({
            name: r.name,
            intent: r.intent,
            dataUrl: await urlToJpegOrPngDataUrl(r.thumb, 1024),
          })),
        )

        const payload = {
          modelId: nb3Status.selectedModelId,
          prompt,
          aspectRatio: '3:2',
          resolution,
          count: batchCount,
          baseImageDataUrl,
          maskImageDataUrl,
          visualOverlayDataUrl,
          structure3D: structure3D
            ? {
                clayDataUrl: structure3D.clayDataUrl,
                depthDataUrl: structure3D.depthDataUrl,
                strictLock: structure3D.strictLock,
              }
            : null,
          references: encodedRefs,
          localCropHint: opts.localCropHint ?? false,
        }

        const createRes = await fetch('/__cg-demo/nb3/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const created = (await createRes.json()) as { jobId?: string; error?: string }
        if (!createRes.ok || !created.jobId) {
          throw new Error(created.error || `提交失败（HTTP ${createRes.status}）`)
        }
        activeJobIdRef.current = created.jobId

        const poll = async () => {
          if (activeJobIdRef.current !== created.jobId) return
          const r = await fetch(`/__cg-demo/nb3/jobs/${encodeURIComponent(created.jobId!)}`)
          if (!r.ok) throw new Error(`轮询失败（HTTP ${r.status}）`)
          const snap = (await r.json()) as Nb3JobSnapshot

          const cand1 = snap.candidates[0]
          const cand2 = snap.candidates[1]

          if (snap.status === 'uploading') {
            setGenPhase('uploading')
            setQueueProgress(24)
            setGenStatusText(`${snap.modelLabel} · ${snap.message}`)
          } else {
            if (cand1?.status === 'ready' && cand1.imageUrl) {
              setC1Url(cand1.imageUrl)
              setC1Ready(true)
            }
            if (cand2?.status === 'ready' && cand2.imageUrl) {
              setC2Url(cand2.imageUrl)
              setC2Ready(true)
            }
            if (cand1?.status === 'running') {
              setGenPhase('running-1')
              setQueueProgress(46)
            } else if (cand2?.status === 'running') {
              setGenPhase('running-2')
              setQueueProgress(78)
            }
            const secText = cand1?.durationMs ? ` · 首张 ${(cand1.durationMs / 1000).toFixed(1)}s` : ''
            setGenStatusText(`${snap.modelLabel} · ${snap.message}${secText}（${snap.probeNote}）`)
          }

          if (snap.status === 'done') {
            clearTimers()
            setQueueProgress(100)
            setGenPhase('finalizing')
            setStage('review')
            return
          }
          if (snap.status === 'failed') {
            clearTimers()
            if (cand1?.status === 'safety_rejected') {
              setStage('safety')
              setGenStatusText(cand1.errorMessage || '云端内容安全拦截，已确认 0 扣费')
            } else {
              setStage('compose')
              setNb3Status((prev) => ({
                ...prev,
                error: snap.message || cand1?.errorMessage || '实机调用失败，可切本地回放继续体验',
              }))
            }
            return
          }

          pollTimerRef.current = window.setTimeout(() => {
            void poll().catch((err) => {
              clearTimers()
              setStage('compose')
              setNb3Status((prev) => ({
                ...prev,
                error: err instanceof Error ? err.message : '实机轮询异常',
              }))
            })
          }, 1100)
        }

        await poll()
      } catch (err) {
        clearTimers()
        setStage('compose')
        setNb3Status((prev) => ({
          ...prev,
          error: err instanceof Error ? err.message : '提交真实 RunningHub 任务失败',
        }))
      }
    },
    [
      clearTimers,
      resetBlendMask,
      dualMasks,
      activeCanvas.width,
      activeCanvas.height,
      selection,
      structure3D,
      ringWidthPx,
      protectSpear,
      captureCurrent2DSnapshot,
      references,
      nb3Status.selectedModelId,
      prompt,
      resolution,
      batchCount,
    ],
  )

  const startGenerate = useCallback(
    (opts?: { localCropHint?: boolean }) => {
      setNb3Status((prev) => ({ ...prev, error: null }))
      if (engineMode === 'nb3-live' && nb3Status.ready) {
        void startLiveNb3Generate(opts)
      } else {
        startLocalReplayGenerate()
      }
    },
    [engineMode, nb3Status.ready, startLiveNb3Generate, startLocalReplayGenerate],
  )

  const handleStopRemaining = useCallback(() => {
    const jobId = activeJobIdRef.current
    if (jobId) {
      void fetch(`/__cg-demo/nb3/jobs/${encodeURIComponent(jobId)}/stop`, { method: 'POST' })
    }
    clearTimers()
    setQueueProgress(100)
    if (c1Ready) setStage('review')
    else setStage('compose')
  }, [clearTimers, c1Ready])

  const handleCancelGenerate = useCallback(() => {
    const jobId = activeJobIdRef.current
    if (jobId) {
      activeJobIdRef.current = null
      void fetch(`/__cg-demo/nb3/jobs/${encodeURIComponent(jobId)}/stop`, { method: 'POST' })
    }
    clearTimers()
    setStage('compose')
  }, [clearTimers])

  // 诚实白盒两层落入真实 WebGPU 图层栈（AI 主体层 + 独立估计地面反光与接触影层）
  const handleCommitAiLayer = useCallback(async () => {
    if (!c1Url) return
    const masks =
      dualMasks ??
      buildDualLayerMasks({
        width: activeCanvas.width,
        height: activeCanvas.height,
        selection,
        structureSilhouette: structure3D?.silhouetteCanvas ?? null,
        ringWidthPx,
        protectSpear,
        protectFace: true,
      })

    const mergedPatch = await compositeLiveCandidate({
      width: activeCanvas.width,
      height: activeCanvas.height,
      primaryUrl: c1Url,
      secondaryUrl: c2Url,
      scheme: activeScheme,
      finalEditableMaskCanvas: masks.finalEditableMaskCanvas,
      blendMaskCanvas: blendMaskRef.current,
    })

    // 将融合后预览图还原为完整画幅以供低频光照比值白盒拆分
    const baseImg = await loadDemoImage('/cg-demo-assets/base-plate.jpg')
    const fullGenerated = document.createElement('canvas')
    fullGenerated.width = activeCanvas.width
    fullGenerated.height = activeCanvas.height
    const fgCtx = fullGenerated.getContext('2d')!
    fgCtx.drawImage(baseImg, 0, 0, activeCanvas.width, activeCanvas.height)
    fgCtx.drawImage(mergedPatch, 0, 0)
    const genImg = await loadDemoImage(fullGenerated.toDataURL('image/png'))

    const { subjectCanvas, shadowCanvas } = splitWhiteboxSubjectAndShadow({
      baseCanvas: baseImg,
      generatedImg: genImg,
      masks,
      width: activeCanvas.width,
      height: activeCanvas.height,
    })

    const [shadowBlob, subjectBlob] = await Promise.all([
      canvasToPngBlob(shadowCanvas),
      canvasToPngBlob(subjectCanvas),
    ])

    const subjectLabel =
      activeScheme === 'c1'
        ? engineMode === 'nb3-live'
          ? '右侧植入主体（实机 NB）'
          : '右侧街灯与邦布'
        : activeScheme === 'c2'
          ? '右侧能量信标'
          : '右侧局部拼合主体'

    let shadowLayerId = ''
    await commitLayersBatch(`白盒落层 · ${subjectLabel}`, [
      {
        name: '右侧地面反光与接触影',
        blob: shadowBlob,
        blendMode: 'multiply',
        opacity: 0.86,
        colorTag: 'gray',
        meta: (id) => {
          shadowLayerId = id
          return {
            kind: 'ai-shadow',
            label: '右侧地面反光与接触影',
            linkedSubjectLayerId: '',
          }
        },
      },
      {
        name: subjectLabel,
        blob: subjectBlob,
        blendMode: 'normal',
        opacity: 1,
        colorTag: 'blue',
        meta: () => ({
          kind: 'ai-insert',
          label: subjectLabel,
          bakedOffsetX: 0,
          bakedOffsetY: 0,
          linkedHoldout: protectSpear,
          ringWidthPx,
          has3DAnchor: Boolean(structure3D),
          linkedShadowLayerId: shadowLayerId || null,
          scheme: activeScheme,
        }),
      },
    ])

    await executeSelection(null)
    setCompBrushActive(false)
    setShow3DContour(false)
    setStage('idle')
  }, [
    c1Url,
    c2Url,
    dualMasks,
    activeCanvas.width,
    activeCanvas.height,
    selection,
    structure3D,
    ringWidthPx,
    protectSpear,
    activeScheme,
    engineMode,
    commitLayersBatch,
    executeSelection,
  ])

  const enter3DSpace = useCallback(
    async (reeditLayer?: { id: string; name: string } | null) => {
      const snap = await captureCurrent2DSnapshot()
      setSidecarPass(null)
      setCompareEnabled(false)
      bridge?.onEnter3D(snap, reeditLayer ?? null)
    },
    [captureCurrent2DSnapshot, bridge],
  )

  const handleReedit3DLayer = useCallback(
    (layerId: string, layerName: string) => {
      void enter3DSpace({ id: layerId, name: layerName })
    },
    [enter3DSpace],
  )

  // 接收来自真实 3D SceneEditor 的通道 A（3D 白模 + 深度图 + 2D 轮廓投影选区）
  useEffect(() => {
    const incoming = bridge?.incomingChannelA
    if (!incoming || incoming.seq === lastHandledChASeqRef.current) return
    lastHandledChASeqRef.current = incoming.seq
    const payload = incoming.payload
    setStructure3D(payload)
    setShowMaskOverlay(true)
    setShow3DContour(true)
    setStage('compose')
    setCollapsed(false)
    const poly = silhouetteToLassoPolygon(payload.silhouetteCanvas)
    if (poly.length >= 3) {
      void executeSelection({
        type: 'draw',
        shape: { kind: 'lasso', points: poly },
        op: 'replace',
        feather: 10,
      })
    }
  }, [bridge?.incomingChannelA, executeSelection])

  // 接收来自真实 3D SceneEditor 的通道 B（透明物理浅景深 RGBA + 可选独立接触影 + 真 Depth/Normal 随行通道）
  useEffect(() => {
    const incoming = bridge?.incomingChannelB
    if (!incoming || incoming.seq === lastHandledChBSeqRef.current) return
    lastHandledChBSeqRef.current = incoming.seq
    const payload = incoming.payload

    void (async () => {
      const session = sessionRef.current
      if (!session) return

      const meta3D: VfxLayerCarrier = {
        kind: '3d-prop',
        propName: payload.propName,
        focalMm: payload.focalMm,
        fStop: payload.fStop,
        dofEnabled: payload.dofEnabled,
        scope: payload.scope,
        depthDataUrl: payload.depthDataUrl,
        normalDataUrl: payload.normalDataUrl,
        sceneDocId: payload.sceneDocId,
        cameraId: payload.cameraId,
      }

      // 若是从 LayerDock 点「回 3D 空间重调」返回，则原位更新该既有图层像素（保留顺序/透明度/蒙版/调整层）
      if (payload.targetLayerId && activeLayers.some((l) => l.id === payload.targetLayerId)) {
        setBusyCommit(true)
        try {
          const { decoded, manifestID } = await stageBlobToManifest(payload.rgbaBlob)
          const ops: ImageOperation[] = [
            {
              op: 'set_layer_pixels',
              id: payload.targetLayerId,
              manifest_root_id: manifestID,
              pixel_bounds: { x: 0, y: 0, width: decoded.width, height: decoded.height },
            },
          ]
          await session.commitOps({ label: `同步刷新 3D 图层 · ${payload.layerName}`, ops })
          setVfxMetaByLayer((prev) => ({ ...prev, [payload.targetLayerId!]: meta3D }))
          selectLayer(payload.targetLayerId, false)
        } finally {
          setBusyCommit(false)
        }
        return
      }

      const entries: Parameters<typeof commitLayersBatch>[1] = []
      if (payload.shadowCanvas) {
        const shBlob = await canvasToPngBlob(payload.shadowCanvas)
        entries.push({
          name: `${payload.layerName} · 接触影`,
          blob: shBlob,
          blendMode: 'multiply',
          opacity: 0.72,
          colorTag: 'gray',
          meta: () => ({
            kind: 'ai-shadow',
            label: `${payload.layerName} · 接触影`,
            linkedSubjectLayerId: '',
          }),
        })
      }
      entries.push({
        name: payload.layerName,
        blob: payload.rgbaBlob,
        blendMode: 'normal',
        opacity: 1,
        colorTag: 'green',
        meta: () => meta3D,
      })

      await commitLayersBatch(`置入 3D 通道 B · ${payload.layerName}`, entries)
      setStage('idle')
    })()
  }, [bridge?.incomingChannelB, sessionRef, activeLayers, stageBlobToManifest, selectLayer, commitLayersBatch])

  // 响应共享 AI 助手指令
  useEffect(() => {
    const cmdWrap = bridge?.agentCommand
    if (!bridge || !cmdWrap || cmdWrap.seq === lastHandledCmdSeqRef.current) return
    lastHandledCmdSeqRef.current = cmdWrap.seq
    const { cmd } = cmdWrap

    if (cmd.type === 'open-3d' || cmd.type === 'autopilot-step-3d-a' || cmd.type === 'autopilot-step-3d-b') {
      void enter3DSpace(null)
      if (cmd.type === 'autopilot-step-3d-a') {
        bridge.onAgentNotice('已进入真实「3D 空间」！右侧街灯/路牌与机械邦布粗模已按 50mm 低机位对齐你的 2D 场照。你可以自由拖动、旋转或调焦，满意后点底部「通道 A · 送结构+深度给 NB3」带回 2D 引导重绘。')
      } else if (cmd.type === 'autopilot-step-3d-b') {
        bridge.onAgentNotice('已切到真实「3D 空间」！左下角蓝白反光锥正处于 50mm f/1.4 真物理浅景深虚焦区，你可在右侧属性栏调整光圈/对焦或拖改位置，点底部白色主钮「通道 B · 渲染透明前景落入 2D」即可直落顶层并附带 Depth/Normal 通道。')
      }
      return
    }
    if (cmd.type === 'open-export') {
      openExport()
      return
    }
    if (cmd.type === 'toggle-compare') {
      setCompareEnabled((v) => !v)
      return
    }
    if (cmd.type === 'trigger-safety') {
      setStage('safety')
      setCollapsed(false)
      return
    }
    if (cmd.type === 'reset-demo') {
      bridge.onDemoReset()
      return
    }
    if (cmd.type === 'autopilot-step-nb3') {
      void (async () => {
        if (!selection || selection.max === 0) await handleQuickSelectRight()
        startGenerate()
      })()
      return
    }
    if (cmd.type === 'autopilot-full') {
      bridge.onAgentBusyChange(true)
      bridge.onAgentNotice('收到！我先用本地快速闭环为你演示完整 0→1 流程（圈选双层蒙版 → 保护前景长枪 → 流式双版生成 → 诚实白盒双层落图），接着带你进入真实「3D 空间」加物理虚焦前景：')
      void (async () => {
        await handleQuickSelectRight()
        startLocalReplayGenerate(2)
        window.setTimeout(() => {
          void (async () => {
            const masks = buildDualLayerMasks({
              width: activeCanvas.width,
              height: activeCanvas.height,
              selection: null,
              structureSilhouette: structure3D?.silhouetteCanvas ?? null,
              ringWidthPx,
              protectSpear: true,
              protectFace: true,
            })
            const baseImg = await loadDemoImage('/cg-demo-assets/base-plate.jpg')
            const genImg = await loadDemoImage('/cg-demo-assets/cand-1-street.jpg')
            const { subjectCanvas, shadowCanvas } = splitWhiteboxSubjectAndShadow({
              baseCanvas: baseImg,
              generatedImg: genImg,
              masks,
              width: activeCanvas.width,
              height: activeCanvas.height,
            })
            const [shBlob, subBlob] = await Promise.all([
              canvasToPngBlob(shadowCanvas),
              canvasToPngBlob(subjectCanvas),
            ])
            let shId = ''
            await commitLayersBatch('AI 带跑 · 白盒双层落图', [
              {
                name: '右侧地面反光与接触影',
                blob: shBlob,
                blendMode: 'multiply',
                opacity: 0.86,
                colorTag: 'gray',
                meta: (id) => {
                  shId = id
                  return { kind: 'ai-shadow', label: '右侧地面反光与接触影', linkedSubjectLayerId: '' }
                },
              },
              {
                name: '右侧街灯与邦布',
                blob: subBlob,
                blendMode: 'normal',
                opacity: 1,
                colorTag: 'blue',
                meta: () => ({
                  kind: 'ai-insert',
                  label: '右侧街灯与邦布',
                  bakedOffsetX: 0,
                  bakedOffsetY: 0,
                  linkedHoldout: true,
                  ringWidthPx,
                  has3DAnchor: Boolean(structure3D),
                  linkedShadowLayerId: shId || null,
                  scheme: 'c1',
                }),
              },
            ])
            await executeSelection(null)
            setStage('idle')
            bridge.onAgentBusyChange(false)
            bridge.onAgentNotice(
              '已将「右侧街灯与邦布（AI 主体）」与「右侧地面反光与接触影（估计融合 · 正片叠底）」分别落入真实图层栈！现在你可以：1）关掉阴影层眼睛看独立光影效果；2）拖移主体层触发「需重融」；3）点下面进入真实「3D 空间」落入物理虚焦前景反光锥！',
              [
                { label: '进入「3D 空间」落入物理虚焦前景（通道 B）', cmd: { type: 'autopilot-step-3d-b' } },
                { label: '拉帘对比原片', cmd: { type: 'toggle-compare' } },
              ],
            )
          })()
        }, 1900)
      })()
    }
  }, [
    bridge,
    enter3DSpace,
    openExport,
    selection,
    handleQuickSelectRight,
    startGenerate,
    startLocalReplayGenerate,
    activeCanvas.width,
    activeCanvas.height,
    structure3D,
    ringWidthPx,
    commitLayersBatch,
    executeSelection,
  ])

  // 局部拼合画笔涂抹（Comping Brush）
  const paintCompAtClient = (clientX: number, clientY: number, isStart: boolean) => {
    const c = previewCanvasRef.current
    if (!c || !blendMaskRef.current) return
    const rect = c.getBoundingClientRect()
    const x = ((clientX - rect.left) / rect.width) * activeCanvas.width
    const y = ((clientY - rect.top) / rect.height) * activeCanvas.height
    const last = isStart ? { lastX: x, lastY: y } : brushDragRef.current ?? { lastX: x, lastY: y }
    const ctx = blendMaskRef.current.getContext('2d')!
    ctx.save()
    ctx.lineWidth = 104
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.filter = 'blur(12px)'
    ctx.globalCompositeOperation = compBrushTarget === 'c2' ? 'source-over' : 'destination-out'
    ctx.strokeStyle = '#ffffff'
    ctx.beginPath()
    ctx.moveTo(last.lastX, last.lastY)
    ctx.lineTo(x, y)
    ctx.stroke()
    ctx.restore()
    brushDragRef.current = { lastX: x, lastY: y }
    if (activeScheme !== 'blend') setActiveScheme('blend')
    void redrawLivePreview()
  }

  const handleRefuseAiLayer = useCallback(
    (layerId: string) => {
      const layer = activeLayers.find((l) => l.id === layerId)
      if (!layer) return
      setVfxMetaByLayer((prev) => {
        const cur = prev[layerId]
        if (!cur || cur.kind !== 'ai-insert') return prev
        const next: Record<string, VfxLayerCarrier> = {
          ...prev,
          [layerId]: {
            ...cur,
            bakedOffsetX: layer.offset_x,
            bakedOffsetY: layer.offset_y,
            needsRefuse: false,
          },
        }
        if (cur.linkedShadowLayerId && next[cur.linkedShadowLayerId]?.kind === 'ai-shadow') {
          const sh = next[cur.linkedShadowLayerId] as Extract<VfxLayerCarrier, { kind: 'ai-shadow' }>
          next[cur.linkedShadowLayerId] = { ...sh, needsRefuse: false }
        }
        return next
      })
      setShiftBannerLayer(null)
    },
    [activeLayers],
  )

  const handleJumpStep = useCallback(
    (step: VfxWorkflowStep) => {
      if (step === '3d-structure') {
        void enter3DSpace(null)
      } else if (step === 'dual-mask') {
        setShowMaskOverlay(true)
        setCollapsed(false)
        if (!selection || selection.max === 0) void handleQuickSelectRight()
        else setStage('compose')
      } else if (step === 'nb3-repaint') {
        setCollapsed(false)
        if (!selection || selection.max === 0) void handleQuickSelectRight()
        else setStage('compose')
      } else if (step === 'whitebox-commit') {
        if (c1Ready) setStage('review')
        else if (!selection || selection.max === 0) void handleQuickSelectRight()
        else setStage('compose')
      } else if (step === '3d-fg-export') {
        void enter3DSpace(null)
      }
    },
    [enter3DSpace, selection, handleQuickSelectRight, c1Ready],
  )

  const hasAiLayer = Object.values(vfxMetaByLayer).some((m) => m.kind === 'ai-insert')
  const has3DLayer = Object.values(vfxMetaByLayer).some((m) => m.kind === '3d-prop')

  // 顶栏居中扩展槽：2D 合成 | 3D 空间 + 原片对比
  const topbarCenterSlot = enabled ? (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <div className="vfx-mode-seg" role="group" aria-label="2D 合成与 3D 空间切换">
        <button type="button" aria-pressed={true}>
          <Layers size={13} /> 2D 合成
        </button>
        <button type="button" aria-pressed={false} onClick={() => void enter3DSpace(null)}>
          <Box size={13} /> 3D 空间
        </button>
      </div>
      <button
        type="button"
        className={`btn is-ghost is-compact ${compareEnabled ? 'is-active' : ''}`}
        aria-pressed={compareEnabled}
        title="拉帘对比原始场照与当前合成画面"
        onClick={() => setCompareEnabled((v) => !v)}
      >
        <Columns2 size={13} /> 对比原片
      </button>
    </div>
  ) : null

  const stageBannerSlot =
    enabled && (sidecarPass || shiftBannerLayer) ? (
      <div className="cc-image-banner" role="status">
        <span className="cc-image-banner-text">
          {sidecarPass
            ? `正在透视「${sidecarPass.layerName}」真实 3D 随行通道：${sidecarPass.pass === 'depth' ? '深度图 (Depth)' : '法线图 (Normal)'}`
            : `「${shiftBannerLayer!.name}」位置已拖动偏离原接触点，关联的估计光影层已标记需重融`}
        </span>
        <div className="cc-image-banner-actions">
          {sidecarPass ? (
            <button type="button" className="btn btn-primary is-compact" onClick={() => setSidecarPass(null)}>
              返回正常画面
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary is-compact"
              onClick={() => handleRefuseAiLayer(shiftBannerLayer!.id)}
            >
              <RotateCcw size={12} /> 一键原位重融光影
            </button>
          )}
        </div>
      </div>
    ) : null

  // 视口内与 WebGPU 画布严丝合缝的叠层（双层语义蒙版叠色 / 3D 轮廓校验 / 实时候选 / 拼合画笔 / 随行通道 / 卷帘对比）
  const viewportAlignedOverlay =
    enabled && canvasScreenW > 0 && canvasScreenH > 0 ? (
      <>
        <canvas
          ref={maskOverlayRef}
          width={activeCanvas.width}
          height={activeCanvas.height}
          className="vfx-live-overlay-canvas"
          style={{
            left: canvasTopLeft.x,
            top: canvasTopLeft.y,
            width: canvasScreenW,
            height: canvasScreenH,
            zIndex: 7,
            pointerEvents: 'none',
          }}
        />

        <canvas
          ref={previewCanvasRef}
          width={activeCanvas.width}
          height={activeCanvas.height}
          className={`vfx-live-overlay-canvas ${stage === 'review' && compBrushActive ? 'is-interactive' : ''}`}
          style={{
            left: canvasTopLeft.x,
            top: canvasTopLeft.y,
            width: canvasScreenW,
            height: canvasScreenH,
            zIndex: 8,
            display: stage === 'review' || (stage === 'generating' && c1Ready) ? 'block' : 'none',
          }}
          onPointerDown={(e) => {
            if (!(stage === 'review' && compBrushActive)) return
            e.stopPropagation()
            e.currentTarget.setPointerCapture(e.pointerId)
            paintCompAtClient(e.clientX, e.clientY, true)
          }}
          onPointerMove={(e) => {
            if (!brushDragRef.current) return
            e.stopPropagation()
            paintCompAtClient(e.clientX, e.clientY, false)
          }}
          onPointerUp={() => {
            brushDragRef.current = null
          }}
        />

        {sidecarPass && (
          <img
            src={sidecarPass.dataUrl}
            alt="3D 随行通道透视"
            draggable={false}
            className="vfx-live-overlay-canvas"
            style={{
              left: canvasTopLeft.x,
              top: canvasTopLeft.y,
              width: canvasScreenW,
              height: canvasScreenH,
              zIndex: 9,
            }}
          />
        )}

        {compareEnabled && (
          <div
            style={{
              position: 'absolute',
              left: canvasTopLeft.x,
              top: canvasTopLeft.y,
              width: canvasScreenW,
              height: canvasScreenH,
              zIndex: 11,
              pointerEvents: 'none',
              overflow: 'hidden',
            }}
          >
            <img
              src="/cg-demo-assets/base-plate.jpg"
              alt="原始场照"
              draggable={false}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                clipPath: `inset(0 ${(1 - compareRatio) * 100}% 0 0)`,
              }}
            />
            <span className="vfx-wipe-badge is-left">原始场照</span>
            <span className="vfx-wipe-badge is-right">当前合成</span>
            <div
              className="vfx-wipe-line"
              style={{ left: `${compareRatio * 100}%` }}
              onPointerDown={(e) => {
                e.stopPropagation()
                wipeDragRef.current = true
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (!wipeDragRef.current) return
                e.stopPropagation()
                const parent = e.currentTarget.parentElement!.getBoundingClientRect()
                setCompareRatio(Math.max(0.05, Math.min(0.95, (e.clientX - parent.left) / parent.width)))
              }}
              onPointerUp={() => {
                wipeDragRef.current = false
              }}
            >
              <div className="vfx-wipe-knob">
                <Columns2 size={14} />
              </div>
            </div>
          </div>
        )}
      </>
    ) : null

  // 独立于 .cc-image-viewport 之外的 2D 底部工作条（零指针冲突、零画布遮挡）
  const viewportDockSlot =
    enabled && activeLayers.length > 0 ? (
      <VfxComposerDock
        stage={stage}
        collapsed={collapsed}
        hasSelection={Boolean((selection && selection.max > 0) || structure3D)}
        hasAiLayer={hasAiLayer}
        has3DLayer={has3DLayer}
        busyCommit={busyCommit}
        structure3D={structure3D}
        show3DContour={show3DContour}
        onToggle3DStrictLock={() =>
          setStructure3D((prev) => (prev ? { ...prev, strictLock: !prev.strictLock } : null))
        }
        onClearStructure3D={() => {
          setStructure3D(null)
          setShow3DContour(false)
        }}
        onToggle3DContour={() => setShow3DContour((v) => !v)}
        ringWidthPx={ringWidthPx}
        protectSpear={protectSpear}
        showMaskOverlay={showMaskOverlay}
        faceConflict={Boolean(dualMasks?.faceConflict)}
        onChangeRingWidthPx={setRingWidthPx}
        onToggleProtectSpear={() => setProtectSpear((v) => !v)}
        onToggleMaskOverlay={() => setShowMaskOverlay((v) => !v)}
        references={references}
        onAddSampleRef={() => {
          setReferences((prev) => {
            if (prev.length >= 6) return prev
            return [
              ...prev,
              {
                id: `ref-paste-${Date.now()}`,
                name: '剪贴板道具截图',
                thumb: '/cg-demo-assets/ref-mascot.jpg',
                kind: 'photo-ref',
                intent: '提取道具主体',
                egress: true,
              },
            ]
          })
        }}
        onUploadRef={({ name, dataUrl }) => {
          setReferences((prev) => {
            if (prev.length >= 6) return prev
            return [
              ...prev,
              {
                id: `ref-upload-${Date.now()}`,
                name,
                thumb: dataUrl,
                kind: 'photo-ref',
                intent: '提取道具主体',
                egress: true,
              },
            ]
          })
        }}
        onRemoveRef={(id) => setReferences((prev) => prev.filter((r) => r.id !== id))}
        onUpdateRef={(id, patch) =>
          setReferences((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
        }
        prompt={prompt}
        engineMode={engineMode}
        nb3Status={nb3Status}
        batchCount={batchCount}
        resolution={resolution}
        onChangePrompt={setPrompt}
        onChangeEngineMode={setEngineMode}
        onSelectNb3Model={(modelId) => {
          const found = nb3Status.models.find((m) => m.id === modelId)
          setNb3Status((prev) => ({
            ...prev,
            selectedModelId: modelId,
            endpointHint: found?.endpoint ?? prev.endpointHint,
          }))
        }}
        onChangeBatchCount={setBatchCount}
        onChangeResolution={setResolution}
        queueProgress={queueProgress}
        genPhase={genPhase}
        genElapsedSec={genElapsedSec}
        genStatusText={genStatusText}
        c1Ready={c1Ready}
        c2Ready={c2Ready}
        candidateLabels={
          engineMode === 'nb3-live'
            ? { c1: '实机结果 1', c2: '实机结果 2' }
            : { c1: '方案 1 · 街灯与邦布', c2: '方案 2 · 能量信标' }
        }
        onStartGenerate={() => startGenerate({ localCropHint: stage === 'safety' })}
        onStopRemaining={handleStopRemaining}
        onCancelGenerate={handleCancelGenerate}
        activeScheme={activeScheme}
        compBrushActive={compBrushActive}
        compBrushTarget={compBrushTarget}
        compareEnabled={compareEnabled}
        onSelectScheme={setActiveScheme}
        onToggleCompBrush={() => setCompBrushActive((v) => !v)}
        onChangeCompBrushTarget={setCompBrushTarget}
        onToggleCompare={() => setCompareEnabled((v) => !v)}
        onRecompose={() => {
          setCompBrushActive(false)
          setStage('compose')
        }}
        onCommitAiLayer={() => void handleCommitAiLayer()}
        onToggleCollapse={() => setCollapsed((v) => !v)}
        onJumpStep={handleJumpStep}
        onQuickSelectRight={() => void handleQuickSelectRight()}
        onAutopilot={() => {
          bridge?.onAgentNotice('正在启动 0→1 漫展半合成自动演示…')
          void (async () => {
            await handleQuickSelectRight()
            startLocalReplayGenerate(2)
          })()
        }}
        onEnter3D={() => void enter3DSpace(null)}
        onOpenExport={openExport}
        onTriggerSafetyDemo={() => {
          setStage('safety')
          setCollapsed(false)
        }}
        onResetDemo={() => bridge?.onDemoReset()}
      />
    ) : null

  return {
    topbarCenterSlot,
    stageBannerSlot,
    viewportAlignedOverlay,
    viewportDockSlot,
    vfxMetaByLayer,
    sidecarPass,
    setSidecarPass,
    handleRefuseAiLayer,
    handleReedit3DLayer,
  }
}
