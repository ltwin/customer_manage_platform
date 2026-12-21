import { canReissue, describeContent, type Registry, type EditAction } from '../composition/layerNodes.ts'
import type { CompositeResult } from '../composition/document.ts'
import type { PreviousPass } from '../composition/delivery.ts'
import type { LinkMode } from '../composition/passGraph.ts'
import { canvasToPngBlob } from '../vfxCompositeMath.ts'
import { generateLayerID } from '../../creative-image/api.ts'
import { layerCommand } from '../../creative-image/state/editPlan.ts'
import type { SelectionCommand } from '../../creative-image/state/selection.ts'
import { predictMask } from '../composition/media.ts'
import { areaOf, asCanvas, cropCanvas, toSelection } from '../shotImages.ts'
import type { HookArgs } from '../useVfxExtension.tsx'
import type { Submission } from '../useCandidates.ts'
import type { DualLayerMasks } from '../vfxCompositeMath.ts'
import type { Binding, CropMode, ShotWorkspace, Take } from '../vfxTypes.ts'
import { bool, choice, keys, number, point, string, type Args } from './args.ts'
import { materials } from './references.ts'
import { until, type EditorHost, type Kit, type Session } from './host.ts'

type Inputs = {
  args: HookArgs
  links: PreviousPass[]
  aiLayers: string[]
  registry: Registry
  setLinkMode: (id: string, mode: LinkMode) => Promise<void>
  changeContent: (id: string, action: EditAction) => Promise<string>
  reissueLayer: (
    id: string,
    hide: boolean,
    revision?: string,
    done?: CompositeResult['settled'],
    signal?: AbortSignal,
  ) => Promise<void>
  workspace: ShotWorkspace
  dualMasks: DualLayerMasks | null | undefined
  holdout: HTMLCanvasElement | null
  receivedGuide: (mask: HTMLCanvasElement) => boolean
  ring: number
  cropMode: CropMode
  resolution: '1k' | '2k'
  protectSelection: () => Promise<void>
  target: Binding
  activeScheme: string
  take?: Take
  result: { urls: string[] } | null
  busyCommit: boolean
  approval: Submission | null
  running: boolean
  stale: boolean
  enter: () => Promise<void>
  adopt: () => Promise<string[] | undefined>
  discard: () => void
  renderPatch: () => Promise<HTMLCanvasElement | undefined | null>
  generate: (
    engine: 'cloud' | 'local',
    prompt: string,
    crop: CropMode,
    target: Binding,
  ) => Promise<{ draft: Submission; start: () => Promise<{ ready?: boolean; error?: string } | undefined> }>
}
async function region(args: HookArgs, a: Args, session: Session) {
  keys(a, 'shape', 'operation', 'points')
  const op = a.operation === undefined ? 'replace' : choice(a, 'operation', ['replace', 'add', 'subtract'])
  const shape = choice(a, 'shape', ['point', 'portrait', 'polygon', 'ellipse', 'rectangle', 'clear'])
  const { width, height } = args.activeCanvas
  const pts = Array.isArray(a.points) ? a.points.map(point) : []
  let cmd: SelectionCommand | null = null
  if (shape === 'point' || shape === 'portrait') {
    if (shape === 'point' && pts.length !== 1) throw Error('点选需要一个坐标')
    const input = await asCanvas(await args.capture())
    const mask = await predictMask(input, shape === 'point' ? pts[0] : undefined, session.signal)
    const command = toSelection(mask, width, height)
    if (command.type !== 'mask') throw Error('缺少蒙版')
    cmd = { ...command, op }
  } else if (shape !== 'clear') {
    if (shape === 'polygon' ? pts.length < 3 || pts.length > 256 : pts.length !== 2)
      throw Error('请检查选区坐标')
    cmd = {
      type: 'draw',
      shape: {
        kind: shape === 'rectangle' ? 'rect' : shape === 'polygon' ? 'lasso' : 'ellipse',
        points: pts.map((p) => ({ x: p.x * width, y: p.y * height })),
      },
      op,
      feather: 0,
    }
  }
  await session.beforeWrite()
  await args.executeSelection(cmd)
  return { selection: shape }
}

export function imageKit(host: EditorHost, p: Inputs): Kit {
  const { args, workspace, dualMasks, holdout, take } = p
  const { width, height } = args.activeCanvas
  const refs = materials(host, workspace)
  const alias = (id: string) => host.id('i', id)
  const byId = new Map(args.activeLayers.map((l) => [l.id, l]))
  const chosen = args.selectedID && alias(args.selectedID)
  const candidate = take ? 'c' + host.token(take) : undefined
  const scope = () =>
    [
      '2D',
      chosen && '图层 ' + chosen,
      dualMasks ? '当前选区' : '全幅',
      workspace.current !== 'free' && '目标 ' + host.id('o', workspace.current),
    ]
      .filter(Boolean)
      .join(' · ')
  const busy = p.busyCommit || p.running || !!p.approval
  const guard = () => {
    if (busy || p.result) throw Error('请先处理当前候选或等待任务结束')
  }
  return {
    ready: () => args.ready && !!args.revision && !!args.sessionRef.current && !p.busyCommit,
    sources: [
      'canvas',
      ...(dualMasks ? ['selection'] : []),
      ...(refs.count ? ['reference'] : []),
      ...(candidate && !p.running ? ['candidate'] : []),
    ],
    previewStamp: (source, target) => {
      if (source === 'reference') return refs.stamp(target)
      if (!args.ready || !args.revision || p.busyCommit) return
      return JSON.stringify([
        args.revision,
        width,
        height,
        source === 'selection' ? [host.token(args.selection), host.token(holdout)] : null,
        source === 'candidate' ? [candidate, p.ring, p.activeScheme, host.token(p.result)] : null,
      ])
    },
    editVersion: JSON.stringify([
      args.revision,
      p.links.map((l) => [l.id, l.mode]),
      host.token(args.selection),
      host.token(holdout),
      p.cropMode,
      p.resolution,
      p.ring,
      host.token(workspace.bindings),
      workspace.current,
      chosen,
    ]),
    version: JSON.stringify([
      args.revision,
      p.links.map((l) => [l.id, l.mode]),
      host.token(args.selection),
      host.token(holdout),
      p.cropMode,
      p.resolution,
      p.ring,
      host.token(workspace.bindings),
      workspace.current,
      chosen,
      candidate,
      p.activeScheme,
      p.running,
      !!p.approval,
    ]),
    label: [
      '2D 图像',
      dualMasks ? '选区已就绪' : args.activeLayers.length + ' 个图层',
      refs.count ? refs.count + ' 张参考' : '',
    ]
      .filter(Boolean)
      .join(' · '),
    scope,
    title: (key) => args.activeLayers.find((l) => alias(l.id) === key)?.name ?? refs.title(key),
    receivedGuide: p.receivedGuide,
    describe: () => ({
      size: [width, height],
      ...refs.describe(),
      selected: chosen,
      selection: dualMasks ? areaOf(dualMasks.coreCanvas) : null,
      protected: !!holdout,
      maskRequired: !(args.bridge?.blank && args.activeLayers.length === 1),
      transitionPx: p.ring,
      cropMode: p.cropMode,
      resolution: p.resolution,
      structure: p.target.guide
        ? {
            lighting: !!p.target.guide.lightingDataUrl,
            keptSelection: !!p.target.guide.keepSelection,
            cameraChanged: p.target.guide.cameraVersion !== args.bridge?.cameraVersion,
            parts: p.target.guide.parts.map((part) => host.id('o', part.id)),
          }
        : undefined,
      sceneLinks: p.links.map((l) => ({
        layer: alias(l.id),
        mode: l.mode,
        source: l.objectId ? host.id('o', l.objectId) : undefined,
        protected: l.locked ? 'locked' : (l.protection ?? l.issue),
        changes: l.pending,
        empty: l.receipt?.vacant,
      })),
      independentPatches: p.aiLayers.map(alias),
      layers: args.activeLayers.map((l) => ({
        id: alias(l.id),
        title: l.name.slice(0, 60),
        kind: l.kind,
        ...describeContent(l, byId, p.registry),
        visible: l.visible,
        opacity: l.opacity,
        locked: l.locked_all,
      })),
      candidate: candidate
        ? {
            id: candidate,
            stale: p.stale,
            actions: [p.stale ? 'insert' : 'apply', 'discard'],
            engine: take?.source,
            versions: p.result?.urls.filter(Boolean).length,
          }
        : null,
      running: busy,
    }),
    addFiles: async (files) => {
      await refs.add(files)
    },
    picture: async (source, target) => {
      if (source === 'reference') return refs.image(target)
      if (source === 'candidate') {
        if (!candidate || !take || (target && target !== candidate)) throw Error('当前没有对应候选')
        const patch = await p.renderPatch()
        if (!patch) throw Error('候选尚未就绪')
        const c = await asCanvas(p.stale ? await args.capture() : take.base)
        c.getContext('2d')!.drawImage(patch, 0, 0)
        return c
      }
      const c = await asCanvas(await args.capture())
      if (source === 'canvas') return c
      if (source !== 'selection' || !dualMasks) throw Error('没有可共享的选区')
      const mask = dualMasks.coreCanvas
      const box = areaOf(mask)
      if (!box) throw Error('当前选区为空')
      const ctx = c.getContext('2d')!
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(mask, 0, 0)
      return cropCanvas(c, box)
    },
    execute: async (tool, a, session) => {
      if (tool === 'review_candidate') {
        keys(a, 'target', 'action')
        if (!candidate || candidate !== a.target || p.running) throw Error('请核对候选编号和当前状态')
        const action = choice(a, 'action', ['apply', 'insert', 'discard'])
        if (action === 'discard') {
          p.discard()
          return { discarded: candidate }
        }
        if (p.stale !== (action === 'insert'))
          throw Error(
            p.stale ? '原稿已改。先核对候选，获准后用 insert 独立置入。' : '请用 apply 采用当前候选',
          )
        await session.beforeWrite()
        const ids = await p.adopt()
        if (!ids?.length) throw Error('未能采用候选，请查看编辑器提示')
        return { applied: ids.map(alias) }
      }
      guard()
      switch (tool) {
        case 'switch_view': {
          keys(a, 'view')
          if (choice(a, 'view', ['2d', '3d']) === '3d') {
            await p.enter()
            await until(() => host.scene?.ready() || undefined, session.signal, 35000)
          }
          return { active: a.view }
        }
        case 'place_image': {
          keys(a, 'reference', 'center', 'name', 'fit')
          const id = string(a, 'reference')
          const fit = a.fit === undefined ? 'native' : choice(a, 'fit', ['cover', 'contain', 'native'])
          const center = a.center === undefined ? { x: 0.5, y: 0.5 } : point(a.center)
          const name = a.name === undefined ? '置入素材 ' + id : string(a, 'name', 80)
          const pixels = await refs.image(id)
          const blob = refs.file(id) ?? (await canvasToPngBlob(pixels))
          await session.beforeWrite()
          const layer = await args.placeImage(
            blob,
            { width: pixels.width, height: pixels.height },
            name,
            center,
            fit,
            session.signal,
          )
          return { layer: alias(layer), name }
        }
        case 'prepare_layer': {
          keys(a, 'target', 'action', 'hide_original')
          const layer = args.activeLayers.find((l) => alias(l.id) === a.target)
          if (!layer) throw Error('找不到图层')
          const action = choice(a, 'action', ['paint', 'clip', 'copy', 'rasterize', 'reissue'])
          if (action === 'reissue') {
            if (!canReissue(layer, p.registry)) throw Error('此层没有可重渲染的分层通道')
            let response: Parameters<NonNullable<CompositeResult['settled']>>[0] | undefined
            await p.reissueLayer(
              layer.id,
              a.hide_original === undefined ? false : bool(a, 'hide_original'),
              args.revision,
              (out) => {
                response = out
              },
              session.signal,
            )
            const result = await until(() => response, session.signal, 120000)
            if ('error' in result) throw result.error
            return { action, layer: alias(result.ids[0]!), original: a.target }
          }
          if (a.hide_original !== undefined) throw Error('仅重新渲染时可以指定是否隐藏原层')
          const id = await p.changeContent(layer.id, action)
          return { action, layer: alias(id), node: 'raster', linked: false }
        }
        case 'set_layer_link': {
          keys(a, 'target', 'mode')
          const row = p.links.find((l) => alias(l.id) === a.target)
          if (!row || row.locked) throw Error('请选择已回传且未锁定的图层')
          const mode = choice(a, 'mode', ['live', 'frozen'])
          if (mode === 'live' && row.protection) throw Error('图层已有手修，不能自动接管')
          await p.setLinkMode(row.id, mode)
          return { layer: a.target, mode, updated: mode !== row.mode }
        }
        case 'edit_layer': {
          keys(a, 'target', 'name', 'opacity', 'visible', 'select')
          const layer = args.activeLayers.find((l) => alias(l.id) === a.target)
          const editor = args.sessionRef.current
          if (!layer || !editor) throw Error('找不到图层')
          const patch = {
            ...(a.name !== undefined ? { name: string(a, 'name', 80) } : {}),
            ...(a.opacity !== undefined ? { opacity: number(a, 'opacity', 0, 1) } : {}),
            ...(a.visible !== undefined ? { visible: bool(a, 'visible') } : {}),
          }
          const select = a.select !== undefined && bool(a, 'select')
          if (Object.keys(patch).length) {
            if (layer.locked_all) throw Error('图层已锁定')
            const op = layerCommand(
              [...args.activeLayers],
              { op: 'update_layers', layers: [{ id: layer.id, ...patch }] },
              generateLayerID,
            )
            await editor.commitOps({ label: '助手 · 调整图层', ops: [op] })
          } else if (!select) throw Error('未提供图层改动')
          if (select) args.selectLayer(layer.id, false)
          return { target: a.target, ...patch, select }
        }
        case 'select_region':
          if (a.shape === 'protect') {
            keys(a, 'shape')
            await session.beforeWrite()
            await p.protectSelection()
            return { protected: true, selection: '除保护区外的画面' }
          }
          return region(args, a, session)
        case 'bind_reference':
          return refs.bind(a)
        case 'make_candidate': {
          keys(a, 'engine', 'prompt', 'area', 'crop', 'target')
          const bounds = choice(a, 'area', ['full', 'selection'])
          if ((bounds === 'selection') !== !!dualMasks)
            throw Error('选区与指定范围不一致。不能扩大修改范围，请核对选区')
          const engine = choice(a, 'engine', ['nb3', 'local'])
          const cropMode = a.crop === undefined ? p.cropMode : bool(a, 'crop') ? 'crop' : 'full'
          if (engine === 'nb3' && p.cropMode === 'crop' && cropMode !== 'crop')
            throw Error('创作者已选择仅发送局部裁片，不能扩大分享范围')
          const target =
            a.target === undefined
              ? p.target
              : Object.values(workspace.bindings).find((b) => host.id('o', b.id) === a.target)
          if (!target || (target.guide && target !== p.target)) throw Error('请先对齐目标的结构与选区')
          const { draft, start } = await p.generate(
            engine === 'nb3' ? 'cloud' : 'local',
            string(a, 'prompt', 1600),
            cropMode,
            target,
          )
          session.check()
          const req = draft.request
          if (req) {
            const images = [{ src: req.baseImageDataUrl, label: req.localCropHint ? '局部底图' : '底图' }]
            if (req.maskImageDataUrl) images.push({ src: req.maskImageDataUrl, label: '实际蒙版' })
            if (req.overview) images.push({ src: req.overview.dataUrl, label: '全图参考' })
            if (req.structure3D)
              images.push(
                { src: req.structure3D.clayDataUrl, label: '结构' },
                { src: req.structure3D.depthDataUrl, label: '深度' },
              )
            if (req.structure3D?.lightingDataUrl)
              images.push({ src: req.structure3D.lightingDataUrl, label: '场景光影' })
            for (const r of req.references) images.push({ src: r.dataUrl, label: r.name })
            await session.confirm({
              title: 'NB3 · 生成 1 张候选',
              detail:
                req.prompt +
                ' · ' +
                req.resolution.toUpperCase() +
                ' · ' +
                (req.overview
                  ? '局部裁片附全图缩略参考，只写回白色区域。'
                  : req.localCropHint
                    ? '仅局部裁片，不附全图。'
                    : req.maskImageDataUrl
                      ? '全幅底图，只写回白色区域。'
                      : '') +
                '发送下列素材到 RunningHub，可能消耗积分，金额未知。',
              images,
              options: ['确认生成 1 张'],
              paid: true,
            })
          }
          await session.beforeWrite()
          const result = await start()
          if (!result?.ready) throw Error(result?.error ?? '任务结果未知，请勿重新提交')
          return { candidate: 'c' + host.token(draft.take), state: '待采用', engine }
        }
        case 'export_artwork': {
          keys(a)
          const url = await args.capture()
          await session.confirm({
            title: '下载合成画面',
            detail: width + ' × ' + height + ' · PNG，保留原画幅',
            options: ['下载 PNG'],
          })
          await session.beforeWrite()
          const link = document.createElement('a')
          link.download = '合成作品.png'
          link.href = url
          link.click()
          return { download: '已请求浏览器保存 PNG', width, height }
        }
        default:
          throw Error('此操作需要进入 3D，请先切换视图')
      }
    },
  }
}
