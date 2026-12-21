import type { Object3D } from 'three'
import { structure, hasAncestor } from './composition/structure.ts'
import { entryFor, renderables, sceneForGeometry, type Composition } from './composition/document.ts'
import { createCompositor, paintFrame } from './composition/renderer.ts'
import { newCanvas, areaOf } from './shotImages.ts'
import { readLens } from './camera/match.ts'
import type { EvaluatedScene } from '../creative-scene/api.ts'
import { cameraFraming } from '../creative-scene/host/framing.ts'
import { openShooter } from '../creative-scene/host/render.ts'
import type { SceneModel } from '../creative-scene/models/cache.ts'
import {
  type Target,
  DEMO_SCENE_OBJ,
  type Scene3DChannelAPayload,
  type Scene3DChannelBPayload,
} from './vfxTypes.ts'

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法编码 3D 渲染图像'))
    reader.readAsDataURL(blob)
  })
}

function filterSceneForPass(
  scene: EvaluatedScene,
  mode: 'channel-a' | 'channel-b-foreground' | 'channel-b-all',
  target?: Target,
  selected?: ReadonlySet<string>,
): EvaluatedScene {
  const map = new Map(scene.objects.map((o) => [o.id, o]))
  const objects = scene.objects.map((o) => {
    if (o.kind === 'camera' || o.kind === 'light') return o
    // 人物站位标尺永远不参与导出
    if (o.id === DEMO_SCENE_OBJ.standin) return { ...o, visible: false }
    if (selected || target) {
      if (o.kind === 'group' || selected?.has(o.id) || (target && hasAncestor(map, o.id, target.id))) return o
      // Keep a transform-only parent so children, lights and lenses do not disappear.
      return { ...o, kind: 'group' as const, primitive: undefined, model: undefined }
    }
    if (mode === 'channel-a') {
      // 通道 A：拍空间结构参考（排除前景虚焦反光锥）
      if (hasAncestor(map, o.id, DEMO_SCENE_OBJ.groupCone)) return { ...o, visible: false }
    } else if (mode === 'channel-b-foreground') {
      // 通道 B（仅前景/独立道具）：排除已送给 NB3 写实化的右侧粗模组，避免与 NB3 层重叠
      if (hasAncestor(map, o.id, DEMO_SCENE_OBJ.groupRight) || hasAncestor(map, o.id, DEMO_SCENE_OBJ.mascot))
        return { ...o, visible: false }
    }
    return o
  })
  return { ...scene, objects }
}

// Use the actual scene and renderer, but omit the background and source photo
// layers. Shadows still need the entire scene as casters and receivers.
async function lightingGuide(
  args: Parameters<typeof captureChannelAStructure>[0],
  projection: EvaluatedScene,
  side: number,
) {
  const { cameraId, models, composition: doc, signal, native } = args
  const objects = new Map(projection.objects.map((o) => [o.id, o]))
  const passKeys = new Set(['cast:all', 'contact:all'])
  for (const o of renderables(projection.objects)) {
    if (args.selected && !args.selected.has(o.id)) continue
    if (args.target && !hasAncestor(objects, o.id, args.target.id)) continue
    const e = entryFor(doc, o.id)
    if (!e.flags.visible) continue
    passKeys.add(e.image ? 'illumination:' + o.id + ':all' : 'object:' + o.id)
    passKeys.add('indirect:' + o.id)
    passKeys.add('reflection:' + o.id)
  }
  const compositor = createCompositor()
  try {
    const frame = await compositor.resolve(projection, cameraId, doc, {
      signal,
      models,
      side,
      native,
      passKeys,
      layeredLight: true,
    })
    signal?.throwIfAborted()
    const guide = newCanvas(frame.width, frame.height)
    const ctx = guide.getContext('2d')!
    paintFrame(ctx, frame, undefined, 'composite')
    if (!areaOf(guide)) throw Error('没有可见的场景光影，请检查受光与接影设置，或仅回传结构')
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#858585'
    ctx.fillRect(0, 0, guide.width, guide.height)
    return guide.toDataURL('image/jpeg', 0.94)
  } finally {
    compositor.dispose()
  }
}

/** 通道 A：从真实 SceneEditor 拍出「3D 白模结构图 + Z-Depth 深度图 + 2D 投影选区 + 轮廓校验线」送入 NB3 */
export async function captureChannelAStructure(args: {
  scene: EvaluatedScene
  composition: Composition
  native: (id: string) => Object3D | null
  models: Readonly<Record<string, SceneModel>>
  cameraId: string
  keepObjects?: ReadonlySet<string>
  strictLock: boolean
  lighting?: boolean
  signal?: AbortSignal
  target?: Target
  selected?: ReadonlySet<string>
}): Promise<Scene3DChannelAPayload> {
  const { scene, models, cameraId, strictLock } = args
  const side = 1200
  const framing = cameraFraming(scene, cameraId, side)
  if ('error' in framing) throw new Error(framing.error)

  const doc = args.composition
  // Explicit object properties override the optional sample's initial scopes.
  const hasComposition = scene.objects.some((o) => doc.entries[o.id])
  const filtered = filterSceneForPass(scene, 'channel-a', args.target, args.selected)
  const projection = hasComposition || args.target || args.selected ? scene : filtered
  const sidecars = structure(projection, cameraId, doc, side, {
    guide: true,
    target: args.target,
    selected: args.selected,
    native: args.native,
    keepObjects: args.keepObjects,
  })
  let clayDataUrl = sidecars.clayDataUrl
  if (!hasComposition) {
    const shooter = await openShooter(filtered, models, 'clay')
    try {
      const blob = await shooter.shoot(framing, {
        kind: 'clay',
        type: 'image/png',
        transparent: false,
        depthOfField: false,
        use: 'export',
      })
      await shooter.confirm()
      clayDataUrl = await blobToDataUrl(blob)
    } finally {
      shooter.close()
    }
  }
  const camObj = scene.objects.find((o) => o.id === cameraId)
  const lens = readLens(camObj!, framing)

  return {
    target: args.target ?? { id: 'scene', name: '场景构图' },
    clayDataUrl,
    lightingDataUrl: args.lighting ? await lightingGuide(args, projection, side) : undefined,
    depthDataUrl: sidecars.depthDataUrl,
    contourDataUrl: sidecars.contourDataUrl,
    silhouetteCanvas: sidecars.silhouetteCanvas,
    cameraSummary: `3D 构图 · ${+lens.focal.toFixed(1)} mm · 横滚 ${+lens.roll.toFixed(1)}° · 机高 ${lens.altitude.toFixed(2)} m`,
    objectCount: sidecars.parts.length,
    parts: sidecars.parts,
    picking: sidecars.picking,
    strictLock,
  }
}

// Optional companion for a native, isolated geometry render. Limit casters to
// the shot being sent. Its support, masks and every emitter still come from
// the real scene. No extra virtual floor is inserted.
function geometryShadow(args: Parameters<typeof captureChannelBForeground>[0], filtered: EvaluatedScene) {
  const { scene, composition: doc, cameraId, side, native } = args
  const ids = new Set(renderables(filtered.objects).map((o) => o.id))
  const entries = { ...doc.entries }
  let hasReceiver = false
  for (const o of renderables(scene.objects)) {
    const e = entryFor(doc, o.id)
    const flags = {
      ...e.flags,
      cast: ids.has(o.id) && e.flags.cast,
      receive: !ids.has(o.id) && e.flags.receive,
    }
    if (flags.receive) hasReceiver = true
    entries[o.id] = { ...e, flags }
  }
  if (!hasReceiver) return null
  const compositor = createCompositor()
  try {
    const frame = compositor.render(
      scene,
      cameraId,
      { ...doc, entries },
      { side, onlyShadows: true, final: true, native },
    )
    const c = newCanvas(frame.width, frame.height),
      ctx = c.getContext('2d')!
    ctx.globalCompositeOperation = 'multiply'
    for (const layer of frame.layers) ctx.drawImage(layer.canvas, 0, 0)
    return areaOf(c) ? c : null
  } finally {
    compositor.dispose()
  }
}

/** 原生几何渲染保留物理景深、透明度与随行深度、法线通道。 */
export async function captureChannelBForeground(args: {
  scene: EvaluatedScene
  composition: Composition
  native: (id: string) => Object3D | null
  models: Readonly<Record<string, SceneModel>>
  cameraId: string
  scope: 'foreground' | 'all'
  dofEnabled: boolean
  separateShadow: boolean
  targetLayerId?: string | null
  target?: Target
  selected?: ReadonlySet<string>
  sceneId: string
  side: number
}): Promise<Scene3DChannelBPayload> {
  const { scene, models, cameraId, scope, dofEnabled, separateShadow, targetLayerId } = args
  const framing = cameraFraming(scene, cameraId, args.side)
  if ('error' in framing) throw new Error(framing.error)

  const filtered = filterSceneForPass(
    sceneForGeometry(scene, args.composition),
    scope === 'foreground' ? 'channel-b-foreground' : 'channel-b-all',
    args.target,
    args.selected,
  )
  const sidecars = structure(filtered, cameraId, args.composition, args.side, { native: args.native })
  const shadowCanvas = separateShadow ? geometryShadow(args, filtered) : null

  const shooter = await openShooter(filtered, models, 'lit')
  let rgbaBlob: Blob
  try {
    rgbaBlob = await shooter.shoot(framing, {
      kind: 'lit',
      type: 'image/png',
      transparent: true,
      depthOfField: dofEnabled,
      use: 'export',
    })
    await shooter.confirm()
  } finally {
    shooter.close()
  }

  const camObj = scene.objects.find((o) => o.id === cameraId)
  const focalMm = camObj?.camera?.focal_mm ?? 50
  const fStop = camObj?.camera?.f_stop ?? 1.4
  const isTutorialCone =
    scope === 'foreground' && scene.objects.some((o) => o.id === DEMO_SCENE_OBJ.groupCone)
  const propName = isTutorialCone ? '3D 前景道具（物理虚焦）' : '3D 空间渲染物件'

  return {
    target: args.target,
    selected:args.selected && [...args.selected],
    targetLayerId: targetLayerId ?? null,
    layerName: args.target?.name ?? (isTutorialCone ? '蓝白前景反光锥（3D 空间）' : '3D 空间渲染层'),
    propName,
    focalMm,
    fStop,
    dofEnabled,
    scope,
    rgbaBlob,
    shadowCanvas,
    depthDataUrl: sidecars.depthDataUrl,
    normalDataUrl: sidecars.normalDataUrl,
    sceneDocId: args.sceneId,
    cameraId,
  }
}
