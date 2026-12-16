import * as THREE from 'three'
import { FloatType, HalfFloatType, Layers, Matrix4, NoBlending, UnsignedByteType } from 'three'
import * as tsl from 'three/tsl'
import { NodeMaterial, QuadMesh, RenderPipeline, RenderTarget, RendererUtils, type WebGPURenderer } from 'three/webgpu'
import { LineRenderer } from '../../../src/creative-scene/render/lineArt.ts'
import { SceneRenderer } from '../../../src/creative-scene/render/sceneRenderer.ts'
import { isNearerOrEqual, isSurfaceDepth, rawDepthToViewZ } from '../../../src/creative-scene/render/depth.ts'
import {
  canvasToDataUrl,
  loadReferenceScene,
  lumaOf,
  mountScene,
  readTargetFloat,
  setStatus,
} from '../common.ts'

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any
const T = tsl as unknown as Record<string, (...a: N[]) => N>
const { Fn, clamp, floor, getViewPosition, ivec2, pass, screenCoordinate, uniform, vec2, vec4 } = T

const layersOf = (...ids: number[]) => {
  const l = new Layers()
  l.disableAll()
  for (const id of ids) l.enable(id)
  return l
}

/** Measures mean RGB & NaN/black/diff stats between two HTMLCanvasElement renders. */
function compareCanvases(a: HTMLCanvasElement, b: HTMLCanvasElement): {
  meanA: number
  meanB: number
  maeRgb255: number
  maxDiff255: number
  over5Pct: number
  over20Pct: number
  blackRatioB: number
} {
  const w = Math.min(a.width, b.width)
  const h = Math.min(a.height, b.height)
  const read = (c: HTMLCanvasElement) => {
    const tmp = document.createElement('canvas')
    tmp.width = w
    tmp.height = h
    const ctx = tmp.getContext('2d')!
    ctx.drawImage(c, 0, 0, w, h)
    return ctx.getImageData(0, 0, w, h).data
  }
  const da = read(a)
  const db = read(b)
  let sumA = 0, sumB = 0, absSum = 0, maxD = 0, over5 = 0, over20 = 0, blackB = 0
  const n = w * h
  for (let i = 0; i < n; i++) {
    const k = i * 4
    const la = lumaOf(da[k], da[k + 1], da[k + 2])
    const lb = lumaOf(db[k], db[k + 1], db[k + 2])
    sumA += la
    sumB += lb
    if (lb < 1) blackB++
    const d = (Math.abs(da[k] - db[k]) + Math.abs(da[k + 1] - db[k + 1]) + Math.abs(da[k + 2] - db[k + 2])) / 3
    absSum += d
    if (d > maxD) maxD = d
    if (d > 5) over5++
    if (d > 20) over20++
  }
  return {
    meanA: Number((sumA / n).toFixed(2)),
    meanB: Number((sumB / n).toFixed(2)),
    maeRgb255: Number((absSum / n).toFixed(2)),
    maxDiff255: Number(maxD.toFixed(1)),
    over5Pct: Number(((over5 / n) * 100).toFixed(2)),
    over20Pct: Number(((over20 / n) * 100).toFixed(2)),
    blackRatioB: Number(((blackB / n) * 100).toFixed(2)),
  }
}

export async function runTrack3() {
  setStatus('Track 3: Starting Reversed-Z full-mode compatibility & precision audit...')
  const results: Record<string, unknown> = {}
  const images: Record<string, string> = {}

  const w = 512
  const h = 341

  // =========================================================================
  // 3A. Compare Forward-Z vs Reversed-Z across ALL product modes on WebGPU:
  //     workbench (lit, clay, wireframe, line, ortho) + realtime_gi (cornell, hard-surface-closeup, physical-noon)
  // =========================================================================
  const modeMatrix: Record<string, unknown> = {}

  const renderMode = async (
    sceneName: string,
    mode: 'wb_lit' | 'wb_clay' | 'wb_wire' | 'wb_line' | 'wb_ortho' | 'gi_lit',
    reversedZ: boolean,
  ): Promise<{ canvas: HTMLCanvasElement; actualReversedZ: boolean; backend: string; errors: string[]; dispose(): void }> => {
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = mode === 'gi_lit' ? 'realtime_gi' : 'workbench'
    const mounted = await mountScene(raw, {
      width: w,
      height: h,
      engine: mode === 'gi_lit' ? 'realtime_gi' : 'workbench',
      look: mode === 'wb_clay' || mode === 'wb_ortho' ? 'clay' : 'lit',
      initTrace: false, // test core raster/post/GI passes cleanly without TraceBase dependency in custom revZ wrapper
      warmProbes: false,
      reversedDepthBuffer: reversedZ,
    })
    const errors: string[] = []
    const unsub = mounted.gpu.onError((m) => errors.push(m))
    try {
      const renderer = mounted.gpu.renderer
      const actualReversedZ = (renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer === true
      let cam: THREE.Camera = mounted.camera
      if (mode === 'wb_ortho') {
        const aspect = w / h
        const halfH = 2.6
        const ortho = new THREE.OrthographicCamera(-halfH * aspect, halfH * aspect, halfH, -halfH, 0.05, 500)
        ortho.up.set(0, 0, 1)
        ortho.position.copy(mounted.camera.position)
        ortho.quaternion.copy(mounted.camera.quaternion)
        ortho.updateProjectionMatrix()
        ortho.updateMatrixWorld()
        cam = ortho
      }

      if (mode === 'wb_line') {
        const line = new LineRenderer()
        renderer.setPixelRatio(1)
        renderer.setSize(w, h, false)
        mounted.gpu.advanceFrame()
        line.render(mounted.gpu, mounted.scene, mounted.camera, w, h)
        await mounted.gpu.settle()
        line.dispose()
      } else {
        const sr = new SceneRenderer(mounted.gpu, mounted.scene, cam)
        const frame = {
          width: w,
          height: h,
          dof: null,
          ...mounted.exposure,
          engine: mode === 'gi_lit' ? ('realtime_gi' as const) : ('workbench' as const),
          quality: 'interactive' as const,
          wireframe: mode === 'wb_wire',
          accumulate: false,
        }
        const nFrames = mode === 'gi_lit' ? 4 : 2
        for (let f = 0; f < nFrames; f++) {
          mounted.gpu.advanceFrame()
          sr.render(cam, frame)
          await mounted.gpu.settle()
        }
        sr.dispose()
      }

      unsub()
      return {
        canvas: mounted.canvas,
        actualReversedZ,
        backend: mounted.gpu.backend,
        errors,
        dispose: () => mounted.dispose(),
      }
    } catch (err) {
      unsub()
      mounted.dispose()
      throw err
    }
  }

  const cases: { key: string; scene: string; mode: 'wb_lit' | 'wb_clay' | 'wb_wire' | 'wb_line' | 'wb_ortho' | 'gi_lit'; saveImg?: boolean }[] = [
    { key: 'wb_lit_hard_surface_cubePCSS', scene: 'hard-surface-closeup', mode: 'wb_lit', saveImg: true },
    { key: 'wb_lit_physical_noon_CSM_aerial', scene: 'physical-noon', mode: 'wb_lit', saveImg: true },
    { key: 'wb_clay_cornell_GTAO', scene: 'cornell', mode: 'wb_clay', saveImg: true },
    { key: 'wb_wire_cornell', scene: 'cornell', mode: 'wb_wire' },
    { key: 'wb_line_cornell', scene: 'cornell', mode: 'wb_line', saveImg: true },
    { key: 'wb_ortho_clay_cornell', scene: 'cornell', mode: 'wb_ortho' },
    { key: 'gi_lit_cornell_SSGI_SSR_TRAA', scene: 'cornell', mode: 'gi_lit', saveImg: true },
    { key: 'gi_lit_physical_noon_CSM_aerial', scene: 'physical-noon', mode: 'gi_lit', saveImg: true },
  ]

  for (const c of cases) {
    setStatus(`Track 3A: Comparing Forward-Z vs Reversed-Z for ${c.key}...`)
    try {
      const fwd = await renderMode(c.scene, c.mode, false)
      const rev = await renderMode(c.scene, c.mode, true)
      const diff = compareCanvases(fwd.canvas, rev.canvas)
      modeMatrix[c.key] = {
        backend: rev.backend,
        actualReversedZ: rev.actualReversedZ,
        fwdErrors: fwd.errors,
        revErrors: rev.errors,
        ...diff,
        broken: diff.maeRgb255 > 12 || diff.over20Pct > 10 || rev.errors.length > 0,
      }
      if (c.saveImg) {
        images[`t3_${c.key}_fwd`] = canvasToDataUrl(fwd.canvas)
        images[`t3_${c.key}_rev`] = canvasToDataUrl(rev.canvas)
      }
      fwd.dispose()
      rev.dispose()
    } catch (err) {
      modeMatrix[c.key] = { crashed: true, error: String(err) }
    }
  }
  results.modeMatrix = modeMatrix

  // =========================================================================
  // 3B. Prepass world-position reconstruction & depth.ts helper accuracy under Reversed-Z vs Forward-Z
  //     at distances 2 m, 25 m, 80 m, 250 m (near=0.05, far=5000)!
  // =========================================================================
  setStatus('Track 3B: Measuring world-position reconstruction & depth.ts semantics under Forward-Z vs Reversed-Z...')
  const precisionReport: Record<string, unknown> = {}
  for (const revZ of [false, true]) {
    const label = revZ ? 'reversedZ' : 'forwardZ'
    const raw = await loadReferenceScene('cornell')
    raw.objects = raw.objects.filter((o) => o.kind === 'camera')
    const mounted = await mountScene(raw, { width: 256, height: 128, engine: 'workbench', look: 'clay', initTrace: false, warmProbes: false, reversedDepthBuffer: revZ })
    try {
      const renderer = mounted.gpu.renderer
      const cam = mounted.camera
      cam.near = 0.05
      cam.far = 5000
      cam.fov = 40
      cam.position.set(0, 0, 1.5)
      cam.lookAt(0, 100, 1.5)
      cam.updateProjectionMatrix()
      cam.updateMatrixWorld()

      // Place 4 vertical test planes at exact distances y = 2, 25, 80, 250 m along +Y (camera forward)
      // spread left-to-right across X so each sits at a known screen X fraction!
      const testDists = [2, 25, 80, 250]
      const planes: THREE.Mesh[] = []
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide })
      for (let i = 0; i < testDists.length; i++) {
        const dist = testDists[i]
        const span = dist * Math.tan((20 * Math.PI) / 180) * 1.4
        const xOff = (-0.6 + i * 0.4) * span
        const geom = new THREE.PlaneGeometry(span * 0.3, span * 0.6)
        const m = new THREE.Mesh(geom, mat)
        // Plane normal facing -Y (toward camera at y=0)
        m.rotation.x = Math.PI / 2
        m.position.set(xOff, dist, 1.5)
        mounted.scene.add(m)
        planes.push(m)
      }
      mounted.scene.updateMatrixWorld(true)

      const pre = pass(mounted.scene, cam, { samples: 0 })
      pre.setLayers(layersOf(0))
      const projInv = uniform(new Matrix4()).onRenderUpdate(() => cam.projectionMatrixInverse)
      const camWorld = uniform(new Matrix4()).onRenderUpdate(() => cam.matrixWorld)
      const camNear = uniform(cam.near)
      const camFar = uniform(cam.far)
      const depthNode = pre.getTextureNode('depth')

      // Readback shader outputting (rawDepth, viewZ, worldY_reconstructed, isSurfaceDepth ? 1 : 0)
      const outRT = new RenderTarget(256, 128, { type: FloatType, depthBuffer: false })
      const evalMat = new NodeMaterial()
      evalMat.blending = NoBlending
      evalMat.fragmentNode = Fn(() => {
        const coord = clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), ivec2(255, 127)).toConst()
        const uvC = vec2(coord).add(0.5).div(vec2(256, 128)).toConst()
        const d = depthNode.load(coord).r.toConst()
        const vz = rawDepthToViewZ(d, camNear, camFar)
        const P = camWorld.mul(vec4(getViewPosition(uvC, d, projInv), 1)).xyz
        const surf = isSurfaceDepth(d).select(1, 0)
        return vec4(d, vz, P.y, surf)
      })()
      const quad = new QuadMesh(evalMat)

      mounted.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        pre.updateBefore({ renderer } as never)
        renderer.setMRT(null)
        renderer.setRenderTarget(outRT)
        quad.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await mounted.gpu.settle()
      const buf = await readTargetFloat(renderer, outRT)

      // Check top-left sky pixel (0,0) and each of the 4 test planes at center row y=64
      const skyIdx = 0
      const sky = { rawDepth: buf[skyIdx], isSurface: buf[skyIdx + 3] }
      const distChecks: Record<string, unknown> = {}
      for (let i = 0; i < testDists.length; i++) {
        // Project plane center to pixel x
        const pProj = planes[i].position.clone().project(cam)
        const px = Math.max(0, Math.min(255, Math.round((pProj.x * 0.5 + 0.5) * 255)))
        const py = 64
        const k = (py * 256 + px) * 4
        const rawD = buf[k]
        const viewZ = buf[k + 1]
        const worldY = buf[k + 2]
        const isSurf = buf[k + 3]
        distChecks[`${testDists[i]}m`] = {
          rawDepth: Number(rawD.toFixed(7)),
          viewZ: Number(viewZ.toFixed(4)),
          reconstructedY: Number(worldY.toFixed(4)),
          absErrMm: Number((Math.abs(worldY - testDists[i]) * 1000).toFixed(3)),
          isSurface: isSurf,
        }
      }
      // Also check isNearerOrEqual(nearDepth, farDepth)
      const nearCheckRT = new RenderTarget(2, 1, { type: FloatType, depthBuffer: false })
      const nearMat = new NodeMaterial()
      nearMat.blending = NoBlending
      const dNear = revZ ? 0.9 : 0.1
      const dFar = revZ ? 0.1 : 0.9
      nearMat.fragmentNode = vec4(isNearerOrEqual(dNear, dFar).select(1, 0), isNearerOrEqual(dFar, dNear).select(1, 0), 0, 1)
      const nearQuad = new QuadMesh(nearMat)
      const st2 = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        renderer.setMRT(null)
        renderer.setRenderTarget(nearCheckRT)
        nearQuad.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, st2)
      }
      const nearBuf = await readTargetFloat(renderer, nearCheckRT)

      precisionReport[label] = {
        actualReversedZ: (renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer === true,
        skyPixel: sky,
        isNearerOrEqualPass: nearBuf[0] === 1 && nearBuf[1] === 0,
        distances: distChecks,
      }

      nearCheckRT.dispose()
      nearMat.dispose()
      outRT.dispose()
      evalMat.dispose()
      pre.dispose()
      for (const m of planes) {
        mounted.scene.remove(m)
        m.geometry.dispose()
      }
      mat.dispose()
    } finally {
      mounted.dispose()
    }
  }
  results.depthPrecisionAndHelpers = precisionReport

  // =========================================================================
  // 3C. WebGL2 backend EXT_clip_control check
  // =========================================================================
  setStatus('Track 3C: Checking WebGL2 EXT_clip_control & fallback behavior...')
  {
    const c = document.createElement('canvas')
    const gl = c.getContext('webgl2')
    const ext = gl?.getExtension('EXT_clip_control') ?? null
    const { WebGPURenderer } = await import('three/webgpu')
    const r = new WebGPURenderer({ canvas: document.createElement('canvas'), reversedDepthBuffer: true, forceWebGL: true })
    await r.init()
    const webglReversedActive = (r as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer === true
    await r.dispose()
    results.webgl2Support = {
      hasExtClipControlOnThisBrowser: ext !== null,
      threeWebGLReversedDepthActive: webglReversedActive,
      note: 'Three r186 WebGLBackend silently falls back to reversedDepthBuffer=false if EXT_clip_control is unavailable.',
    }
  }

  // Static audit inventory of hardcoded forward-depth sites found in codebase + three@0.186.1
  results.codebaseForwardDepthInventory = {
    localNodesToModify: [
      'render/nodes/SSRTraceNode.js:972 (depth >= 1.0 discard)',
      'render/nodes/SSGINode.js:636 (depth >= 1.0 discard)',
      'render/nodes/GTAONode.js:454 (depth >= 1.0 discard)',
      'render/nodes/TemporalReprojectNode.js:930 (depth >= 1.0 discard)',
      'render/nodes/RecurrentDenoiseNode.js:907 (depth >= 1.0 branch)',
      'render/realtimeGI.ts:225 (upsampleLowResBilateral 1 - centerDepth span)',
      'world/atmosphere/aerial.ts:117 (d < 1 sky test)',
      'render/volumes/lights.ts:43-50 (shadow2D s.z <= 1 & step(z, stored))',
      'render/lightModel/shadowFilter.ts:202,229,241 (sunGeometry.linear & mapPCSS blocker comparison)',
    ],
    upstreamThreeNodesRequiringNewForks: [
      'three/addons/tsl/display/DenoiseNode.js:200 (hardcoded depth.greaterThanEqual(1.0) — breaks workbench GTAO & GI AO denoise!)',
      'three/addons/tsl/display/SSSNode.js:379 (hardcoded depth.greaterThanEqual(1.0) — breaks contact shadows!)',
      'three/addons/tsl/display/SSRNode.js (untraced SSR fallback — hardcoded depth.greaterThanEqual(1.0)!)',
    ],
  }

  setStatus('Track 3 DONE.')
  return { track: 3, results, images }
}
