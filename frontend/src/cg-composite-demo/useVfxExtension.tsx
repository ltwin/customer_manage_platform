import { useCallback, useEffect, useRef, useState } from 'react'
import { Box, Columns2, Layers, RotateCcw } from 'lucide-react'
import { generateLayerID, type ImageCanvas, type ImageLayer } from '../creative-image/api.ts'
import type { ImageOperation } from '../creative-image/state/apply.ts'
import { withImageTiles, type DecodedTileBatch, type DecodedTileSlice } from '../creative-image/state/imageDecode.ts'
import type { Selection, SelectionCommand } from '../creative-image/state/selection.ts'
import type { ImageSession } from '../creative-image/state/session.ts'
import { Light3DViewport, type Light3DCommitPayload, type Light3DRefPayload } from './Light3DViewport.tsx'
import { VfxComposerDock } from './VfxComposerDock.tsx'
import {
  canvasToPngBlob,
  loadDemoImage,
  renderCandidatePatchCanvas,
  rightEmptyZonePolygon,
} from './vfxCompositeMath.ts'
import {
  DEMO_REFERENCES,
  type VfxAgentCommand,
  type VfxLayerCarrier,
  type VfxReferenceItem,
  type VfxSidecarPass,
  type VfxStage,
} from './vfxTypes.ts'

export type VfxDemoBridge = {
  agentCommand: { seq: number; cmd: VfxAgentCommand } | null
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

async function collectTiles(batches: AsyncIterable<DecodedTileBatch>): Promise<DecodedTileSlice[]> {
  const out: DecodedTileSlice[] = []
  for await (const b of batches) out.push(...b.tiles)
  return out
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
  const [mode, setMode] = useState<'2d' | '3d'>('2d')
  const [stage, setStage] = useState<VfxStage>('idle')
  const [collapsed, setCollapsed] = useState(false)
  const [references, setReferences] = useState<VfxReferenceItem[]>(() => DEMO_REFERENCES.map((r) => ({ ...r })))
  const [prompt, setPrompt] = useState('在右侧空地加入蓝白街灯路牌和机械邦布，保持现场冷蓝反光与长枪遮挡')
  const [protectSpear, setProtectSpear] = useState(true)
  const [queueProgress, setQueueProgress] = useState(0)
  const [c1Ready, setC1Ready] = useState(false)
  const [c2Ready, setC2Ready] = useState(false)
  const [activeScheme, setActiveScheme] = useState<'c1' | 'c2' | 'blend'>('c1')
  const [compBrushActive, setCompBrushActive] = useState(false)
  const [compBrushTarget, setCompBrushTarget] = useState<'c1' | 'c2'>('c2')
  const [compareEnabled, setCompareEnabled] = useState(false)
  const [compareRatio, setCompareRatio] = useState(0.5)
  const [busyCommit, setBusyCommit] = useState(false)
  const [plateSnapshotUrl, setPlateSnapshotUrl] = useState<string | null>(null)
  const [vfxMetaByLayer, setVfxMetaByLayer] = useState<Record<string, VfxLayerCarrier>>({})
  const [sidecarPass, setSidecarPass] = useState<VfxSidecarPass | null>(null)
  const [shiftBannerLayer, setShiftBannerLayer] = useState<{ id: string; name: string } | null>(null)

  const timersRef = useRef<number[]>([])
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const blendMaskRef = useRef<HTMLCanvasElement | null>(null)
  const brushDragRef = useRef<{ lastX: number; lastY: number } | null>(null)
  const wipeDragRef = useRef(false)
  const lastHandledSeqRef = useRef(0)

  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) window.clearTimeout(t)
    timersRef.current = []
  }, [])

  useEffect(() => clearTimers, [clearTimers])

  // 当创作者用真实套索 L / 选框 M 拉出选区时，自动切换浮条到参考与生成态
  useEffect(() => {
    if (!enabled) return
    if (selection && selection.max > 0 && stage === 'idle') {
      setStage('compose')
      setCollapsed(false)
    }
  }, [enabled, selection, stage])

  // 检测真实移动工具 V 拖移 AI 植入层后触发「原地面光影需重融」提醒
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

  // 将任意离屏合成 Canvas 通过真实 ImageEditor 的 512x512 WebGPU 管线落入真实图层
  const commitCanvasAsRealLayer = useCallback(
    async (
      name: string,
      sourceCanvas: HTMLCanvasElement,
      meta: VfxLayerCarrier,
      colorTag: ImageLayer['color_tag'] = 'blue',
    ): Promise<string | null> => {
      const session = sessionRef.current
      if (!session) return null
      setBusyCommit(true)
      try {
        const blob = await canvasToPngBlob(sourceCanvas)
        const { decoded, tiles } = await withImageTiles(blob, gpuDevice, undefined, async (size, batches) => ({
          decoded: size,
          tiles: await collectTiles(batches),
        }))
        const manifestID = await session.stagePixels({ x: 0, y: 0, ...decoded }, tiles, 512)
        const maxOrder = activeLayers.reduce((m, l) => Math.max(m, l.order), 1000)
        const layerId = generateLayerID()
        const layer: ImageLayer = {
          id: layerId,
          kind: 'pixel',
          name,
          parent_id: null,
          order: maxOrder + 100,
          visible: true,
          blend_mode: 'normal',
          opacity: 1,
          fill_opacity: 1,
          color_tag: colorTag,
          locked_position: false,
          locked_all: false,
          offset_x: 0,
          offset_y: 0,
          pixel_bounds: { x: 0, y: 0, width: decoded.width, height: decoded.height },
          manifest_root_id: manifestID,
        }
        const ops: ImageOperation[] = [{ op: 'add_layers', layers: [layer] }]
        await session.commitOps({ label: `新建 ${name}`, ops })
        setVfxMetaByLayer((prev) => ({ ...prev, [layerId]: meta }))
        selectLayer(layerId, false)
        return layerId
      } finally {
        setBusyCommit(false)
      }
    },
    [sessionRef, gpuDevice, activeLayers, selectLayer],
  )

  const handleQuickSelectRight = useCallback(async () => {
    await executeSelection({
      type: 'draw',
      shape: {
        kind: 'lasso',
        points: rightEmptyZonePolygon(activeCanvas.width, activeCanvas.height),
      },
      op: 'replace',
      feather: 14,
    })
    setStage('compose')
    setCollapsed(false)
  }, [executeSelection, activeCanvas.width, activeCanvas.height])

  const resetBlendMask = useCallback(() => {
    const c = document.createElement('canvas')
    c.width = activeCanvas.width
    c.height = activeCanvas.height
    blendMaskRef.current = c
  }, [activeCanvas.width, activeCanvas.height])

  const redrawLivePreview = useCallback(async () => {
    const canvas = previewCanvasRef.current
    if (!canvas) return
    const showPreview = stage === 'review' || (stage === 'generating' && c1Ready)
    if (!showPreview) {
      const ctx = canvas.getContext('2d')
      ctx?.clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    const patch = await renderCandidatePatchCanvas({
      width: activeCanvas.width,
      height: activeCanvas.height,
      scheme: activeScheme,
      selection,
      protectSpear,
      blendMaskCanvas: blendMaskRef.current,
    })
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(patch, 0, 0, canvas.width, canvas.height)
  }, [stage, c1Ready, activeCanvas.width, activeCanvas.height, activeScheme, selection, protectSpear])

  useEffect(() => {
    if (!enabled) return
    void redrawLivePreview()
  }, [enabled, redrawLivePreview])

  const startGenerate = useCallback(() => {
    clearTimers()
    resetBlendMask()
    setMode('2d')
    setStage('generating')
    setCollapsed(false)
    setC1Ready(false)
    setC2Ready(false)
    setActiveScheme('c1')
    setCompBrushActive(false)
    setQueueProgress(18)

    timersRef.current.push(
      window.setTimeout(() => {
        setQueueProgress(58)
        setC1Ready(true)
      }, 850),
    )
    timersRef.current.push(
      window.setTimeout(() => {
        setQueueProgress(100)
        setC2Ready(true)
        setStage('review')
      }, 1900),
    )
  }, [clearTimers, resetBlendMask])

  const handleCommitAiLayer = useCallback(async () => {
    const patch = await renderCandidatePatchCanvas({
      width: activeCanvas.width,
      height: activeCanvas.height,
      scheme: activeScheme,
      selection,
      protectSpear,
      blendMaskCanvas: blendMaskRef.current,
    })
    const label =
      activeScheme === 'c1'
        ? '右侧街灯与邦布'
        : activeScheme === 'c2'
          ? '右侧能量信标'
          : '右侧局部拼合方案'

    await commitCanvasAsRealLayer(
      label,
      patch,
      {
        kind: 'ai-insert',
        label,
        bakedOffsetX: 0,
        bakedOffsetY: 0,
        linkedHoldout: protectSpear,
        scheme: activeScheme,
      },
      'blue',
    )
    await executeSelection(null)
    setCompBrushActive(false)
    setStage('idle')
  }, [activeCanvas.width, activeCanvas.height, activeScheme, selection, protectSpear, commitCanvasAsRealLayer, executeSelection])

  const enter3DMode = useCallback(() => {
    // 抓取当前真实 WebGPU 画面（若读取失败则回退到原片底图）作为 3D 2D 叠底参考
    const vp = viewportCanvasRef.current
    if (vp) {
      try {
        // 用原片 + 当前已落层合成一张干净的 3:2 快照更准确（避免 WebGPU 画布包含空白暗房边距）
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
        setPlateSnapshotUrl(snap.toDataURL('image/jpeg', 0.88))
      } catch {
        setPlateSnapshotUrl('/cg-demo-assets/base-plate.jpg')
      }
    } else {
      setPlateSnapshotUrl('/cg-demo-assets/base-plate.jpg')
    }
    setSidecarPass(null)
    setCompareEnabled(false)
    setMode('3d')
  }, [viewportCanvasRef, activeCanvas.width, activeCanvas.height, canvasTopLeft.x, canvasTopLeft.y, canvasScreenW, canvasScreenH])

  const handleCommit3DLayer = useCallback(
    async (payload: Light3DCommitPayload) => {
      await commitCanvasAsRealLayer(
        payload.layerName,
        payload.rgbaCanvas,
        {
          kind: '3d-prop',
          propName: payload.propName,
          focalMm: payload.focalMm,
          dofBlurPx: payload.dofBlurPx,
          depthDataUrl: payload.depthDataUrl,
          normalDataUrl: payload.normalDataUrl,
        },
        'green',
      )
      setMode('2d')
      setStage('idle')
    },
    [commitCanvasAsRealLayer],
  )

  const handleSend3DRef = useCallback((payload: Light3DRefPayload) => {
    setReferences((prev) => [
      ...prev.filter((r) => r.name !== payload.name),
      {
        id: `ref-3d-${Date.now()}`,
        name: payload.name,
        thumb: payload.thumbDataUrl,
        intent: '仅借几何轮廓',
        egress: true,
      },
    ])
    setMode('2d')
    setStage('compose')
    setCollapsed(false)
  }, [])

  // 一键直接放置写实 3D 虚焦前景反光锥（供 AI 助手自动流调用）
  const quickPlaceDefault3DCone = useCallback(async () => {
    const img = await loadDemoImage('/cg-demo-assets/fg-cone.png')
    const c = document.createElement('canvas')
    c.width = activeCanvas.width
    c.height = activeCanvas.height
    const ctx = c.getContext('2d')!
    const drawW = Math.round(256 * (activeCanvas.width / 1200))
    const drawH = Math.round(drawW * (img.height / img.width))
    const cx = Math.round(activeCanvas.width * 0.15)
    const cy = Math.round(activeCanvas.height * 0.8)
    const left = cx - drawW / 2
    const top = cy - drawH / 2
    ctx.save()
    ctx.filter = 'blur(9px)'
    ctx.fillStyle = 'rgba(0,0,0,0.62)'
    ctx.beginPath()
    ctx.ellipse(cx + 8, top + drawH - 14, drawW * 0.46, drawH * 0.075, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
    ctx.save()
    ctx.filter = 'blur(5.5px)'
    ctx.drawImage(img, left, top, drawW, drawH)
    ctx.restore()

    // 随行深度/法线预览
    const depthC = document.createElement('canvas')
    depthC.width = activeCanvas.width
    depthC.height = activeCanvas.height
    const dctx = depthC.getContext('2d')!
    dctx.fillStyle = '#121216'
    dctx.fillRect(0, 0, depthC.width, depthC.height)
    dctx.drawImage(c, 0, 0)
    dctx.globalCompositeOperation = 'source-in'
    dctx.fillStyle = '#f2f2f6'
    dctx.fillRect(0, 0, depthC.width, depthC.height)

    const normC = document.createElement('canvas')
    normC.width = activeCanvas.width
    normC.height = activeCanvas.height
    const nctx = normC.getContext('2d')!
    nctx.fillStyle = '#7c82f4'
    nctx.fillRect(0, 0, normC.width, normC.height)
    nctx.drawImage(c, 0, 0)

    await commitCanvasAsRealLayer(
      '蓝白前景反光锥（3D）',
      c,
      {
        kind: '3d-prop',
        propName: '蓝白前景反光锥',
        focalMm: 50,
        dofBlurPx: 5.5,
        depthDataUrl: depthC.toDataURL('image/jpeg', 0.8),
        normalDataUrl: normC.toDataURL('image/jpeg', 0.8),
      },
      'green',
    )
  }, [activeCanvas.width, activeCanvas.height, commitCanvasAsRealLayer])

  // 响应右侧 AI 助手发来的同源指令
  useEffect(() => {
    const cmdWrap = bridge?.agentCommand
    if (!bridge || !cmdWrap || cmdWrap.seq === lastHandledSeqRef.current) return
    lastHandledSeqRef.current = cmdWrap.seq
    const { cmd } = cmdWrap

    if (cmd.type === 'open-3d') {
      enter3DMode()
      return
    }
    if (cmd.type === 'open-export') {
      openExport()
      return
    }
    if (cmd.type === 'toggle-compare') {
      setMode('2d')
      setCompareEnabled((v) => !v)
      return
    }
    if (cmd.type === 'reset-demo') {
      bridge.onDemoReset()
      return
    }
    if (cmd.type === 'place-3d-cone') {
      void quickPlaceDefault3DCone().then(() => {
        bridge.onAgentNotice('已把柔和虚焦的「蓝白前景反光锥（3D）」落入顶层真实图层！你可以在右侧图层坞展开它的「3D ▾」看随行深度/法线通道，或直接拖改位置、加调色层。', [
          { label: '拉帘对比原片', cmd: { type: 'toggle-compare' } },
          { label: '打开导出窗口', cmd: { type: 'open-export' } },
        ])
      })
      return
    }
    if (cmd.type === 'autopilot-full' || cmd.type === 'autopilot-right') {
      const with3D = cmd.type === 'autopilot-full'
      bridge.onAgentBusyChange(true)
      bridge.onAgentNotice('收到！我正在你的真实编辑器里自动圈出右侧空地（生成蚁行线选区并保护前景长枪与人物五官），然后流式生成两版方案…')
      void (async () => {
        await handleQuickSelectRight()
        startGenerate()
        window.setTimeout(() => {
          void (async () => {
            // 落入真实 AI 植入图层
            const patch = await renderCandidatePatchCanvas({
              width: activeCanvas.width,
              height: activeCanvas.height,
              scheme: 'c1',
              selection: null,
              protectSpear: true,
              blendMaskCanvas: null,
            })
            await commitCanvasAsRealLayer(
              '右侧街灯与邦布',
              patch,
              {
                kind: 'ai-insert',
                label: '右侧街灯与邦布',
                bakedOffsetX: 0,
                bakedOffsetY: 0,
                linkedHoldout: true,
                scheme: 'c1',
              },
              'blue',
            )
            await executeSelection(null)
            setStage('idle')
            if (with3D) {
              await quickPlaceDefault3DCone()
              bridge.onAgentNotice(
                '全部完成！已将「右侧街灯与邦布」与「蓝白前景反光锥（3D）」全部落成真实 WebGPU 像素图层。你现在可以随意用左侧画笔、变换(Ctrl+T)、右侧曲线调整层和混合模式精修，或直接导出成片！',
                [
                  { label: '拉帘对比原片', cmd: { type: 'toggle-compare' } },
                  { label: '打开真实导出对话框', cmd: { type: 'open-export' } },
                ],
              )
            } else {
              bridge.onAgentNotice(
                '已将「右侧街灯与邦布」落入真实图层！你可以用移动工具(V)、自由变换(Ctrl+T)或添加图层蒙版精修，也可以继续加 3D 虚焦前景。',
                [
                  { label: '打开 3D 视口加前景道具', cmd: { type: 'open-3d' } },
                  { label: '拉帘对比原片', cmd: { type: 'toggle-compare' } },
                ],
              )
            }
            bridge.onAgentBusyChange(false)
          })()
        }, 2150)
      })()
    }
  }, [
    bridge,
    enter3DMode,
    openExport,
    quickPlaceDefault3DCone,
    handleQuickSelectRight,
    startGenerate,
    activeCanvas.width,
    activeCanvas.height,
    commitCanvasAsRealLayer,
    executeSelection,
  ])

  // 局部拼合画笔在候选预览画布上实时涂抹混合方案 1 与方案 2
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
        return {
          ...prev,
          [layerId]: {
            ...cur,
            bakedOffsetX: layer.offset_x,
            bakedOffsetY: layer.offset_y,
            needsRefuse: false,
          },
        }
      })
      setShiftBannerLayer(null)
    },
    [activeLayers],
  )

  const hasAiLayer = Object.values(vfxMetaByLayer).some((m) => m.kind === 'ai-insert')
  const has3DLayer = Object.values(vfxMetaByLayer).some((m) => m.kind === '3d-prop')

  // 顶栏居中扩展槽：2D 合成 | 3D 道具 + 原片对比
  const topbarCenterSlot = enabled ? (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <div className="vfx-mode-seg" role="group" aria-label="2D 与轻度 3D 切换">
        <button type="button" aria-pressed={mode === '2d'} onClick={() => setMode('2d')}>
          <Layers size={13} /> 2D 合成
        </button>
        <button type="button" aria-pressed={mode === '3d'} onClick={enter3DMode}>
          <Box size={13} /> 3D 道具
        </button>
      </div>
      <button
        type="button"
        className={`btn is-ghost is-compact ${compareEnabled ? 'is-active' : ''}`}
        aria-pressed={compareEnabled}
        title="拉帘对比原始场照与当前合成画面"
        onClick={() => {
          setMode('2d')
          setCompareEnabled((v) => !v)
        }}
      >
        <Columns2 size={13} /> 对比原片
      </button>
    </div>
  ) : null

  // 移位重融 / 随行通道透视温和横幅
  const stageBannerSlot =
    enabled && (sidecarPass || shiftBannerLayer) ? (
      <div className="cc-image-banner" role="status">
        <span className="cc-image-banner-text">
          {sidecarPass
            ? `正在透视「${sidecarPass.layerName}」随行通道：${sidecarPass.pass === 'depth' ? '深度图 (Depth)' : '法线图 (Normal)'}`
            : `「${shiftBannerLayer!.name}」位置已拖动偏离原接触点，原地面光影需重融`}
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

  // 视口内与 WebGPU 画布严丝合缝的预览叠加层（候选实时渲染 / 拼合画笔 / 卷帘对比 / 随行通道）
  const viewportAlignedOverlay =
    enabled && mode === '2d' && canvasScreenW > 0 && canvasScreenH > 0 ? (
      <>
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

  // 底部浮条与 3D 视口叠加
  const viewportDockAnd3DSlot = enabled ? (
    <>
      {mode === '2d' && activeLayers.length > 0 && (
        <VfxComposerDock
          stage={stage}
          collapsed={collapsed}
          hasSelection={Boolean(selection && selection.max > 0)}
          hasAiLayer={hasAiLayer}
          has3DLayer={has3DLayer}
          busyCommit={busyCommit}
          references={references}
          prompt={prompt}
          protectSpear={protectSpear}
          queueProgress={queueProgress}
          c1Ready={c1Ready}
          c2Ready={c2Ready}
          activeScheme={activeScheme}
          compBrushActive={compBrushActive}
          compBrushTarget={compBrushTarget}
          compareEnabled={compareEnabled}
          onToggleCollapse={() => setCollapsed((v) => !v)}
          onQuickSelectRight={() => void handleQuickSelectRight()}
          onAutopilot={() => {
            bridge?.onAgentBusyChange(true)
            // 触发完整 AI 自动跑通流程
            void (async () => {
              await handleQuickSelectRight()
              startGenerate()
              window.setTimeout(() => {
                void (async () => {
                  const patch = await renderCandidatePatchCanvas({
                    width: activeCanvas.width,
                    height: activeCanvas.height,
                    scheme: 'c1',
                    selection: null,
                    protectSpear: true,
                    blendMaskCanvas: null,
                  })
                  await commitCanvasAsRealLayer(
                    '右侧街灯与邦布',
                    patch,
                    {
                      kind: 'ai-insert',
                      label: '右侧街灯与邦布',
                      bakedOffsetX: 0,
                      bakedOffsetY: 0,
                      linkedHoldout: true,
                      scheme: 'c1',
                    },
                    'blue',
                  )
                  await executeSelection(null)
                  await quickPlaceDefault3DCone()
                  setStage('idle')
                  bridge?.onAgentBusyChange(false)
                })()
              }, 2100)
            })()
          }}
          onChangePrompt={setPrompt}
          onToggleProtectSpear={() => setProtectSpear((v) => !v)}
          onAddSampleRef={() => {
            const missing = DEMO_REFERENCES.find((d) => !references.some((r) => r.id === d.id))
            if (missing) {
              setReferences((prev) => [...prev, { ...missing }])
            } else {
              setReferences((prev) => [
                ...prev,
                {
                  id: `ref-clip-${Date.now()}`,
                  name: '剪贴板截图.png',
                  thumb: '/cg-demo-assets/ref-mascot.jpg',
                  intent: '提取道具主体',
                  egress: true,
                },
              ])
            }
          }}
          onRemoveRef={(id) => setReferences((prev) => prev.filter((r) => r.id !== id))}
          onUpdateRef={(id, patch) =>
            setReferences((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
          }
          onStartGenerate={startGenerate}
          onStopRemaining={() => {
            clearTimers()
            setC1Ready(true)
            setC2Ready(false)
            setStage('review')
          }}
          onCancelGenerate={() => {
            clearTimers()
            setStage('compose')
          }}
          onSelectScheme={(s) => {
            setActiveScheme(s)
            if (s !== 'blend') setCompBrushActive(false)
          }}
          onToggleCompBrush={() => {
            setCompBrushActive((v) => {
              const next = !v
              if (next) setActiveScheme('blend')
              return next
            })
          }}
          onChangeCompBrushTarget={setCompBrushTarget}
          onToggleCompare={() => setCompareEnabled((v) => !v)}
          onRecompose={() => {
            setCompBrushActive(false)
            setStage('compose')
          }}
          onCommitAiLayer={() => void handleCommitAiLayer()}
          onEnter3D={enter3DMode}
          onOpenExport={openExport}
          onTriggerSafetyDemo={() => {
            void handleQuickSelectRight().then(() => {
              setStage('safety')
            })
          }}
          onResetDemo={() => bridge?.onDemoReset()}
        />
      )}

      {mode === '3d' && (
        <Light3DViewport
          width={activeCanvas.width}
          height={activeCanvas.height}
          plateSnapshotUrl={plateSnapshotUrl}
          busy={busyCommit}
          onCancel={() => setMode('2d')}
          onSendAsReference={handleSend3DRef}
          onCommitLayer={(p) => void handleCommit3DLayer(p)}
        />
      )}
    </>
  ) : null

  return {
    vfxMetaByLayer,
    sidecarPass,
    setSidecarPass,
    handleRefuseAiLayer,
    topbarCenterSlot,
    stageBannerSlot,
    viewportAlignedOverlay,
    viewportDockAnd3DSlot,
  }
}
