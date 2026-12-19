import * as T from 'three'
import type { EvaluatedScene } from '../../creative-scene/api.ts'
import { type Composition, type Stroke, type Split, isLit, shadowSet } from './document.ts'
import { lensCamera } from './geometry.ts'
import { attachEmitter, sceneSurfaces } from './surfaces.ts'
import { ambientOf, sceneLights } from './light.ts'
import { measureLights, surfaceInputs, type Surface, type Part } from './lightingPass.ts'
import { vertex, imageFragment } from './shaders.ts'
import { outline } from './structure.ts'
import { newCanvas } from '../shotImages.ts'
import { lightExclusion } from './subject/normal.ts'

export type { Split } from './document.ts'
export type ViewMode = 'composite' | 'shadows' | 'guides' | 'plate'
export type LayerFrame = {
  name: string
  objectId?: string
  lightId?: string
  canvas: HTMLCanvasElement
  shadow: boolean
  illumination?: boolean
  key: string
}
export type Frame = { layers: LayerFrame[]; lines?: HTMLCanvasElement; width: number; height: number }
type Options = {
  side: number
  final?: boolean
  guides?: boolean
  selected?: string[]
  split?: Split
  onlyShadows?: boolean
  onlyLights?: boolean
  layeredLight?: boolean
  native?: (id: string) => T.Object3D | null
}

export function paintProtection(strokes: Stroke[], w: number, h: number) {
  if (!strokes.length) return
  const c = newCanvas(w, h),
    ctx = c.getContext('2d')!
  ctx.lineCap = ctx.lineJoin = 'round'
  for (const stroke of strokes) {
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over'
    ctx.lineWidth = 2 * w * stroke.radius
    const p = stroke.points[0]
    ctx.beginPath()
    ctx.moveTo(p.x * w, p.y * h)
    ctx.lineTo(p.x * w + 0.001, p.y * h)
    for (const q of stroke.points) ctx.lineTo(q.x * w, q.y * h)
    ctx.stroke()
  }
  return c
}
export function paintFrame(
  ctx: CanvasRenderingContext2D,
  frame: Frame,
  plate: HTMLImageElement | HTMLCanvasElement | undefined,
  mode: ViewMode,
) {
  const { width: w, height: h } = ctx.canvas
  ctx.clearRect(0, 0, w, h)
  if (mode === 'shadows') {
    ctx.fillStyle = '#e7e7e7'
    ctx.fillRect(0, 0, w, h)
  } else if (plate) ctx.drawImage(plate, 0, 0, w, h)
  if (mode === 'plate') return
  for (const layer of frame.layers) {
    if (mode === 'shadows' && !layer.shadow) continue
    ctx.globalCompositeOperation = layer.shadow ? 'multiply' : layer.illumination ? 'screen' : 'source-over'
    ctx.drawImage(layer.canvas, 0, 0, w, h)
  }
  ctx.globalCompositeOperation = 'source-over'
  if (mode !== 'shadows' && frame.lines) ctx.drawImage(frame.lines, 0, 0, w, h)
}
export function createCompositor() {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true })
  renderer.autoClear = false
  renderer.setClearColor(0, 0)
  renderer.setPixelRatio(1)
  let programError = false
  renderer.debug.onShaderError = (gl, _program, vs, fs) => {
    console.error(gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs))
    programError = true
  }
  // Retain the last frame's materials until their replacements have been
  // compiled. Shader programs can then be reused during a continuous drag.
  let previous: T.Material[] = []
  function render(scene: EvaluatedScene, id: string, doc: Composition, options: Options): Frame {
    const { camera, width, height } = lensCamera(scene, id, options.side)
    if (Math.max(width, height) > renderer.capabilities.maxTextureSize) throw Error('当前设备无法按画布尺寸渲染')
    if (renderer.domElement.width !== width || renderer.domElement.height !== height)
      renderer.setSize(width, height, false)
    const world = new T.Scene()
    const release = new Set<{ dispose: () => void }>()
    const materials: T.Material[] = []
    function own<T extends { dispose: () => void }>(item: T) {
      if (item instanceof T.Material) materials.push(item)
      else release.add(item)
      return item
    }
    function capture(layer: T.Scene = world) {
      renderer.setRenderTarget(null)
      renderer.clear()
      renderer.render(layer, camera)
      if (programError || renderer.getContext().isContextLost()) throw Error('合成渲染失败，请检查设备后再试')
      const c = newCanvas(width, height)
      c.getContext('2d')!.drawImage(renderer.domElement, 0, 0)
      return c
    }
    try {
      const surfaces = sceneSurfaces(scene, doc, world, own, options.native)
      const lights = sceneLights(scene)
      const ambient = ambientOf(scene)
      const measure = measureLights(renderer, world, camera, surfaces, lights, doc, ambient, own, !!options.final)
      const layers: LayerFrame[] = []
      const mask = paintProtection(doc.protection, width, height)
      const split = options.split ?? 'combined'
      const shadows: LayerFrame[] = []
      function addShadow(label = '', part?: Part) {
        const { shadow, contact } = measure.readMasks(capture, part)
        for (const [key, name, canvas] of [
          ['cast', '投射影', shadow],
          ['contact', '接触影', contact],
        ] as const) {
          if (mask) {
            const ctx = canvas.getContext('2d')!
            ctx.globalCompositeOperation = 'destination-out'
            ctx.filter = 'blur(' + Math.max(1, width * 0.002) + 'px)'
            ctx.drawImage(mask, 0, 0)
            ctx.filter = 'none'
            ctx.globalCompositeOperation = 'source-over'
          }
          shadows.push({
            ...part,
            key: key + ':' + (part?.lightId ?? part?.objectId ?? 'all'),
            name: label ? label + ' · ' + name : name,
            canvas,
            shadow: true,
          })
        }
      }
      if (!options.onlyLights) {
        if (split === 'light') {
          for (const l of lights) if (l.spec.cast_shadow && l.spec.intensity) addShadow(l.name, { lightId: l.id })
        } else if (split === 'object') {
          const contributors = new Set(
            lights
              .filter((l) => l.spec.cast_shadow && l.spec.intensity > 0)
              .flatMap((l) => [...shadowSet(surfaces, l.id)].map((id) => doc.entries[id]?.proxyFor ?? id)),
          )
          for (const s of surfaces) {
            if (!contributors.delete(s.object.id)) continue
            addShadow(s.object.name, { objectId: s.object.id })
          }
        } else addShadow()
      }
      const lamps = lights.map((l) => ({ id: l.id, lamp: own(attachEmitter(world, l)) }))
      world.add(new T.AmbientLight(ambient, 1))
      const byObject = new Map<string, Surface[]>()
      for (const s of surfaces) {
        const list = byObject.get(s.object.id) ?? []
        list.push(s)
        byObject.set(s.object.id, list)
      }
      const depth = new Map<string, number>()
      for (const [key, items] of byObject) {
        const bounds = new T.Box3()
        for (const { mesh } of items) {
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
          bounds.union(mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld))
        }
        depth.set(key, bounds.getCenter(new T.Vector3()).applyMatrix4(camera.matrixWorldInverse).z)
      }
      const ordered = Array.from(byObject.keys()).sort((a, b) => depth.get(a)! - depth.get(b)!)
      const occluders = new Map<Surface, T.MeshBasicMaterial>()
      const covered = new Set<string>()
      function clip(s: Surface) {
        const mat =
          occluders.get(s) ??
          own(
            new T.MeshBasicMaterial({
              colorWrite: false,
              side: T.DoubleSide,
              map: s.image,
              opacity: s.beauty.opacity,
              alphaTest: 0.45,
            }),
          )
        occluders.set(s, mat)
        s.mesh.visible = true
        s.mesh.renderOrder = -10
        s.mesh.material = mat
      }
      function draw(ids: string[], contribution?: T.Texture) {
        const included = new Set(ids)
        const active = byObject.get(ids[0])![0]
        for (const { lamp, id } of lamps) lamp.visible = isLit(active.entry, id)
        for (const s of surfaces) {
          s.mesh.visible = false
          if (included.has(s.object.id)) {
            s.mesh.visible = true
            s.mesh.renderOrder = 0
            s.mesh.material = s.beauty
            if (s.image && (contribution || (!options.layeredLight && lights.some((l) => isLit(s.entry, l.id))))) {
              const subject = s.entry.subject
              const exclusion = lightExclusion(s.entry.image!, subject?.exclude)
              const values = {
                ...surfaceInputs(s),
                contribution: !!contribution,
                excluded: exclusion ? own(new T.CanvasTexture(exclusion)) : null,
                hasExclusion: !!exclusion,
                amount: subject?.muted ? 0 : (subject?.gain ?? 1),
                totalLight: contribution ?? measure.illumination(),
              }
              s.mesh.material = own(
                new T.ShaderMaterial({
                  glslVersion: T.GLSL3,
                  vertexShader: vertex,
                  fragmentShader: imageFragment,
                  side: T.DoubleSide,
                  uniforms: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])),
                }),
              )
            }
          } else if (s.entry.flags.block && (!s.entry.flags.visible || covered.has(s.object.id))) clip(s)
        }
        if (!contribution) ids.forEach((id) => covered.add(id))
        return capture()
      }
      if (!options.onlyShadows) {
        if (!options.onlyLights && doc.background === 'sky') {
          const canvas = newCanvas(width, height),
            ctx = canvas.getContext('2d')!
          const sky = scene.environment.sky
          ctx.fillStyle = sky.background_color ?? sky.color ?? '#45536b'
          ctx.fillRect(0, 0, width, height)
          layers.push({ name: '场景背景', key: 'backdrop', canvas, shadow: false })
        }
        // Draw back-to-front, retaining a true depth test against previously
        // drawn surfaces when two objects intersect within a single frame.
        for (const key of ordered) {
          const s = byObject.get(key)![0]
          if (!s.entry.flags.visible) continue
          if (options.onlyLights) {
            covered.add(key)
            continue
          }
          const canvas = draw([key])
          layers.push({
            objectId: key,
            key: 'object:' + key,
            name: s.object.name || '未命名物件',
            canvas,
            shadow: false,
          })
        }
        // An aligned element can illuminate the photograph in place, even
        // with its own camera pixels hidden. In particular no old shadow or
        // unlit source crop needs to be stamped on the plate a second time.
        const targets = ordered
          .map((key) => byObject.get(key)![0])
          .filter(
            (s) =>
              s.image &&
              (s.entry.flags.visible
                ? options.layeredLight || options.onlyLights
                : s.entry.image?.aligned && s.entry.flags.block),
          )
        const groups = split === 'light' ? lights : [undefined]
        for (const group of groups) {
          const linked = targets.filter((s) => (group ? [group] : lights).some((l) => isLit(s.entry, l.id)))
          if (!linked.length) continue
          const texture = measure.illumination(group?.id)
          for (const s of linked) {
            const key = s.object.id
            layers.push({
              objectId: key,
              lightId: group?.id,
              key: 'illumination:' + key + ':' + (group?.id ?? 'all'),
              name: [s.object.name, group?.name, '补光'].filter(Boolean).join(' · '),
              canvas: draw([key], texture),
              shadow: false,
              illumination: true,
            })
          }
        }
      }
      layers.push(...shadows)
      let lines: HTMLCanvasElement | undefined
      if (options.guides || options.selected?.length) {
        const chosen = new Set(options.selected)
        const overlay = new T.Scene()
        const contours = new Set<string>()
        const independent = new Set(surfaces.filter((s) => s.entry.fittedProxy).map((s) => s.entry.proxyFor))
        const invisible = new T.Scene()
        for (const s of surfaces) {
          const selected = chosen.has(s.object.id)
          if (s.entry.fittedProxy && !options.guides) continue
          if (!selected && (!options.guides || s.entry.role === 'geometry')) continue
          const volume = s.entry.fittedProxy
            ? s.mesh.geometry
            : independent.has(s.object.id)
              ? undefined
              : s.volume
          if (options.guides && volume) {
            const preview = new T.Mesh(
              volume,
              own(new T.MeshNormalMaterial({ transparent: true, opacity: 0.72, side: T.FrontSide })),
            )
            preview.matrixAutoUpdate = false
            preview.matrix.copy(s.mesh.matrix)
            overlay.add(preview)
            if (s.entry.fittedProxy) continue
          }
          if (s.image) {
            if (s.entry.flags.visible) contours.add(s.object.id)
            else {
              const ghost = new T.Mesh(s.mesh.geometry, s.beauty)
              ghost.matrixAutoUpdate = false
              ghost.matrix.copy(s.mesh.matrix)
              invisible.add(ghost)
            }
            continue
          }
          const line = own(
            new T.LineBasicMaterial({
              color: selected ? 0xffc47b : 0x73e6d5,
              depthTest: false,
              transparent: true,
              opacity: selected ? 0.95 : 0.65,
            }),
          )
          const outline = new T.LineSegments(own(new T.EdgesGeometry(s.mesh.geometry, 20)), line)
          outline.matrixAutoUpdate = false
          outline.matrix.copy(s.mesh.matrix)
          overlay.add(outline)
          if (options.guides && s.object.primitive?.builtin === 'ground@1') {
            const size = Number(s.object.primitive.params?.size ?? 40)
            const grid = new T.GridHelper(size, Math.min(120, Math.round(size * 2)), 0xffc47b, 0x7be1d3)
            grid.material.transparent = true
            grid.material.opacity = 0.38
            own(grid.material)
            own(grid.geometry)
            outline.add(grid)
          }
        }
        lines = capture(overlay)
        const ctx = lines.getContext('2d')!
        if (invisible.children.length) {
          const alpha = capture(invisible).getContext('2d')!.getImageData(0, 0, width, height)
          ctx.drawImage(outline(alpha, [124, 244, 216, 235], 2), 0, 0)
        }
        for (const layer of layers) {
          if (!layer.shadow && !layer.illumination && layer.objectId && contours.has(layer.objectId)) {
            const alpha = layer.canvas.getContext('2d')!.getImageData(0, 0, width, height)
            ctx.drawImage(outline(alpha, [255, 196, 123, 215], 1), 0, 0)
          }
        }
      }
      return { layers, width, height, lines }
    } finally {
      renderer.setRenderTarget(null)
      release.forEach((o) => o.dispose())
      previous.forEach((o) => o.dispose())
      previous = materials
      renderer.renderLists.dispose()
    }
  }
  return {
    render,
    dispose() {
      previous.forEach((o) => o.dispose())
      previous = []
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
