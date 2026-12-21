import type { ObjectUpdate, SceneObject } from '../../creative-scene/api.ts'
import { Euler, Quaternion, Vector3 } from 'three'
import { worldOf } from '../../creative-scene/state/world.ts'
import { elementHeight } from '../composition/geometry.ts'
import type { SceneModel } from '../../creative-scene/models/cache.ts'
import type { MatchPanelState } from '../camera/useMatch.ts'
import { readLens } from '../camera/match.ts'
import type { CompositionTools } from '../composition/useComposition.ts'
import type { SceneCompositeBridge } from '../vfxTypes.ts'
import { batchSubjects } from './subjects.ts'
import { inspections, ownerHex, type Inspection } from '../composition/proxy/fusion.ts'
import { proof, angles } from './reviewProxy.ts'
import { proxyAction, proxyContext, inspectProxy } from './proxyTools.ts'
import { lightTools } from './lightTools.ts'
import { axisSummary } from '../composition/subject/orientation.ts'
import { entryFor, appliesToImage, renderables } from '../composition/document.ts'
import { lightAngles } from '../composition/commands.ts'
import { createCompositor, paintFrame } from '../composition/renderer.ts'
import { elementImage, predictMask, source } from '../composition/media.ts'
import { sceneLights } from '../composition/light.ts'
import { runTools, withNormal, type Scope } from '../composition/subject/tools.ts'
import { verifyTools } from '../composition/subject/contract.ts'
import { normalRequest } from '../composition/subject/requests.ts'
import { currentMap } from '../composition/subject/useSubjectJobs.ts'
import { fitVolume, readSilhouette } from '../composition/subject/field.ts'
import { captureChannelAStructure } from '../scene3dPasses.ts'
import { describeLinks, linkedScope } from './links.ts'
import { canSync, eligible } from '../composition/passGraph.ts'
import { loadDemoImage } from '../vfxCompositeMath.ts'
import { newCanvas } from '../shotImages.ts'
import { addGeometry, alignCamera, editLight, editObject } from './sceneOps.ts'
import { materials } from './references.ts'
import { bool, choice, keys, point, string, type Args } from './args.ts'
import { until, type EditorHost, type Kit, type Session } from './host.ts'

export type SceneInputs = {
  c: CompositionTools
  bridge: SceneCompositeBridge
  models: Record<string, SceneModel>
  cameraId: string
  revision?: string
  frame: number
  match?: MatchPanelState
  readOnly: boolean
  saved: () => boolean
  update: (updates: ObjectUpdate[], label: string) => void
}

function findObject(host: EditorHost, c: CompositionTools, key: unknown, write = false) {
  const o = c.objects.find((o) => host.id('o', o.id) === key)
  if (!o) throw Error('对象已不存在或不在当前工程，请重新读取')
  if (write && c.locked(o.id)) throw Error('对象已锁定，请保留手动设置')
  return o
}
function subjectActions(p: SceneInputs, host: EditorHost, tool: string, a: Args) {
  const { c } = p
  const subject = findObject(host, c, a.subject, true)
  const entry = c.doc.entries[subject.id]
  if (!entry?.image) throw Error('请选择图像主体')
  const scope: Scope = {
    subjects: [{ id: subject.id, name: subject.name, alias: host.id('o', subject.id), entry }],
    lights: sceneLights(c.scene!).map((l) => ({ id: l.id, name: l.name, alias: host.id('o', l.id) })),
    receivers: renderables(c.objects)
      .filter((o) => entryFor(c.doc, o.id).flags.receive && o.id !== subject.id)
      .map((o) => ({ id: o.id, name: o.name, alias: host.id('o', o.id) })),
  }
  if (
    tool === 'set_shadow' &&
    a.mode === 'linked' &&
    !c.objects.some((o) => c.doc.entries[o.id]?.proxyFor === subject.id && !c.doc.entries[o.id]?.fittedProxy)
  )
    throw Error('还没有附加的手工代理')
  const { version: _version, ...args } = a
  const actions = verifyTools(
    [{ name: tool, args }],
    scope.subjects.map((s) => s.alias),
    scope.lights.map((l) => l.alias),
    scope.receivers?.map((r) => r.alias),
  )
  const next = runTools(c.doc, scope, actions, c.locked)
  if (next.changed) c.change(next.document, '助手 · 主体光影')
  c.choose([subject.id])
  c.show()
  return { subject: a.subject, updated: next.changed }
}

async function normalAction(p: SceneInputs, tool: string, a: Args, session: Session) {
  keys(a, 'subject')
  const { c } = p
  const o = findObject(session.host, c, a.subject, true)
  const entry = c.doc.entries[o.id]
  const jobs = c.jobs!
  if (!entry?.image) throw Error('请选择图像主体')
  const task = jobs.tasks[o.id]
  if (tool === 'apply_normal') {
    if (!task?.candidate || !currentMap(task, entry)) throw Error('没有适用于这一版素材的法线候选')
    const candidate = task.candidate
    await session.confirm({
      title: '将这张法线用于主体受光',
      detail: axisSummary(candidate.map.orientation) + '。将应用当前候选的方向设置，可在物件属性中修改。',
      images: [{ src: candidate.map.pixels.toDataURL(), label: '法线候选' }],
      options: ['采用法线'],
    })
    await session.beforeWrite()
    c.patch([o.id], (e) => withNormal(e, candidate.map, task.axes), '助手 · 采用主体法线')
    jobs.clear(o.id)
    c.show()
    return { subject: a.subject, status: '已采用' }
  }
  if (task) throw Error('此主体已有法线任务或候选，请处理后再试')
  const request = normalRequest(entry.image)
  const { input } = request
  await session.confirm({
    title: '生成 1 张 NB3 法线',
    detail: '仅发送这份裁片与蒙版到 RunningHub，可能计费，金额未知。生成后仍需采用。',
    images: [
      { src: input.baseImageDataUrl, label: '主体裁片' },
      { src: input.maskImageDataUrl, label: '蒙版' },
    ],
    options: ['确认生成 1 张法线'],
    paid: true,
  })
  await session.beforeWrite()
  const result = await jobs.execute(o.id, entry, undefined, request)
  if (!result) throw Error('法线未完成，请查看任务状态，不要重复提交')
  return {
    subject: a.subject,
    status: '待采用',
    flat: result.stats.flat,
    orientation: result.map.orientation,
  }
}

async function extractImage(p: SceneInputs, a: Args, session: Session) {
  keys(a, 'source', 'point', 'target', 'placement')
  const { c } = p
  const from = choice(a, 'source', ['selection', 'point', 'portrait', 'layer', 'reference'])
  const placement = choice(a, 'placement', ['free', 'block', 'relight'])
  const plate = c.plate!
  async function prepare() {
    if (from === 'reference') {
      if (placement !== 'free') throw Error('外部参考请独立摆放')
      const refs = materials(session.host, p.bridge.workspace)
      const alias = string(a, 'target')
      const fromReference = refs.native(alias)
      // Retain the same source identity for multiple masks from one photo,
      // just like elements extracted by hand from a single layer.
      const previous = Object.values(c.doc.entries).find(
        (e) => e.image?.source.fromReference === fromReference,
      )
      const asset = previous?.image?.source ?? {
        ...source(await refs.image(alias), '素材 ' + alias),
        fromReference,
      }
      return elementImage(
        asset,
        a.point === undefined ? undefined : await predictMask(asset.pixels, point(a.point), session.signal),
      )
    }
    if (from === 'layer') {
      const layer = c.link?.layers?.find((l) => session.host.id('i', l.id) === a.target)
      if (!layer) throw Error('来源图层不可读')
      const asset = await c.readLayer(layer.id, layer.name)
      return elementImage(
        asset,
        a.point === undefined ? undefined : await predictMask(asset.pixels, point(a.point), session.signal),
      )
    }
    if (a.target !== undefined || (from !== 'point' && a.point !== undefined))
      throw Error('原片点选请仅提供 point，选区或人像提取无需目标编号和坐标')
    const mask =
      from === 'selection'
        ? c.link?.selection
        : await predictMask(plate.pixels, from === 'point' ? point(a.point) : undefined, session.signal)
    if (!mask) throw Error('请先在 2D 圈选或指定点选位置')
    return elementImage(plate, mask)
  }
  const next = await prepare()
  await session.beforeWrite()
  const ids = c.addElement([next], placement !== 'free', placement === 'relight')
  if (!ids?.length) throw Error('未能放置主体')
  return { subject: session.host.id('o', ids[0]), placement }
}

export function sceneKit(host: EditorHost, p: SceneInputs): Kit {
  const { c, bridge, match } = p
  const { workspace } = bridge
  const lighting = lightTools(c, host)
  const id = (key: string) => host.id('o', key)
  const rows = c.updates.map((item) => item.pass)
  const get = (alias: unknown, write = true) => findObject(host, c, alias, write)
  const refs = materials(host, workspace)
  const selected = c.selected.map(id)
  const editingProxy =
    c.editing && c.active
      ? {
          owner: id(c.active.id),
          part: c.linked || !c.part ? undefined : c.partIndex + 1,
          reference: c.linked ? id(c.linked.id) : undefined,
          display: c.mode,
        }
      : undefined
  const scope = () =>
    ['3D 场景', selected.length ? '已选 ' + selected.join('、') : '全景', match && '机位预览']
      .filter(Boolean)
      .join(' · ')
  const camera = c.objects.find((o) => o.id === bridge.initialCameraId)
  const version = JSON.stringify([
    p.revision,
    p.frame,
    p.cameraId,
    host.token(c.doc),
    c.solo?.id,
    c.mode,
    editingProxy,
    selected,
    host.token(workspace.bindings),
    workspace.current,
    bridge.match.locks,
    match?.lens,
    !!match?.loading,
    host.token(c.jobs?.tasks),
    Object.entries(c.proxies?.drafts ?? {}).map(([id, d]) => [
      id,
      d.status,
      host.token(d.views),
      host.token(d.candidate),
      host.token(d.plan),
    ]),
    c.work,
    !!c.mask,
    !!c.draw,
    !!c.reviewing,
    p.readOnly,
  ])
  const subjects = c.objects.filter((o) => c.doc.entries[o.id]?.image)
  const hasModel = subjects.some(
    (o) => c.doc.entries[o.id].subject?.rig?.parts.length || c.proxies?.drafts[o.id]?.candidate,
  )
  const hasFeatures = subjects.some((o) =>
    c.doc.entries[o.id].subject?.rig?.parts.some((part) => part.enabled),
  )
  const hasViews = subjects.some((o) => Object.values(c.proxies?.drafts[o.id]?.views ?? {}).some(Boolean))
  const sources = [
    'plate',
    'composite',
    'shadow',
    'lighting',
    'depth',
    'ownership',
    ...(!c.engineChanged && c.updates.some(canSync) ? ['update'] : []),
    ...(c.scene?.render.engine === 'realtime_gi' ? ['indirect', 'reflection'] : []),
    ...(subjects.length
      ? ['subject', 'alignment', 'base', 'detail', 'fused', 'influence', 'shape', 'proof']
      : []),
    ...(hasModel ? ['proxy', 'proxy_angles'] : []),
    ...(hasFeatures ? ['proxy_features'] : []),
    ...(hasViews ? ['proxy_views'] : []),
  ]
  const describe = () => {
    const lights = sceneLights(c.scene!)
    const world = worldOf(c.objects)
    const colors = new Map(renderables(c.objects).map((o, i) => [o.id, ownerHex(i + 1)]))
    const subject = (o: SceneObject) => {
      const e = c.doc.entries[o.id]
      if (!e?.image) return
      const s = e.subject
      const mask = readSilhouette(e.image.pixels)
      const transform = world(o.id)
      return {
        height: +elementHeight(e.image, o, transform).toFixed(5),
        camera_depth: c.frame
          ? -new Vector3().setFromMatrixPosition(transform).applyMatrix4(c.frame.camera.matrixWorldInverse).z
          : undefined,
        crop: e.image.bounds,
        partitionColor: e.flags.visible || e.flags.block ? colors.get(o.id) : undefined,
        sourceSize: [e.image.source.pixels.width, e.image.source.pixels.height],
        alignment: e.image.aligned ? 'plate' : 'free',
        fromReference: e.image.source.fromReference ? host.id('r', e.image.source.fromReference) : undefined,
        fromLayer: e.image.source.fromLayer ? host.id('i', e.image.source.fromLayer) : undefined,
        snapshot: e.image.source.fromLayer
          ? c.link?.layers?.find((l) => l.id === e.image!.source.fromLayer)?.version ===
            e.image.source.layerVersion
            ? 'current'
            : 'retained'
          : undefined,
        estimatedDepth: fitVolume(mask).depth,
        coverage: +mask.coverage.toFixed(3),
        proxy: proxyContext(e, c.proxies?.drafts[o.id]),
        shadow: s?.proxyMode ?? 'default',
        shape: s?.shape,
        normal: s?.normal ?? 'flat',
        hasMap: !!s?.map,
        mapSource: s?.map?.kind,
        normalFallback: s?.beforeMap,
        gain: s?.gain,
        muted: s?.muted,
        lights: lighting.links(o.id),
        flipX: !!s?.flipX,
        flipY: !!s?.flipY,
        occlusion: s?.proxyMode === 'mesh' ? s.rig?.occlusion : (s?.selfOcclusion ?? 0),
        orientation: s?.map?.orientation,
        protected: !!s?.exclude?.length,
        candidateOrientation: c.jobs?.tasks[o.id]?.candidate?.map.orientation,
        skipReceivers: s?.skipReceivers?.map(id),
        normalTask: c.jobs?.tasks[o.id]?.status,
      }
    }
    return {
      ...refs.describe(),
      ...lighting.describe(),
      viewport: c.work?.view ?? c.mode,
      renderEngine: c.scene?.render.engine,
      needsNewPasses: c.engineChanged,
      handEditing: !!c.panelOpen,
      ...describeLinks(host, rows),
      selected,
      editingProxy,
      size: [bridge.size.width, bridge.size.height],
      selection: !!c.link?.selection,
      layers: c.link?.layers?.map((l) => ({
        id: host.id('i', l.id),
        title: l.name.slice(0, 60),
        visible: l.visible,
      })),
      camera: match?.lens ?? (camera && readLens(camera, bridge.size)),
      locks: bridge.match.locks,
      cameraDraft: !!match,
      emitting: lights.map((l) => ({
        id: id(l.id),
        type: l.spec.type,
        color: l.spec.color,
        intensity: l.spec.intensity,
        cast: l.spec.cast_shadow,
      })),
      objects: c.objects.map((o) => {
        const e = entryFor(c.doc, o.id)
        // edit_object accepts XYZ degrees. Keep readback in the same units.
        const angles = new Euler().setFromQuaternion(new Quaternion().fromArray(o.transform.rotation))
        return {
          id: id(o.id),
          title: o.name.slice(0, 60),
          kind: e.image ? 'image' : (o.primitive?.builtin ?? o.kind),
          parent: o.parent_id ? id(o.parent_id) : undefined,
          enabled: o.visible,
          locked: c.locked(o.id),
          flags: !o.light && !o.camera ? e.flags : undefined,
          transform: {
            ...o.transform,
            rotation: [angles.x, angles.y, angles.z].map((n) => +((n * 180) / Math.PI).toFixed(4)),
          },
          dimensions: o.primitive?.params,
          light: o.light && { ...o.light, ...lightAngles(c.objects, o.id) },
          subject: subject(o),
          links: !e.image && appliesToImage(o) ? lighting.links(o.id) : undefined,
          owner: e.proxyFor ? id(e.proxyFor) : undefined,
        }
      }),
    }
  }
  return {
    label: [
      '3D 场景',
      match
        ? '匹配照片'
        : selected.length
          ? c.active?.name + (selected.length > 1 ? ' 等 ' + selected.length + ' 个' : '')
          : c.objects.length + ' 个物件',
    ].join(' · '),
    ready: () => !!c.scene && !!c.frame && !!c.plate && !match?.loading && p.saved(),
    title: (alias) =>
      rows.find((row) => host.id('i', row.id) === alias)?.name ??
      lighting.group(alias)?.name ??
      c.objects.find((o) => id(o.id) === alias)?.name ??
      refs.title(alias),
    scope,
    sources,
    previewStamp: (type, target) => {
      if (type === 'plate') return c.plate ? String(host.token(c.plate.pixels)) : undefined
      if (type === 'subject') {
        const subject = subjects.find((o) => id(o.id) === target)
        return subject ? String(host.token(c.doc.entries[subject.id].image?.pixels)) : undefined
      }
      if (!p.saved() || match?.loading || c.draw || c.mask || c.work) return
      // Toolbar mode, selection, job progress and editor locks don't affect
      // the requested render. Scope geometry diagnostics to their own draft.
      const o = target && subjects.find((item) => id(item.id) === target)
      const draft = o ? c.proxies?.drafts[o.id] : undefined
      if (o && type.startsWith('proxy')) {
        return JSON.stringify([
          host.token(c.doc.entries[o.id]),
          host.token(draft?.candidate),
          host.token(draft?.views),
          draft?.returnPart,
          type === 'proxy_angles' ? [p.revision, p.cameraId, p.frame] : null,
        ])
      }
      return JSON.stringify([
        p.revision,
        p.frame,
        p.cameraId,
        host.token(c.doc),
        host.token(c.plate?.pixels),
        type === 'update' ? [c.link?.revision, c.updates.filter(canSync).map((item) => item.pass.id)] : null,
        match?.lens,
        Object.entries(p.models).map(([key, model]) => [key, host.token(model)]),
      ])
    },
    version,
    editVersion: JSON.stringify([
      p.revision,
      p.frame,
      p.cameraId,
      host.token(c.doc),
      host.token(workspace.bindings),
      bridge.match.locks,
      match?.lens,
      c.work,
      editingProxy,
      !!c.mask,
      !!c.draw,
      p.readOnly,
    ]),
    describe,
    picture: async (type, target, signal) => {
      if (type === 'update') {
        const pair = await c.compareLinks({ signal })
        if (!pair) throw Error('关联图层预览不可用')
        const left = await loadDemoImage(pair.before)
        const scale = Math.min(1, 510 / left.naturalWidth, 1024 / left.naturalHeight)
        const w = Math.max(1, Math.round(left.naturalWidth * scale))
        const h = Math.max(1, Math.round(left.naturalHeight * scale))
        const comparison = newCanvas(2 * w + 4, h)
        const context = comparison.getContext('2d')!
        context.drawImage(left, 0, 0, w, h)
        context.drawImage(await loadDemoImage(pair.after), w + 4, 0, w, h)
        return comparison
      }
      if (type === 'plate') return c.plate!.pixels
      if (type === 'proxy_angles') return angles(p, get(target, false))
      if (type === 'proof' || Object.hasOwn(inspections, type)) {
        const view = type as 'proof' | Inspection
        const owner =
          target === undefined && (view === 'ownership' || view === 'depth') ? undefined : get(target, false)
        if (owner && !c.doc.entries[owner.id]?.image) throw Error('请选择图像主体')
        return proof(p, view, owner?.id ?? '', signal)
      }
      if (type === 'proxy' || type === 'proxy_features' || type === 'proxy_views') {
        const o = get(target, false)
        return inspectProxy(entryFor(c.doc, o.id), c.proxies?.drafts[o.id], type)
      }
      if (type === 'subject') {
        const e = c.doc.entries[get(target, false).id]
        if (!e?.image) throw Error('请指定独立的图像主体')
        return e.image.pixels
      }
      const channel = type === 'reflection' || type === 'indirect'
      if (channel && c.scene?.render.engine !== 'realtime_gi') throw Error('此通道需要启用实时 GI')
      if (!channel && !['shadow', 'composite', 'lighting'].includes(type)) throw Error('当前预览不可用')
      const renderer = createCompositor()
      try {
        const frame = await renderer.resolve(c.scene!, p.cameraId, c.doc, {
          signal,
          models: p.models,
          side: 1024,
          native: c.native,
          onlyShadows: type === 'shadow',
          onlyLights: type === 'lighting',
          layeredLight: true,
          solo: type === 'lighting' && target ? lighting.channel(target).lights : undefined,
        })
        const out = newCanvas(frame.width, frame.height)
        paintFrame(
          out.getContext('2d')!,
          frame,
          c.doc.background === 'plate' ? c.plate?.pixels : undefined,
          type === 'shadow' ? 'shadows' : type === 'lighting' ? 'lights' : channel ? type : 'composite',
        )
        return out
      } finally {
        renderer.dispose()
      }
    },
    execute: async (tool, a, session) => {
      if (c.blocked || c.panelOpen || p.readOnly) throw Error('当前正在手动编辑、预览或渲染，请先完成这一步')
      if (match && tool !== 'match_camera') throw Error('机位仍在预览，请先确认或关闭匹配')
      switch (tool) {
        case 'switch_view':
          keys(a, 'view')
          if (choice(a, 'view', ['2d', '3d']) === '2d') {
            c.backToImage()
            await until(() => !host.scene || undefined, session.signal)
          }
          return { active: a.view }
        case 'add_geometry': {
          const ids = addGeometry(p, a, a.owner !== undefined ? get(a.owner) : undefined)
          if (!ids?.length) throw Error('未能添加几何')
          return { created: ids.map(id) }
        }
        case 'set_render_engine': {
          keys(a, 'engine')
          const engine = choice(a, 'engine', ['realtime_gi', 'workbench'])
          if (c.unavailable) throw Error('请先完成机位编辑')
          c.setEngine(engine)
          return { engine }
        }
        case 'set_light':
          return lighting.link(a)
        case 'edit_light_group':
          return lighting.editGroup(a)
        case 'paint_light_mask':
          return lighting.paint(a)
        case 'inspect_lighting':
          return lighting.inspect(a)
        case 'edit_light':
          return { lamp: id(editLight(p, a, a.target !== undefined ? get(a.target) : undefined)) }
        case 'edit_object':
          return editObject(p, a, get(a.target))
        case 'match_camera':
          return alignCamera(p, a, session)
        case 'bind_reference':
          if (a.target !== 'free') get(a.target)
          return refs.bind(a, c.objects)
        case 'extract_subjects':
          return batchSubjects(p, a, session)
        case 'add_element':
          return extractImage(p, a, session)
        case 'add_proxy_part':
        case 'set_proxy_view':
        case 'generate_proxy':
        case 'resume_proxy':
        case 'apply_proxy':
        case 'repair_proxy':
        case 'paint_proxy_mask':
        case 'adjust_proxy':
          return proxyAction(c, get(a.subject).id, tool, a, session, refs)
        case 'prepare_nb3_normal':
        case 'apply_normal':
          return normalAction(p, tool, a, session)
        case 'send_structure': {
          keys(a, 'target', 'strict', 'lighting', 'keep_selection')
          const keepSelection =
            a.keep_selection === undefined ? !!c.link?.selection : bool(a, 'keep_selection')
          if (keepSelection && !c.link?.selection) throw Error('没有可保留的 2D 选区，请先核对修改范围')
          const o = a.target !== undefined ? get(a.target, false) : undefined
          const payload = await captureChannelAStructure({
            scene: c.scene!,
            composition: c.doc,
            native: c.native,
            models: p.models,
            cameraId: p.cameraId,
            target: o ? { id: o.id, name: o.name } : undefined,
            strictLock: a.strict !== undefined && bool(a, 'strict'),
            lighting: a.lighting !== undefined && bool(a, 'lighting'),
            signal: session.signal,
            keepObjects: new Set(
              Object.values(workspace.bindings)
                .filter((b) => b.refs.length)
                .map((b) => b.id),
            ),
          })
          await session.beforeWrite()
          bridge.onSendChannelA({ ...payload, keepSelection, cameraVersion: bridge.match.version })
          // A previous selection may still be published while the imported
          // silhouette is being committed. Match the actual canvas instance.
          await until(
            () => (!host.scene && host.image?.receivedGuide?.(payload.silhouetteCanvas)) || undefined,
            session.signal,
          )
          return {
            structure: '已回传 2D 结构、深度和轮廓',
            target: id(payload.target.id),
            lighting: !!payload.lightingDataUrl,
            keptSelection: keepSelection,
          }
        }
        case 'render_layers': {
          const requested = choice(a, 'passes', ['all', 'shadows', 'lights', 'linked'])
          if (requested === 'linked') {
            const scope = linkedScope(host, rows, a)
            const ids = await c.syncLinks(scope, session)
            const retained = rows.filter((row) => row.pending?.length && !eligible(row, scope))
            return {
              layers: (ids ?? []).map((k) => host.id('i', k)),
              passes: requested,
              scope: typeof scope === 'object' ? 'single' : scope,
              retained: retained.map((row) => host.id('i', row.id)),
              hiddenRetained: retained.filter((row) => row.hidden).map((row) => host.id('i', row.id)),
            }
          }
          keys(a, 'passes', 'split', 'channel', 'subject')
          const split =
            a.split === undefined ? c.split : choice(a, 'split', ['combined', 'light', 'object', 'group'])
          if (a.subject !== undefined && a.channel === undefined) throw Error('请同时指定灯或灯组编号')
          if (a.channel !== undefined && (requested !== 'lights' || !['light', 'group'].includes(split)))
            throw Error('仅逐灯或逐组补光可指定通道')
          const target =
            a.channel === undefined
              ? undefined
              : {
                  channelId: lighting.channel(a.channel).id,
                  objectId: a.subject === undefined ? undefined : lighting.subject(a.subject, false).id,
                }
          const ids = await c.outputLayers(requested, split, session, target)
          if (!ids) throw Error('没有写入图层')
          return { layers: ids.map((k) => host.id('i', k)), passes: requested, split }
        }
        default:
          return subjectActions(p, host, tool, a)
      }
    },
  }
}
