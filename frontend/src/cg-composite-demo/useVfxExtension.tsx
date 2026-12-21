import { useEditorKit } from './agent/host.ts'
import { imageKit } from './agent/imageKit.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { layerAppearance, isLightPass } from './composition/delivery.ts'
import { useLayerContent } from './composition/useLayerContent.tsx'
import { clippingTop, editLabels, renderReplacement } from './composition/layerNodes.ts'
import { LinkChip, LinkInspector, ComparisonSheet } from './composition/Links.tsx'
import { keepNativeLayers, commitLinkedLayers, compareLinkedLayers } from './composition/linkedLayers.ts'
import type { CompositeResult, CompositionBridge, UpdateComparison } from './composition/document.ts'
import { Box, Columns2, ImagePlus, Layers, Scan, Plus, Link2, Eye, EyeOff, PencilLine } from 'lucide-react'
import { generateLayerID, type ImageCanvas, type ImageLayer } from '../creative-image/api.ts'
import { insertLayer } from '../creative-image/state/layerStack.ts'
import type { ImageOperation } from '../creative-image/state/apply.ts'
import {
  withImageTiles,
  type DecodedTileBatch,
  type DecodedTileSlice,
} from '../creative-image/state/imageDecode.ts'
import type { ImageToolID } from '../creative-image/state/keymap.ts'
import { applySelection, type Selection, type SelectionCommand } from '../creative-image/state/selection.ts'
import type { ImageSession } from '../creative-image/state/session.ts'
import { useCandidates, type Submission, type Engine } from './useCandidates.ts'
import { ReferenceTray, Sheet } from './ReferenceTray.tsx'
import { VfxComposerDock, ReviewRequest } from './VfxComposerDock.tsx'
import { addReferences, areaOf, asCanvas, newCanvas, prepareRequest, toSelection } from './shotImages.ts'
import {
  binding,
  canAdopt,
  freeTarget,
  generationArea,
  projectedRefs,
  visibleRegions,
  type Area,
} from './shot.ts'
import {
  buildDualLayerMasks,
  canvasToPngBlob,
  compositeLiveCandidate,
  loadDemoImage,
  rasterizeSelection,
  renderDualMaskOverlayCanvas,
  splitWhiteboxSubjectAndShadow,
} from './vfxCompositeMath.ts'
import type {
  Binding,
  CropMode,
  ShotWorkspace,
  Take,
  Scene3DChannelAPayload,
  Scene3DChannelBPayload,
  VfxLayerCarrier,
} from './vfxTypes.ts'

export type VfxDemoBridge = {
  incomingRender?: CompositeResult
  sample: boolean
  blank: boolean
  initialPrompt: string
  workspace: ShotWorkspace
  cameraVersion: number
  insideScene: boolean
  basePlateUrl: string
  incomingChannelA: Scene3DChannelAPayload | null
  incomingChannelB: Scene3DChannelBPayload | null
  onEnter3D: (
    plate: string,
    layer?: { id: string; name: string } | null,
    area?: Area,
    instruction?: string,
    composition?: Omit<CompositionBridge, 'save' | 'commit'>,
  ) => Promise<void>
  onReplacePhoto: () => void
}

export type HookArgs = {
  bridge: VfxDemoBridge | undefined
  sessionRef: React.RefObject<ImageSession | null>
  gpuDevice: GPUDevice | null
  capture: (omit?: string[], isolate?: string, previewLayers?: ImageLayer[]) => Promise<string>
  revision?: string
  selectedID?: string | null
  ready: boolean
  activeCanvas: ImageCanvas
  activeLayers: readonly ImageLayer[]
  selection: Selection | null
  pairSelection: (before: Selection | null, after: Selection | null) => void
  executeSelection: (cmd: SelectionCommand | null) => Promise<void>
  selectLayer: (id: string, multi: boolean) => void
  selectTool?: (tool: ImageToolID) => void
  placeImage: (
    source: Blob,
    size: { width: number; height: number },
    name: string,
    center: { x: number; y: number },
    fit: 'cover' | 'contain' | 'native',
    signal: AbortSignal,
  ) => Promise<string>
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

function solidMask(w: number, h: number) {
  const c = newCanvas(w, h)
  c.getContext('2d')!.fillRect(0, 0, w, h)
  return c
}

function pixelLayer(
  id: string,
  entry: {
    name: string
    blendMode?: ImageLayer['blend_mode']
    opacity?: number
    colorTag?: ImageLayer['color_tag']
  },
  order: number,
  { decoded, manifestID }: { decoded: { width: number; height: number }; manifestID: string },
): ImageLayer {
  return {
    id,
    kind: 'pixel',
    name: entry.name,
    parent_id: null,
    order,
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
  }
}

export function useVfxExtension(args: HookArgs) {
  const {
    bridge,
    sessionRef,
    gpuDevice,
    activeCanvas,
    activeLayers,
    selection,
    selectLayer,
    executeSelection,
    pairSelection,
    ready,
    revision,
    canvasScreenH,
    canvasScreenW,
    canvasTopLeft,
  } = args
  const enabled = !!bridge
  const { width, height } = activeCanvas
  const workspace = bridge?.workspace
  const target = workspace?.bindings[workspace.current] ?? binding(freeTarget)
  const basePlateUrl = bridge?.basePlateUrl
  const refs = projectedRefs(target, workspace?.bindings ?? {}, width, height)
  const [prompt, setPrompt] = useState(bridge?.initialPrompt || '')
  const [engine, setEngine] = useState<Engine>('cloud')
  const [model, setModel] = useState('nano-banana-3')
  const [resolution, setResolution] = useState<'1k' | '2k'>('1k')
  const [count, setCount] = useState(1)
  const [ring, setRing] = useState(0)
  const [crop, setCrop] = useState<CropMode>('auto')
  const [split, setSplit] = useState(false)
  const [replace, setReplace] = useState(false)
  const [overlay, setOverlay] = useState(true)
  const [contour, setContour] = useState(false)
  const [holdout, setHoldout] = useState<HTMLCanvasElement | null>(null)
  const [busyCommit, setBusyCommit] = useState(false)
  const [approval, setApproval] = useState<Submission | null>(null)
  const [parent, setParent] = useState<string>()
  const [picking, setPicking] = useState(false)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [history, setHistory] = useState(false)
  const [compareEnabled, setCompareEnabled] = useState(false)
  const [compareRatio, setCompareRatio] = useState(0.5)
  const [activeScheme, setActiveScheme] = useState<'c1' | 'c2' | 'blend'>('c1')
  const [compBrushActive, setCompBrushActive] = useState(false)
  const [compBrushTarget, setCompBrushTarget] = useState<'c1' | 'c2'>('c2')
  const previewCanvasRef = useRef<HTMLCanvasElement>(null)
  const maskOverlayRef = useRef<HTMLCanvasElement>(null)
  const blendMaskRef = useRef<HTMLCanvasElement | null>(null)
  const brushDragRef = useRef<{ lastX: number; lastY: number } | null>(null)
  const wipeDragRef = useRef(false)
  const lastGuide = useRef<Scene3DChannelAPayload | null>(null)
  const lastProp = useRef<Scene3DChannelBPayload | null>(null)
  const committedGuide = useRef<HTMLCanvasElement | null>(null)
  const generation = useCandidates(enabled)
  const { result, running, setFailure } = generation
  const [comparison, setComparison] = useState<UpdateComparison>()
  const busy = !!comparison || busyCommit || running || !!result || !!approval
  const take = result?.take
  const stage = result ? 'review' : 'compose'
  const c1Ready = !!result
  const local = !!(selection && selection.max > 0)
  // The initial blank document has no layers until its first read resolves.
  // Keep the two actions in their final positions throughout startup.
  const canEditFull = !holdout && !selection && !target.region && !(bridge?.blank && activeLayers.length <= 1)
  const report = useCallback(
    (e: unknown) => setFailure(e instanceof Error ? e.message : '处理失败，请重试'),
    [setFailure],
  )
  const {
    registry,
    setRegistry,
    vfxMetaByLayer,
    sidecarPass,
    setSidecarPass,
    linksOpen,
    setLinksOpen,
    syncNote,
    setSyncNote,
    inspection,
    links,
    changedLinks,
    canRefresh,
    setLinkMode,
    changeContent,
    editContent,
    reissueLayer,
    contentSheet,
  } = useLayerContent(args, {
    busy,
    setBusyCommit,
    report,
    openScene: (request) => enter3D(undefined, true, request?.id, request),
  })
  const selectedMeta = args.selectedID ? vfxMetaByLayer[args.selectedID] : undefined
  const rerunnable = activeLayers
    .filter((l) => vfxMetaByLayer[l.id]?.kind === 'ai-insert')
    .sort((a, b) => b.order - a.order)
  const relatedIds = target.guide
    ? activeLayers.flatMap((layer) => {
        const m = vfxMetaByLayer[layer.id]
        if (!m || !layer.visible || layer.locked_all) return []
        const source = m.kind === 'ai-shadow' ? vfxMetaByLayer[m.linkedSubjectLayerId] : m
        return source?.kind === 'ai-insert' && source.take.target.id === target.id && source.has3DAnchor
          ? [layer.id]
          : []
      })
    : []
  const dualMasks = useMemo(() => {
    if (!enabled || !selection?.max || !width || !height) return null
    return buildDualLayerMasks({ width, height, selection, ringWidthPx: ring, holdout })
  }, [enabled, selection, width, height, ring, holdout])
  const resized = !!take && (take.size.width !== width || take.size.height !== height)
  const stale = !!take && (resized || take.revision !== revision)
  const oldCamera = target.guide && target.guide.cameraVersion !== bridge?.cameraVersion
  const guideForPreview = take ? take.target.guide : target.guide
  useEffect(() => {
    const c = maskOverlayRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    const masks = take?.masks ?? dualMasks
    if (masks && !resized && ((!take && overlay) || contour)) {
      renderDualMaskOverlayCanvas(c, masks, {
        showOverlay: !take && overlay,
        showContour: contour,
        contourDataUrl: guideForPreview?.contourDataUrl,
      })
    } else if (holdout && !take && overlay) {
      ctx.drawImage(holdout, 0, 0, width, height)
      ctx.globalCompositeOperation = 'source-in'
      ctx.fillStyle = 'rgba(240,90,80,.45)'
      ctx.fillRect(0, 0, width, height)
      ctx.globalCompositeOperation = 'source-over'
    }
  }, [width, height, dualMasks, holdout, take, overlay, contour, guideForPreview, resized])

  const activate = useCallback(
    (next: Binding) => {
      workspace?.select(next)
      setOverlay(true)
      setContour(false)
      setParent(undefined)
      setReplace(false)
      setPicking(false)
      setRing(next.guide && !next.guide.keepSelection ? 12 : 0)
      setSplit(false)
      setFailure('')
    },
    [workspace, setFailure],
  )
  const choose = useCallback(
    async (next: Binding, region = next.region, dx = 0, dy = 0) => {
      const cmd = region ? toSelection(region, width, height, dx, dy) : null
      if (cmd || selection) await executeSelection(cmd)
      activate(next)
    },
    [selection, executeSelection, activate, width, height],
  )

  async function enter3D(
    layer?: { id: string; name: string },
    preview = false,
    refresh?: string,
    reissue?: CompositionBridge['reissue'],
  ) {
    if (!bridge || busy) return
    setBusyCommit(true)
    try {
      const meta = layer ? vfxMetaByLayer[layer.id] : selectedMeta
      const prior = meta?.kind === 'composite' ? meta : undefined
      // Composite outputs never feed their own source. Even a selection of a
      // regular 2D layer can re-open the current composition safely.
      setSyncNote('')
      const previous = refresh
        ? links
        : links.filter((l) => {
            const m = vfxMetaByLayer[l.id]
            return m?.kind === 'composite' && (!prior || m.family === prior.family)
          })
      const replace = previous.map((p) => p.id)
      const editingProp = layer && meta?.kind === '3d-prop' ? meta : undefined
      const partner = editingProp?.shadowId && vfxMetaByLayer[editingProp.shadowId]
      // A plain duplicate of a body must not take ownership of its sibling's shadow.
      const sibling =
        editingProp?.shadowId &&
        (!partner || (partner.kind === '3d-shadow' && partner.linkedSubjectLayerId === layer?.id))
          ? editingProp.shadowId
          : undefined
      const nativeIds = layer && editingProp ? [layer.id, ...(sibling ? [sibling] : [])] : []
      const omit = [...replace, ...nativeIds, ...(reissue ? [reissue.id] : [])]
      const snapshot = await args.capture(omit)
      const area = dualMasks ? areaOf(dualMasks.coreCanvas) : undefined
      const sources = activeLayers.filter((l) => l.kind === 'pixel' && l.demo_node?.type !== 'renderPass')
      setCompareEnabled(false)
      setSidecarPass(null)
      await bridge.onEnter3D(snapshot, prior ? undefined : layer, area, prompt, {
        inspect: (report) => {
          inspection.current = { ...inspection.current, ...report }
        },
        compare: (result) => {
          const session = sessionRef.current
          if (!session) throw Error('图像会话未就绪')
          return compareLinkedLayers(result, session, vfxMetaByLayer, stageBlobToManifest, (layers) =>
            args.capture([], undefined, layers),
          )
        },
        review: setComparison,
        keepNative:
          !!nativeIds.length &&
          keepNativeLayers(
            nativeIds,
            activeLayers,
            vfxMetaByLayer,
            (a, b) => !!sessionRef.current?.samePixelRoot(a, b),
          ),
        focusPass: prior?.pass,
        previous,
        refresh,
        reissue,
        previousLights: previous.filter((p) => isLightPass(p.key)).length,
        previousShadows: previous.filter((p) => p.shadow).length,
        replace,
        revision,
        size: { width, height },
        preview: preview || !!(layer && prior),
        selection: dualMasks?.coreCanvas,
        focusId: reissue?.model?.targetId ?? prior?.objectId ?? prior?.lightId ?? editingProp?.model.targetId,
        layers: sources.map((l) => ({
          id: l.id,
          name: l.name,
          visible: l.visible,
          version: JSON.stringify([
            width,
            height,
            l.manifest_root_id,
            l.offset_x,
            l.offset_y,
            l.pixel_bounds,
            l.opacity,
            l.fill_opacity,
            l.mask,
          ]),
        })),
        captureLayer: async (id) => {
          const chosen = sources.find((l) => l.id === id)
          if (!chosen) throw Error('来源图层已移除，保留上次快照')
          return args.capture([], id)
        },
      })
    } catch (e) {
      if (reissue) throw e
      report(e)
    } finally {
      setBusyCommit(false)
    }
  }
  useEffect(() => {
    const incoming = bridge?.incomingChannelA
    if (!incoming || incoming === lastGuide.current || !workspace) return
    lastGuide.current = incoming
    const t = incoming.target
    const prior = workspace.bindings[t.id] ?? binding(t)
    if (incoming.keepSelection && !selection?.max) {
      setFailure('原选区已失效，未更改范围，请重新框选')
      return
    }
    const region =
      incoming.keepSelection && selection
        ? rasterizeSelection(selection, width, height)
        : incoming.silhouetteCanvas
    const next = { ...prior, ...t, guide: incoming, region }
    if (!areaOf(incoming.silhouetteCanvas)) {
      setFailure('投影没有可见区域，请调整物件或机位')
      return
    }
    workspace.change(next)
    const finish = () => {
      committedGuide.current = incoming.silhouetteCanvas
      setContour(true)
    }
    // Keep the actual 2D selection and its undo history, including holes and soft edges.
    if (incoming.keepSelection) {
      activate(next)
      finish()
    } else void choose(next).then(finish).catch(report)
  }, [bridge?.incomingChannelA, workspace, choose, activate, selection, width, height, setFailure, report])

  function restore(id: string) {
    const meta = vfxMetaByLayer[id]
    const layer = activeLayers.find((l) => l.id === id)
    if (!layer || meta?.kind !== 'ai-insert' || busy) return
    const saved = meta.take
    const updated = workspace?.bindings[saved.target.id]
    const next = updated ?? saved.target
    const newerGuide = updated?.guide && updated.guide !== saved.target.guide
    const mask = newerGuide ? updated.region : (saved.core ?? undefined)
    if (saved.core && (saved.core.width !== width || saved.core.height !== height)) {
      setFailure('画幅已经改变，请重新框选范围')
      return
    }
    void choose(next, mask, newerGuide ? 0 : layer.offset_x, newerGuide ? 0 : layer.offset_y)
      .then(() => {
        setHoldout(saved.protection)
        setRing(saved.ring)
        setPrompt(saved.prompt)
        setParent(id)
        setHistory(false)
      })
      .catch(report)
  }

  useEffect(() => {
    if (!enabled || bridge?.insideScene) return
    const paste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? [])
      if (
        !files.length ||
        busy ||
        document.querySelector('.vf-sheet') ||
        (e.target instanceof Element && e.target.closest('.cc-agent-panel'))
      )
        return
      e.preventDefault()
      e.stopImmediatePropagation()
      void addReferences(target, files)
        .then((next) => workspace?.change(next))
        .catch(report)
    }
    window.addEventListener('paste', paste, true)
    return () => window.removeEventListener('paste', paste, true)
  }, [enabled, bridge?.insideScene, workspace, target, busy, report])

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
        meta: (layerId: string, allIds: readonly string[]) => VfxLayerCarrier
      }[],
      expectedRevision?: string,
      replaceIds: string[] = [],
      above?: ImageLayer,
    ): Promise<string[]> => {
      const session = sessionRef.current
      if (!session || (!entries.length && !replaceIds.length)) return []
      setBusyCommit(true)
      const roots: string[] = []
      try {
        let nextOrder = activeLayers.reduce((m, l) => Math.max(m, l.order), 1000)
        const preIds = entries.map(() => generateLayerID())
        const layersToAdd: ImageLayer[] = []
        const metasToSet: Record<string, VfxLayerCarrier> = {}
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i]!
          const { decoded, manifestID } = await stageBlobToManifest(entry.blob)
          roots.push(manifestID)
          nextOrder += 100
          const layerId = preIds[i]!
          layersToAdd.push(pixelLayer(layerId, entry, nextOrder, { decoded, manifestID }))
          const meta = entry.meta(layerId, preIds)
          if (meta.kind === '3d-prop' || meta.kind === '3d-shadow' || meta.kind === 'composite') {
            layersToAdd[i]!.demo_node = { type: 'renderPass', source: layerId }
            meta.pixelRoot = manifestID
          }
          if (meta.kind === 'composite') {
            meta.appearance = layerAppearance(layersToAdd[i])
          }
          metasToSet[layerId] = meta
        }
        const ops: ImageOperation[] = []
        if (above) {
          // New light must remain below the existing multiply passes, even
          // after the artist hand-edited a shadow or changed its opacity.
          let layers = activeLayers.slice(),
            anchor = above
          for (const layer of layersToAdd) {
            const op = insertLayer(layers, anchor, layer)
            if (op.op !== 'add_layers' || !op.layers?.[0]) throw Error('无法定位补光图层')
            ops.push(op)
            const shifts = new Map(op.placements?.map((p) => [p.id, p]))
            anchor = op.layers[0]
            layers = [...layers.map((l) => ({ ...l, ...shifts.get(l.id) })), anchor]
          }
        } else if (layersToAdd.length) ops.push({ op: 'add_layers', layers: layersToAdd })
        if (replaceIds.length)
          ops.unshift({
            op: 'update_layers',
            layers: replaceIds.map((id) => {
              const node = activeLayers.find((l) => l.id === id)?.demo_node
              return {
                id,
                visible: false,
                ...(node?.type === 'renderPass' && { demo_node: { ...node, archived: true } }),
              }
            }),
          })
        if (
          expectedRevision &&
          !canAdopt(
            expectedRevision,
            session.snapshot().base?.revision,
            !!session.snapshot().pendingCount || !!session.pendingStrokes,
          )
        )
          throw new Error('写入期间画面已变化，已保留原稿，请重新核对')
        await session.commitOps({ label, ops })
        setRegistry((prev) => ({ ...prev, ...metasToSet }))
        const topId = layersToAdd.at(-1)?.id
        if (topId) selectLayer(topId, false)
        return layersToAdd.map((l) => l.id)
      } catch (error) {
        session.discardStagedRoots(roots)
        throw error
      } finally {
        setBusyCommit(false)
      }
    },
    [sessionRef, activeLayers, stageBlobToManifest, selectLayer, setRegistry],
  )

  const applyUpdate = useCallback(
    (result: CompositeResult) => {
      const session = sessionRef.current
      if (!session || !result.sync) {
        result.settled?.({ error: Error('画布尚未就绪') })
        return
      }
      setBusyCommit(true)
      const sync = result.sync
      void commitLinkedLayers(result, session, vfxMetaByLayer, stageBlobToManifest)
        .then(({ ids, updated }) => {
          setRegistry((old) => ({ ...old, ...updated }))
          const skipped = sync.skipped ? ' · ' + sync.skipped + ' 层保留原样' : ''
          setSyncNote((ids.length ? '已更新 ' + ids.length + ' 层' : '没有像素变化') + skipped)
          result.settled?.({ ids })
        })
        .catch((error) => {
          result.settled?.({ error })
          report(error)
        })
        .finally(() => setBusyCommit(false))
    },
    [sessionRef, vfxMetaByLayer, stageBlobToManifest, report, setSyncNote, setRegistry],
  )
  const lastRender = useRef<CompositeResult | undefined>(undefined)
  useEffect(() => {
    const result = bridge?.incomingRender
    if (!result || result === lastRender.current) return
    lastRender.current = result
    if (result.sync) return applyUpdate(result)
    if (result.reissue) {
      const { id, hide } = result.reissue
      const original = activeLayers.find((l) => l.id === id)
      const source = original?.demo_node
      const m = source?.type === 'raster' && registry[source.origin]
      const pass = result.layers[0]
      if (!original || !m || m.kind !== 'composite' || !pass || pass.key !== m.pass || !pass.receipt) {
        const error = Error('来源已变化，已保留原图层')
        result.settled?.({ error })
        report(error)
        return
      }
      void commitLayersBatch(
        editLabels.reissue,
        [
          {
            name: original.name + ' · 新渲染',
            blob: pass.blob,
            blendMode: original.blend_mode,
            opacity: original.opacity,
            colorTag: original.color_tag,
            meta: () => ({ ...m, receipt: pass.receipt }),
          },
        ],
        result.revision,
        hide ? [id] : [],
        clippingTop(activeLayers, original),
      )
        .then((ids) => {
          setSyncNote(hide ? '已创建关联图层，原像素层已隐藏' : '已创建关联图层，原像素保持不变')
          result.settled?.({ ids })
        })
        .catch((error) => {
          result.settled?.({ error })
          report(error)
        })
      return
    }
    const label = result.onlyShadows ? '更新阴影' : result.onlyLights ? '更新补光' : '合成场景'
    const old = vfxMetaByLayer[result.replace[0]]
    const family = old?.kind === 'composite' ? old.family : crypto.randomUUID()
    const hide =
      result.hideIds ??
      (result.onlyShadows || result.onlyLights
        ? result.replace.filter((id) => {
            const m = vfxMetaByLayer[id]
            return m?.kind === 'composite' && (result.onlyLights ? isLightPass(m.pass) : m.shadow)
          })
        : result.replace)
    if (hide.some((id) => activeLayers.find((l) => l.id === id)?.locked_all)) {
      const error = Error('旧版图层已锁定，已保留场景。解锁后可再回传。')
      result.settled?.({ error })
      report(error)
      return
    }
    const base = result.onlyLights
      ? (hide[0] ??
        result.replace.find((id) => {
          const m = vfxMetaByLayer[id]
          return m?.kind === 'composite' && !m.shadow
        }))
      : undefined
    void commitLayersBatch(
      label + ' · 分层光影',
      result.layers.map((l) => ({
        name: l.name,
        blob: l.blob,
        blendMode: l.shadow ? 'multiply' : l.illumination ? 'screen' : 'normal',
        colorTag: l.shadow ? 'blue' : 'green',
        meta: () => ({
          kind: 'composite',
          family,
          shadow: l.shadow,
          objectId: l.objectId,
          lightId: l.lightId,
          groupId: l.groupId,
          members: l.members,
          receipt: l.receipt,
          pass: l.key,
        }),
      })),
      result.revision,
      hide,
      base ? activeLayers.find((l) => l.id === base) : undefined,
    )
      .then((ids) => {
        result.settled?.({ ids })
        setOverlay(false)
        setContour(false)
      })
      .catch((error) => {
        result.settled?.({ error })
        report(error)
      })
  }, [
    bridge?.incomingRender,
    setSyncNote,
    registry,
    applyUpdate,
    commitLayersBatch,
    report,
    vfxMetaByLayer,
    activeLayers,
    sessionRef,
    stageBlobToManifest,
  ])

  useEffect(() => {
    const payload = bridge?.incomingChannelB
    if (!payload || lastProp.current === payload) return
    lastProp.current = payload
    const staged: string[] = []
    void (async () => {
      const session = sessionRef.current
      if (!session) throw new Error('图像编辑器尚未准备好')
      const rgba = await createImageBitmap(payload.rgbaBlob)
      const c = newCanvas(width, height)
      c.getContext('2d')!.drawImage(rgba, 0, 0, width, height)
      rgba.close()
      if (!areaOf(c)) throw new Error('没有拍到可见物件，请检查相机和物件范围')
      const blob = await canvasToPngBlob(c)
      // Prepare the matching selection before writing. Pair it with the image
      // transaction so one undo restores pixels, shadow, and previous selection.
      const projection =
        payload.target && !payload.reissue
          ? applySelection(null, { width, height }, toSelection(c, width, height))
          : null
      const model = {
        scope: payload.scope,
        dofEnabled: payload.dofEnabled,
        sceneDocId: payload.sceneDocId,
        cameraId: payload.cameraId,
        targetId: payload.target?.id,
        selected: payload.selected,
      }
      const meta: VfxLayerCarrier = {
        kind: '3d-prop',
        model,
        propName: payload.propName,
        focalMm: payload.focalMm,
        fStop: payload.fStop,
        depthDataUrl: payload.depthDataUrl,
        normalDataUrl: payload.normalDataUrl,
      }
      const shadow = newCanvas(width, height)
      if (payload.shadowCanvas) shadow.getContext('2d')!.drawImage(payload.shadowCanvas, 0, 0, width, height)
      if (payload.reissue) {
        const request = payload.reissue
        const original = activeLayers.find((l) => l.id === request.id)
        if (!original || original.demo_node?.type !== 'raster') throw Error('来源已变化，已保留原稿')
        if (request.shadow && !areaOf(shadow)) throw Error('当前没有可见投影，已保留原稿')
        const ids = await commitLayersBatch(
          editLabels.reissue,
          [
            {
              name: original.name + ' · 新渲染',
              blob: request.shadow ? await canvasToPngBlob(shadow) : blob,
              blendMode: original.blend_mode,
              opacity: original.opacity,
              colorTag: original.color_tag,
              meta: () => (request.shadow ? { kind: '3d-shadow', model } : meta),
            },
          ],
          request.revision,
          request.hide ? [request.id] : [],
          clippingTop(activeLayers, original),
        )
        request.done?.({ ids })
        setSyncNote('已另存新渲染，保留原像素层')
        return
      }
      const id = payload.targetLayerId
      const old = id && vfxMetaByLayer[id]
      const existing = activeLayers.find((l) => l.id === id)
      if (id && old && old.kind === '3d-prop' && existing) {
        const linked: Record<string, VfxLayerCarrier> = {}
        const ops: ImageOperation[] = []
        const update = async (layer: string, bytes: Blob) => {
          const { decoded, manifestID } = await stageBlobToManifest(bytes)
          staged.push(manifestID)
          const current = activeLayers.find((l) => l.id === layer)
          if (!current || current.demo_node?.type !== 'renderPass') throw Error('来源已变化，保留原稿')
          const source = crypto.randomUUID()
          if (layer === id) linked[source] = { ...meta, pixelRoot: manifestID }
          else linked[source] = { kind: '3d-shadow', model, linkedSubjectLayerId: id, pixelRoot: manifestID }
          ops.push(renderReplacement(current, manifestID, decoded), {
            op: 'update_layers',
            layers: [{ id: layer, demo_node: { type: 'renderPass', source } }],
          })
        }
        const partner = old.shadowId && vfxMetaByLayer[old.shadowId]
        if (old.shadowId && partner && partner.kind === '3d-shadow' && partner.linkedSubjectLayerId === id) {
          meta.shadowId = old.shadowId
          await update(old.shadowId, await canvasToPngBlob(shadow))
        } else if (payload.shadowCanvas) {
          // The first render may have preceded the receiver or its lights.
          // Insert the missing pass in the same undo step as the body update.
          const shadowId = generateLayerID()
          const pixels = await stageBlobToManifest(await canvasToPngBlob(shadow))
          staged.push(pixels.manifestID)
          const layer = pixelLayer(
            shadowId,
            { name: payload.layerName + ' · 场景投影', blendMode: 'multiply' },
            0,
            pixels,
          )
          layer.demo_node = { type: 'renderPass', source: shadowId }
          ops.push(insertLayer(activeLayers, existing, layer))
          meta.shadowId = shadowId
          linked[shadowId] = {
            kind: '3d-shadow',
            model,
            linkedSubjectLayerId: id,
            pixelRoot: pixels.manifestID,
          }
        }
        await update(id, blob)
        const snap = session.snapshot()
        if (
          !revision ||
          !canAdopt(revision, snap.base?.revision, !!snap.pendingCount || !!session.pendingStrokes)
        ) {
          throw Error('图层已变化，保留手修，请重新检查')
        }
        await session.commitOps({ contentWrite: 'render', label: '更新 3D 渲染 · ' + payload.layerName, ops })
        staged.length = 0
        setRegistry((prev) => ({ ...prev, ...linked }))
        selectLayer(id, false)
      } else {
        const entries: Parameters<typeof commitLayersBatch>[1] = []
        if (payload.shadowCanvas)
          entries.push({
            name: payload.layerName + ' · 场景投影',
            blob: await canvasToPngBlob(shadow),
            blendMode: 'multiply',
            opacity: 1,
            meta: (_id, ids) => ({ kind: '3d-shadow', model, linkedSubjectLayerId: ids[1]! }),
          })
        entries.push({
          name: payload.layerName,
          blob,
          colorTag: 'green',
          meta: (_id, ids) => ({ ...meta, shadowId: ids.length === 2 ? ids[0] : undefined }),
        })
        await commitLayersBatch('渲染为图层 · ' + payload.layerName, entries, revision)
      }
      if (payload.target && workspace) {
        const next = {
          ...(workspace.bindings[payload.target.id] ?? binding(payload.target)),
          ...payload.target,
          region: c,
          guide: undefined,
        }
        pairSelection(selection, projection)
        workspace.change(next)
        activate(next)
        setOverlay(false)
      }
    })()
      .catch((error) => {
        if (staged.length) sessionRef.current?.discardStagedRoots(staged)
        payload.reissue?.done?.({ error })
        report(error)
      })
      .finally(() => setBusyCommit(false))
    setBusyCommit(true)
  }, [
    bridge?.incomingChannelB,
    setRegistry,
    setSyncNote,
    workspace,
    activate,
    selection,
    pairSelection,
    report,
    activeLayers,
    commitLayersBatch,
    height,
    revision,
    selectLayer,
    sessionRef,
    stageBlobToManifest,
    vfxMetaByLayer,
    width,
  ])

  function run(submission: Submission) {
    setApproval(null)
    setCompareEnabled(false)
    setActiveScheme('c1')
    setCompBrushActive(false)
    blendMaskRef.current = newCanvas(width, height)
    return generation.run(submission)
  }
  async function protectSelection() {
    if (!selection?.max || !dualMasks || !areaOf(dualMasks.coreCanvas))
      throw Error('先圈出要保留的主体，可以加选多处')
    const combined = newCanvas(width, height)
    const ctx = combined.getContext('2d')!
    if (holdout) ctx.drawImage(holdout, 0, 0, width, height)
    ctx.drawImage(rasterizeSelection(selection, width, height), 0, 0)
    await executeSelection({ type: 'all' })
    setHoldout(combined)
    setRing(0)
    setOverlay(true)
  }

  async function prepare(allowUnmasked = false) {
    if (!bridge || busy || !ready || !revision) return
    setFailure('')
    setBusyCommit(true)
    try {
      const submission = await createSubmission({
        engine,
        prompt,
        crop,
        count,
        model,
        target,
        resolution,
        fromAssistant: false,
        allowUnmasked,
      })
      if (submission.request) setApproval(submission)
      else void run(submission)
    } catch (e) {
      report(e)
    } finally {
      setBusyCommit(false)
    }
  }

  async function createSubmission({
    engine,
    prompt,
    crop,
    count,
    model,
    target,
    resolution,
    fromAssistant,
    allowUnmasked,
  }: {
    engine: Engine
    prompt: string
    crop: CropMode
    count: number
    model: string
    target: Binding
    resolution: string
    fromAssistant: boolean
    allowUnmasked?: boolean
  }): Promise<Submission> {
    if (!bridge || busy || !ready || !revision) throw Error('等待图像保存或处理已有候选')
    if (engine === 'cloud' && !generation.online)
      throw new Error('本地服务没有配置 RunningHub 凭据，可选择本地调光')
    if (engine === 'cloud' && !prompt.trim()) throw new Error('请先描述希望看到的变化')
    if (!dualMasks && (holdout || target.region || selection))
      throw new Error('请画出允许修改的范围，或切回自由创作并清除保护区')
    const emptyCanvas = bridge.blank && activeLayers.length === 1
    if (engine === 'cloud' && !dualMasks && !emptyCanvas && (fromAssistant || !allowUnmasked))
      throw new Error('场照默认保护原片。框选要修改的位置，或圈出主体后点「保护选区，改其余」。')
    const bounds = dualMasks && areaOf(dualMasks.finalEditableMaskCanvas)
    if (dualMasks && !bounds) throw new Error('选区没有可修改像素，请检查保护区')
    if (engine === 'cloud' && dualMasks && !generation.models.find((m) => m.id === model)?.supportsNativeMask)
      throw new Error('局部修改需要原生蒙版，请选择 NB3 等支持蒙版的模型')
    const replaceIds = !fromAssistant && replace && local ? relatedIds : []
    const base = await args.capture(replaceIds)
    const area = engine === 'cloud' && bounds ? generationArea(bounds, width, height, crop) : undefined
    const snapshot: Take = {
      size: { width, height },
      target,
      replaceIds,
      references: projectedRefs(target, bridge.workspace.bindings, width, height, area),
      protection: holdout,
      prompt: prompt.trim(),
      base,
      revision,
      masks: dualMasks,
      ring,
      parent,
      split: !fromAssistant && split && local,
      crop: area,
      source: engine === 'local' ? '本地调光' : engine === 'sample' ? '示例回放' : model,
    }
    if (engine === 'cloud') {
      const request = await prepareRequest(
        snapshot,
        {
          modelId: model,
          count,
          resolution,
          blank: emptyCanvas && !local,
        },
        crop === 'auto',
      )
      const limits: Record<string, number> = {
        'nano-banana-3': 14,
        'nano-banana-pro': 10,
        'nano-banana-2.1-official': 14,
        'gpt-image-2.6-sunburst': 16,
      }
      const inputCount =
        1 +
        request.references.length +
        Number(!!request.overview) +
        (request.structure3D ? 2 + Number(!!request.structure3D.lightingDataUrl) : 0)
      if (inputCount > (limits[model] ?? 1))
        throw new Error('参考总数超过模型限制，请关闭部分参考图或只发送选中的物件')
      return { take: snapshot, request, count, engine }
    }
    return { take: snapshot, engine, count }
  }

  const renderPatch = useCallback(async () => {
    if (!result) return
    const { urls, take } = result
    // Mask in the original coordinates, even if the artist resized the document mid-job.
    const { width: w, height: h } = take.size
    const primaryUrl = urls[0] ?? urls[1]
    if (!primaryUrl) return
    const mask = take.masks?.finalEditableMaskCanvas
    const patch =
      mask || activeScheme === 'blend'
        ? await compositeLiveCandidate({
            width: w,
            height: h,
            primaryUrl,
            secondaryUrl: urls[1] ?? null,
            scheme: activeScheme,
            finalEditableMaskCanvas: mask ?? solidMask(w, h),
            blendMaskCanvas: blendMaskRef.current,
          })
        : await asCanvas((activeScheme === 'c2' && urls[1]) || primaryUrl, w, h)
    if (!resized) return patch
    const canvas = newCanvas(width, height)
    const scale = Math.min(1, width / w, height / h)
    canvas
      .getContext('2d')!
      .drawImage(
        patch,
        Math.floor((width - w * scale) / 2),
        Math.floor((height - h * scale) / 2),
        Math.round(w * scale),
        Math.round(h * scale),
      )
    return canvas
  }, [result, width, height, activeScheme, resized])
  const drawing = useRef(0)
  const [showBefore, setShowBefore] = useState(false)
  const redrawLivePreview = useCallback(async () => {
    const c = previewCanvasRef.current
    const request = ++drawing.current
    if (!c) return
    const ctx = c.getContext('2d')!
    if (!result || showBefore || !ready) {
      ctx.clearRect(0, 0, width, height)
      return
    }
    try {
      const patch = await renderPatch()
      const background =
        !stale && result.take.replaceIds.length ? await loadDemoImage(result.take.base) : null
      if (!patch || request !== drawing.current) return
      ctx.clearRect(0, 0, width, height)
      if (background) ctx.drawImage(background, 0, 0)
      ctx.drawImage(patch, 0, 0)
    } catch (e) {
      report(e)
    }
  }, [result, width, height, showBefore, stale, ready, renderPatch, report])
  useEffect(() => {
    void redrawLivePreview()
  }, [redrawLivePreview])

  async function adopt() {
    if (!take || busyCommit || running || !ready || !revision) return
    setBusyCommit(true)
    try {
      const patch = await renderPatch()
      if (!patch) throw new Error('候选尚未就绪')
      const label =
        (take.target.id === 'free' ? (take.masks ? '局部' : '整图') : take.target.name) +
        ' · ' +
        (take.source === '本地调光' ? '调光' : take.prompt.slice(0, 14) || '合成')
      const entries: Parameters<typeof commitLayersBatch>[1] = []
      let body = patch
      if (take.masks && take.split && !stale) {
        const full = await asCanvas(take.base)
        full.getContext('2d')!.drawImage(patch, 0, 0)
        const { subjectCanvas, shadowCanvas } = splitWhiteboxSubjectAndShadow({
          baseCanvas: await loadDemoImage(take.base),
          generatedImg: await loadDemoImage(full.toDataURL()),
          masks: take.masks,
          width,
          height,
        })
        if (!areaOf(subjectCanvas)) throw new Error('分离失败，请返回使用局部补片')
        body = subjectCanvas
        entries.push({
          name: label + ' · 估计影',
          blendMode: 'multiply',
          opacity: 0.86,
          blob: await canvasToPngBlob(shadowCanvas),
          meta: (_id, ids) => ({ kind: 'ai-shadow', label: '估计影', linkedSubjectLayerId: ids[1]! }),
        })
      }
      const { base: _base, masks, ...record } = take
      entries.push({
        name: label,
        blob: await canvasToPngBlob(body),
        meta: () => ({
          kind: 'ai-insert',
          take: { ...record, split: !stale && take.split, core: masks?.coreCanvas ?? null },
          label,
          has3DAnchor: !!take.target.guide,
          scheme: activeScheme,
        }),
      })
      // A late result is only an additive patch. Never replay a hide/replace plan on newer edits.
      const ids = await commitLayersBatch('采用 · ' + label, entries, revision, stale ? [] : take.replaceIds)
      setReplace(false)
      setParent(ids.at(-1))
      generation.discard()
      setOverlay(false)
      setContour(false)
      setShowBefore(false)
      setPrompt('')
      setSplit(false)
      setFailure('')
      return ids
    } catch (e) {
      report(e)
    } finally {
      setBusyCommit(false)
    }
  }

  useEditorKit('2d', (host) =>
    bridge && workspace
      ? imageKit(host, {
          args,
          links,
          setLinkMode,
          changeContent,
          reissueLayer,
          registry,
          aiLayers: rerunnable.map((l) => l.id),
          workspace,
          dualMasks,
          protectSelection,
          cropMode: crop,
          resolution,
          holdout,
          ring,
          target,
          activeScheme,
          receivedGuide: (mask) =>
            !!dualMasks && mask === committedGuide.current && target.guide?.silhouetteCanvas === mask,
          take,
          result,
          busyCommit: busyCommit || !!comparison || !!contentSheet,
          approval,
          running,
          stale,
          enter: () => enter3D(undefined, true),
          adopt,
          discard: generation.discard,
          renderPatch,
          generate: async (engine, prompt, crop, target) => {
            const draft = await createSubmission({
              engine,
              prompt,
              crop,
              target,
              count: 1,
              model: 'nano-banana-3',
              resolution,
              fromAssistant: true,
            })
            return { draft, start: () => run(draft) }
          },
        })
      : undefined,
  )

  // 局部拼合画笔涂抹（Comping Brush）
  const paintCompAtClient = (clientX: number, clientY: number, isStart: boolean) => {
    const c = previewCanvasRef.current
    if (!c || !blendMaskRef.current) return
    const rect = c.getBoundingClientRect()
    const x = ((clientX - rect.left) / rect.width) * activeCanvas.width
    const y = ((clientY - rect.top) / rect.height) * activeCanvas.height
    const last = isStart ? { lastX: x, lastY: y } : (brushDragRef.current ?? { lastX: x, lastY: y })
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
  const groupGuide = workspace?.bindings.scene?.guide
  function pickPart(clientX: number, clientY: number, rect: DOMRect) {
    const pick = groupGuide?.picking
    if (!pick || !groupGuide || !workspace) return
    const { pixels, targets } = pick
    const x = Math.floor(((clientX - rect.left) * pixels.width) / rect.width)
    const y = Math.floor(((clientY - rect.top) * pixels.height) / rect.height)
    const idx = (x + y * pixels.width) * 4
    const data = pixels.data
    const item = targets[((data[idx]! << 16) | (data[idx + 1]! << 8) | data[idx + 2]!) - 1]
    if (!item) {
      setFailure('此处没有构图物件，点击物件轮廓或退出点选')
      return
    }
    const region = newCanvas(pixels.width, pixels.height)
    const copy = new ImageData(data.slice(), pixels.width, pixels.height)
    const parts = visibleRegions(copy.data, copy.width, targets, item.id)
    region.getContext('2d')!.putImageData(copy, 0, 0)
    const next = {
      ...(workspace.bindings[item.id] ?? binding(item)),
      ...item,
      region,
      guide: {
        ...groupGuide,
        keepSelection: false,
        lightingDataUrl: undefined,
        parts,
        objectCount: 1,
        target: item,
        silhouetteCanvas: region,
        contourDataUrl: '',
      },
    }
    workspace.change(next)
    void choose(next).catch(report)
  }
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
            zIndex: 9,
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
            display: c1Ready ? 'block' : 'none',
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

        {picking && groupGuide && !busy && (
          <button
            className="vf-pick"
            aria-label="点击画面中的构图物件"
            style={{
              left: canvasTopLeft.x,
              top: canvasTopLeft.y,
              width: canvasScreenW,
              height: canvasScreenH,
              backgroundImage: 'url(' + groupGuide.contourDataUrl + ')',
            }}
            onPointerDown={(e) => {
              e.stopPropagation()
              e.preventDefault()
              pickPart(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())
            }}
          />
        )}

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
              src={basePlateUrl}
              alt="原始照片"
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
            <span className="vfx-wipe-badge is-left">原片</span>
            <span className="vfx-wipe-badge is-right">当前画面</span>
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

  const [settings, setSettings] = useState(false)
  const [simple, setSimple] = useState(false)
  const bindRegion = () => {
    if (!workspace || !dualMasks || !name.trim()) return
    const next = {
      ...binding({ id: crypto.randomUUID(), name: name.trim() }, target.refs),
      region: dualMasks.coreCanvas,
    }
    workspace.change(next)
    workspace.select(next)
    setNaming(false)
    setName('')
  }
  const inspector = workspace ? (
    <div className="vf-controls" inert={busy}>
      <div className="vf-row">
        <select
          aria-label="编辑目标"
          value={target.id}
          onChange={(e) => {
            const next = workspace.bindings[e.target.value]
            if (next) void choose(next).catch(report)
          }}
        >
          {Object.values(workspace.bindings).map((o) => (
            <option value={o.id} key={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <button
          title="将选区存为物件，可再次编辑同一区域"
          onClick={() => {
            if (!local) {
              args.selectTool?.('rect')
              setFailure('先在画面拖出选区，再点「存为物件」')
              return
            }
            setNaming(true)
          }}
        >
          <Plus size={14} />
          存为物件
        </button>
      </div>
      {target.guide && (
        <small className="vf-note">
          {target.guide.cameraSummary}
          {target.guide.lightingDataUrl && ' · 含场景光影'}
        </small>
      )}
      {oldCamera && (
        <small className="vf-note">
          机位或落点已更新，当前保留旧投影。点「调整」重新取景，或继续使用此版。
        </small>
      )}
      {target.guide ? (
        <div className="vf-row vf-guide">
          {groupGuide?.picking && (
            <button
              aria-pressed={picking}
              onClick={() => {
                setPicking(!picking)
                setCompareEnabled(false)
                setSidecarPass(null)
              }}
            >
              {picking ? '退出点选' : '点选物件'}
            </button>
          )}
          {target.guide.contourDataUrl && (
            <button onClick={() => setContour(!contour)} aria-pressed={contour}>
              <img src={target.guide.clayDataUrl} alt="白模" />
              轮廓
            </button>
          )}
          <button
            onClick={() =>
              setSidecarPass({
                layerName: target.name,
                layerId: target.id,
                dataUrl: target.guide!.depthDataUrl,
                pass: 'depth',
              })
            }
          >
            深度
          </button>
          <button onClick={() => void enter3D()}>调整</button>
        </div>
      ) : target.id !== 'free' && !target.region ? (
        <button className="vf-link" onClick={() => void enter3D()}>
          <Box size={14} />
          打开此物件的 3D 构图
        </button>
      ) : null}
      {!!relatedIds.length && local && (
        <label
          className="vf-row vf-replace"
          title="只对当前物件的生成图层与关联估计影生效。预览使用隐藏旧层后的底图，采用时一起隐藏旧版，可撤销。"
        >
          重摆 · 隐藏此物件旧版（{relatedIds.length} 层）
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
        </label>
      )}
      {target.id === 'scene' && (
        <small>随场景引用 {refs.length - target.refs.filter((r) => r.egress).length} 张物件设定</small>
      )}
      <ReferenceTray key={target.id} target={target} change={workspace.change} />
      <div className="vf-divider" />
      <div className="vf-row">
        <strong>
          <Scan size={14} />
          {local
            ? '修改选区'
            : canEditFull && engine === 'cloud'
              ? '选择修改范围'
              : holdout
                ? '保护已开启'
                : '修改整图'}
        </strong>
        {local ? (
          <button onClick={() => setOverlay(!overlay)}>
            {overlay ? <Eye size={14} /> : <EyeOff size={14} />}范围
          </button>
        ) : (
          <button onClick={() => args.selectTool?.('lasso')}>
            <PencilLine size={13} />
            画选区
          </button>
        )}
      </div>
      {local && (
        <label className="vf-range">
          边缘过渡
          <input
            type="range"
            min={0}
            max={160}
            value={ring}
            onChange={(e) => {
              setRing(+e.target.value)
              setOverlay(true)
            }}
          />
          <span>{ring} px</span>
        </label>
      )}
      <div className="vf-row vf-text">
        {holdout ? (
          <button onClick={() => setHoldout(null)}>解除保护</button>
        ) : local ? (
          <button
            onClick={() => {
              if (!dualMasks) return
              setHoldout(dualMasks.coreCanvas)
              void executeSelection(null)
            }}
          >
            设为保护区
          </button>
        ) : (
          <small>
            {canEditFull && engine === 'cloud' ? 'Shift 加选多处，或请助手帮你圈选' : '可直接输入创作想法'}
          </small>
        )}
        {(local || target.id !== 'free') && (
          <button onClick={() => void choose(workspace.bindings.free!).catch(report)}>回到整图</button>
        )}
      </div>
      {local && !holdout && (
        <button className="vf-link" onClick={() => void protectSelection().catch(report)}>
          保护选区，改其余
        </button>
      )}
      {holdout && (
        <small className="vf-note">
          {local ? '保护区内保留原像素' : '已保护指定区域，重新圈出要改的部分'}
        </small>
      )}
      <div className="vf-row">
        <button onClick={() => setHistory(true)}>
          <Link2 size={13} />
          改稿记录 {rerunnable.length}
        </button>
        {selectedMeta?.kind === 'ai-insert' && (
          <button onClick={() => restore(args.selectedID!)}>取回此版</button>
        )}
      </div>
    </div>
  ) : null
  const topbarCenterSlot = enabled ? (
    <div className="vf vf-header">
      <div className="vfx-mode-seg">
        <button aria-pressed="true" onClick={() => setSimple(false)}>
          <Layers size={13} />
          合成
        </button>
        <button disabled={!ready || busy} title="匹配照片机位、调整透视与落点" onClick={() => void enter3D()}>
          <Box size={13} />
          3D 摆位
        </button>
        <button
          disabled={!ready || busy}
          title="在同一 3D 空间预览多灯光、遮挡与分层结果"
          onClick={() =>
            void enter3D(
              selectedMeta?.kind === 'composite' && args.selectedID
                ? { id: args.selectedID, name: '光影' }
                : undefined,
              true,
            )
          }
        >
          合成预览
        </button>
        <button disabled={!local} aria-pressed={local && overlay} onClick={() => setOverlay(!overlay)}>
          <Scan size={13} />
          范围
        </button>
      </div>
      {links.length > 0 && (
        <button
          className="lk-access"
          aria-label="3D 图层联动"
          title="查看来源、对比更新与管理关联"
          onClick={() => setLinksOpen(args.selectedID ?? 'all')}
        >
          <Link2 size={14} />
          {changedLinks ? '场景有更新' : '场景图层'}
          {!!changedLinks && <span className="lk-count">{changedLinks}</span>}
        </button>
      )}
      {canRefresh > 0 && (
        <button
          className="vf-primary"
          disabled={!ready || busy}
          onClick={() => void enter3D(undefined, true, 'all')}
        >
          更新图层
        </button>
      )}
      {contentSheet}
      {comparison && !bridge?.insideScene && (
        <ComparisonSheet
          comparison={comparison}
          valid={ready && revision === comparison.result.revision}
          close={() => setComparison(undefined)}
          apply={() => {
            setComparison(undefined)
            applyUpdate(comparison.result)
          }}
        />
      )}
      {bridge && !bridge.insideScene && linksOpen && (
        <LinkInspector
          rows={links}
          focus={linksOpen}
          setMode={(id, mode) => void setLinkMode(id, mode).catch(report)}
          rasterize={(id) => editContent(id, 'rasterize')}
          disabled={!ready || busy}
          close={() => setLinksOpen(undefined)}
          refresh={(id) => {
            setLinksOpen(undefined)
            void enter3D(undefined, true, id)
          }}
        />
      )}
      <button onClick={() => setCompareEnabled(!compareEnabled)} aria-pressed={compareEnabled}>
        <Columns2 size={14} />
        原片对比
      </button>
      <button onClick={() => bridge?.onReplacePhoto()} disabled={busy}>
        <ImagePlus size={14} />
        换照片
      </button>
    </div>
  ) : null
  const stageBannerSlot = syncNote ? (
    <div role="status" className="vf vf-row lk-note">
      <Link2 size={14} />
      <span>{syncNote}</span>
      {!!links.length && (
        <button
          onClick={() => {
            setSyncNote('')
            setLinksOpen('all')
          }}
        >
          查看联动
        </button>
      )}
    </div>
  ) : sidecarPass ? (
    <div className="vf vf-banner">
      {sidecarPass.layerName} · {sidecarPass.pass === 'depth' ? '深度' : '法线'}
      <button onClick={() => setSidecarPass(null)}>返回合成</button>
    </div>
  ) : null
  const viewportDockSlot = bridge ? (
    <div className="vf vf-bottom">
      <VfxComposerDock
        {...{
          prompt,
          setPrompt,
          local,
          engine,
          setEngine,
          model,
          setModel,
          count,
          setCount,
          resolution,
          setResolution,
          simple,
          setSimple,
          crop,
          setCrop,
          split,
          setSplit,
          settings,
          setSettings,
          generation,
          prepare,
          busyCommit,
          ready,
          stale,
          resized,
          showBefore,
          setShowBefore,
          activeScheme,
          setActiveScheme,
          compBrushActive,
          setCompBrushActive,
          compBrushTarget,
          setCompBrushTarget,
          adopt: async () => {
            await adopt()
          },
        }}
        target={target}
        refCount={refs.length}
        canEditFull={canEditFull}
        sample={bridge.sample}
        continuing={!!parent}
        onDrop={(files) => void addReferences(target, files).then(workspace!.change).catch(report)}
        onLasso={() => args.selectTool?.('lasso')}
        onRect={() => args.selectTool?.('rect')}
        onClear={() => void choose(workspace!.bindings.free!).catch(report)}
        onFree={() => {
          workspace!.select(freeTarget)
          setRing(0)
          setContour(false)
          setPicking(false)
          setParent(undefined)
          setSplit(false)
        }}
      />
      {approval && (
        <ReviewRequest
          job={approval}
          close={() => setApproval(null)}
          send={() => run(approval)}
          valid={canAdopt(approval.take.revision, revision, !ready)}
        />
      )}
      {naming && (
        <Sheet title="将选区存为物件" close={() => setNaming(false)}>
          <p>保存选区和当前参考，可随时取回或更换设定。无需创建 3D 模型。</p>
          <form
            className="vf-row"
            onSubmit={(e) => {
              e.preventDefault()
              bindRegion()
            }}
          >
            <input
              className="vf-name"
              autoFocus
              value={name}
              placeholder="物件名称，如发型、法杖"
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
            />
            <button disabled={!name.trim()} className="vf-primary">
              保存物件
            </button>
          </form>
        </Sheet>
      )}
      {history && (
        <Sheet title="改稿记录" close={() => setHistory(false)}>
          <p>取回指令与范围，基于当前可见图层和最新物件设定创建新版本。旧图层仍保留。</p>
          {!rerunnable.length && <small>采用第一版后，可以从这里继续修改。</small>}
          {rerunnable.map((l) => {
            const m = vfxMetaByLayer[l.id]
            if (m?.kind !== 'ai-insert') return null
            const t = m.take
            return (
              <div className="vf-row vf-history" key={l.id}>
                <div>
                  <b>{l.name}</b>
                  <small>{t.references.map((x) => x.owner + ' · ' + x.ref.view).join('、')}</small>
                  <small>
                    {t.source} · {t.target.name} v{t.target.version} ·{' '}
                    {t.core ? (t.split ? '估计分层' : '局部补片') : '整图'} · r{t.revision}
                  </small>
                  <p>{t.prompt}</p>
                </div>
                <button onClick={() => restore(l.id)}>继续改稿</button>
              </div>
            )
          })}
        </Sheet>
      )}
    </div>
  ) : null
  return {
    topbarCenterSlot,
    stageBannerSlot,
    viewportAlignedOverlay,
    viewportDockSlot,
    inspector,
    vfxMetaByLayer,
    editContent,
    linkControl: (id: string) => {
      const row = links.find((item) => item.id === id)
      return row ? <LinkChip row={row} open={() => setLinksOpen(id)} /> : null
    },
    sidecarPass,
    setSidecarPass,
    handleRegenerateAiLayer: restore,
    handleReedit3DLayer:
      !ready || busy
        ? undefined
        : (id: string, name: string) => {
            const shadow = vfxMetaByLayer[id]
            if (shadow?.kind === '3d-shadow') {
              const subject = activeLayers.find((l) => l.id === shadow.linkedSubjectLayerId)
              const body = subject && vfxMetaByLayer[subject.id]
              if (!subject || body?.kind !== '3d-prop' || body.shadowId !== id) {
                void enter3D()
                return
              }
              id = subject.id
              name = subject.name
            }
            const meta = vfxMetaByLayer[id]
            if (meta?.kind === '3d-prop' && meta.model.targetId && workspace?.bindings[meta.model.targetId])
              workspace.select(workspace.bindings[meta.model.targetId]!)
            void enter3D({ id, name })
          },
  }
}
