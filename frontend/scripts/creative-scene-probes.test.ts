import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BoxGeometry, FloatType, HalfFloatType, LinearFilter, Matrix3, Mesh, NearestFilter, PerspectiveCamera, Scene, Vector3, Vector4 } from 'three'
import * as tsl from 'three/tsl'
import { NodeMaterial, StorageTexture, WebGPURenderer } from 'three/webgpu'
import {
  activeLevels,
  alphaOf,
  cellOf,
  coveredOf,
  DEPTH_TEXELS,
  emod,
  fadeSpans,
  GRID,
  IRRADIANCE_TEXELS,
  isDue,
  LEVELS_MAX,
  levelsFor,
  maturityOf,
  offsetsFor,
  originCell,
  periodsFor,
  PICTURE,
  PROBE_MAX_DISTANCE_FACTOR,
  PROBES,
  RAYS,
  reachOf,
  RELOCATION_UPDATES,
  slotOf,
  spacingOf,
  viewportSettleFrames,
  VIEWPORT,
} from '../src/creative-scene/render/probes/cascade.ts'
import {
  chebyshevJS,
  classifyEnclosedJS,
  clearanceAlongJS,
  decodeLevelIrradianceJS,
  decodeSampleIrradianceJS,
  depthMomentsJS,
  encodeIrradianceJS,
  evaluateCascadeLighting,
  evaluateProbeWeightJS,
  normalizeDepthWrite,
  PROBE_BACK_FLOOR,
  PROBE_BIAS_NORMAL_WEIGHT,
  PROBE_BIAS_SCALE,
  PROBE_ENCODING,
  PROBE_GAMMA,
  PROBE_WEIGHT_FLOOR,
  relocateStepJS,
  safePow3,
  toHalfFloat,
  toHalfFloatVec3,
  uniformScaleIntoBoxJS,
  type ProbeEncodingMode,
  type ProbeRaySample,
  type RelocationState,
  type Vec3,
} from '../src/creative-scene/render/probes/encoding.ts'
import { rescaleKernel, updateKernel, type ProbeData } from '../src/creative-scene/render/probes/kernels.ts'
import { DEPTH_TILE, IRRADIANCE_TILE, probeIrradiance, TILES, type ProbeNodes } from '../src/creative-scene/render/probes/lookup.ts'
import { bordersOf, decodeOct, encodeOct, texelCentre } from '../src/creative-scene/render/probes/octahedral.ts'
import { DFG_LUT_DATA, hitShading } from '../src/creative-scene/render/trace/hit.ts'
import { TraceLayer } from '../src/creative-scene/render/trace/layer.ts'
import { TraceTables } from '../src/creative-scene/render/trace/tables.ts'

// scene-probe-gi (S2): the probe cascade's pure parts (design「级联的放置与轮转」「更新」) and the octahedral maps.

test('levels are 0.25 m apart at the finest and double each level; a box reaches 3/4 of its width ahead', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(spacingOf), [0.25, 0.5, 1, 2, 4])
  assert.deepEqual([0, 1, 2, 3, 4].map(reachOf), [3, 6, 12, 24, 48], 'the design’s coverage table, ahead')
  assert.deepEqual([2, 3, 4].map(coveredOf), [10.5, 21, 42], 'covered whole: the cell and a half the edge fades over kept')
})

test('a distance takes three levels within 10.5 m, a fourth to 21 m and a fifth beyond (owner 2026-10-26)', () => {
  assert.equal(levelsFor(0), 3)
  assert.equal(levelsFor(8), 3, 'the reference scenes, within 10 m')
  assert.equal(levelsFor(10.5), 3)
  assert.equal(levelsFor(10.51), 4)
  assert.equal(levelsFor(21), 4)
  assert.equal(levelsFor(21.01), 5)
  assert.equal(levelsFor(36), 5, 'the 30 × 20 m hall')
  assert.equal(levelsFor(500), 5, 'never more than five')
  assert.equal(levelsFor(Number.NaN), 3)
})

test('a level once on stays down to 3/4 of where it came on, and never past what is allocated', () => {
  assert.equal(activeLevels(5, 11, 3), 4, 'on past 10.5 m')
  assert.equal(activeLevels(5, 8, 4), 4, 'kept at 8 m: above 7.875 m')
  assert.equal(activeLevels(5, 7.8, 4), 3, 'off below it')
  assert.equal(activeLevels(5, 16, 5), 5, 'the fifth, on past 21 m, kept down to 15.75 m')
  assert.equal(activeLevels(5, 15.7, 5), 4, 'and below that down to the fourth')
  assert.equal(activeLevels(3, 30, 3), 3, 'no more than allocated: a camera pulled back past them makes a volume with more (volume.ts outgrown)')
})

test('the coarsest level fades over the room its box has past the scene, the camera’s surroundings kept', () => {
  // Level 2 (1 m cells), its box [0, 16) on each axis; the camera at 4 cells along x, 8 along y and z.
  const eye = [4, 8, 8] as const
  const scene = { min: [2, 3, 6], max: [10, 13, 9.2] } as const
  const { lo, hi } = fadeSpans(2, [0, 0, 0], scene, eye, false)
  assert.deepEqual(lo, [1.3333333333333333, 2.5, 2.6666666666666665], 'behind the camera a third of its 4 cells; below, the room before the scene less half a cell')
  assert.deepEqual(hi, [4, 2.5, 2.6666666666666665], 'ahead the most; up to the scene 3 cells, less half; or a third of the camera’s 8')
  assert.deepEqual(fadeSpans(2, [0, 0, 0], { min: [-3, 0, 0], max: [17, 16, 16] }, eye, false), { lo: [1, 1, 1], hi: [1, 1, 1] }, 'a scene out of every face: the one cell, coarser levels taking over')
  assert.deepEqual(fadeSpans(4, [0, 0, 0], { min: [-3, 0, 0], max: [17, 16, 16] }, [1, 2, 2].map((c) => c * 16) as unknown as readonly [number, number, number], true).hi, [4, 2.6666666666666665, 2.6666666666666665], 'five levels on, no coarser to come: a third of the camera’s distance (4 m cells)')
  assert.deepEqual(fadeSpans(2, [0, 0, 0], null, eye, false).hi, [4, 2.6666666666666665, 2.6666666666666665], 'no scene: the camera’s distance alone')
})

test('a box sits 3/4 ahead of the camera, 1/4 behind, centred up and down, on its own grid', () => {
  // The view's world is Z up (space.ts): the camera 1.4 m high.
  const eye = [0.1, 2.1, 1.4] as const
  // Looking along −Y (the editor's front): level 0 is 4 m wide, its centre 1 m ahead.
  assert.deepEqual(originCell(0, eye, [0, -1, 0]), [-8, -4, -3])
  // Cells are spacing-sized: the box's lowest corner, in metres, a multiple of 0.25.
  const [x, y, z] = originCell(0, eye, [0, -1, 0]).map((c) => c * spacingOf(0))
  assert.ok(x <= 0.1 - 2 && x > 0.1 - 2 - 0.25 && y <= 2.1 - 1 - 2 && y > 2.1 - 1 - 2 - 0.25 && z <= 1.4 - 2, `${x}, ${y}, ${z}`)
  // Looking straight down, the horizontal part is zero: centred on the camera.
  assert.deepEqual(originCell(2, eye, [0, 0, -1]), [-8, -6, -7])
  // Level 2, 16 m wide, looking along +X tilted down: the horizontal part, not normalised, sets how far ahead; the
  // box stays centred on the camera's height.
  assert.deepEqual(originCell(2, [0, 0, 0], [0.5, 0, -0.866]), [-6, -8, -8])
  assert.deepEqual(originCell(2, [0, 0, 0], [0, 0.5, -0.866]), [-8, -6, -8])
})

test('slots wrap each axis modulo 16, negative cells included (Euclidean, not WGSL’s %)', () => {
  assert.equal(emod(-1, 16), 15)
  assert.equal(emod(-16, 16), 0)
  assert.equal(emod(-17, 16), 15)
  assert.equal(emod(17, 16), 1)
  assert.equal(slotOf([0, 0, 0]), 0)
  assert.equal(slotOf([-1, 0, 0]), 15)
  assert.equal(slotOf([0, -1, 0]), 15 * 16)
  assert.equal(slotOf([0, 0, -1]), 15 * 256)
  assert.equal(slotOf([16, 32, -48]), 0, 'a whole box over is the same slot')
  // Every slot of a box stands for a cell inside it, each once, wherever the box is.
  for (const origin of [[0, 0, 0], [-8, -3, -4], [-23, 5, -17]] as const) {
    const seen = new Set<string>()
    for (let s = 0; s < GRID ** 3; s++) {
      const cell = cellOf(s, origin)
      assert.equal(slotOf(cell), s)
      cell.forEach((c, i) => assert.ok(c >= origin[i] && c < origin[i] + GRID, `slot ${s} in the box at ${origin}: ${cell}`))
      seen.add(cell.join())
    }
    assert.equal(seen.size, GRID ** 3)
  }
})

test('a box moved by one cell keeps the slots of the cells it still covers and resets one face of them', () => {
  const before = [-8, -3, -4] as const
  const after = [-7, -3, -4] as const
  let kept = 0
  for (let s = 0; s < GRID ** 3; s++) if (cellOf(s, before).join() === cellOf(s, after).join()) kept++
  assert.equal(kept, GRID ** 3 - GRID ** 2, 'all but the face it left behind')
})

test('the viewport updates levels at a period set by the top level’s roots, staggered so each frame carries about the same', () => {
  assert.deepEqual(periodsFor(1), [1, 1, 2, 2, 4], 'the reference scenes')
  assert.deepEqual(periodsFor(256), [1, 1, 2, 2, 4])
  assert.deepEqual(periodsFor(257), [2, 2, 4, 4, 8])
  assert.deepEqual(periodsFor(1024), [2, 2, 4, 4, 8])
  assert.deepEqual(periodsFor(2000), [4, 4, 8, 8, 16], 'the hall')
  for (const periods of [periodsFor(1), periodsFor(2000)]) {
    const per = periods.map((p, k) => Array.from({ length: 64 }, (_, f) => f).filter((f) => isDue(k, f, periods)).length)
    assert.deepEqual(per, periods.map((p) => 64 / p), 'each level every P frames')
    const loads = Array.from({ length: 16 }, (_, f) => periods.filter((_, k) => isDue(k, f, periods)).length)
    assert.ok(Math.max(...loads) - Math.min(...loads) <= 1, `levels a frame: ${loads}`)
  }
  assert.deepEqual(offsetsFor(periodsFor(2000)), [0, 1, 2, 3, 6])
  assert.equal(isDue(0, -3, [2, 2, 4, 4, 8]), isDue(0, 1, [2, 2, 4, 4, 8]), 'negative frames wrap too')
})

test('the history weighs nothing for A0 updates after an edit, then rises from a half to alpha max', () => {
  assert.equal(alphaOf(0, VIEWPORT), 0)
  assert.equal(alphaOf(11, VIEWPORT), 0)
  assert.equal(alphaOf(12, VIEWPORT), 0.5)
  assert.equal(alphaOf(13, VIEWPORT), 1 - 1 / 3)
  assert.ok(alphaOf(24, VIEWPORT) < 0.93 && alphaOf(25, VIEWPORT) === 0.93, 'at 0.93 from A0 + 13 on')
  assert.equal(alphaOf(10_000, VIEWPORT), 0.93)
  // A picture: two runs of 32, the second a plain mean of its own.
  assert.equal(alphaOf(31, PICTURE), 0)
  assert.equal(alphaOf(32, PICTURE), 0.5)
  assert.equal(alphaOf(63, PICTURE), 1 - 1 / 33, 'the 32nd of the second run weighs this frame 1/33')
})

test('the viewport settles once the slowest level drawn has caught up and settled; without the layer, as before (design「收敛与重绘」)', () => {
  assert.equal(viewportSettleFrames('realtime_gi', true, 3, periodsFor(40)), 52, 'the reference scenes: three levels, every other frame at the slowest')
  assert.equal(viewportSettleFrames('realtime_gi', true, 4, periodsFor(40)), 52)
  assert.equal(viewportSettleFrames('realtime_gi', true, 5, periodsFor(2000)), 416, 'the hall, recorded only (owner 2026-10-26)')
  assert.equal(viewportSettleFrames('realtime_gi', false, 3, periodsFor(40)), 12, 'the layer not built: convergeFrames')
  assert.equal(viewportSettleFrames('workbench', false, 3, periodsFor(40)), 1)
})

test('a probe’s data fades in over its first A0 updates, whatever its edit age', () => {
  assert.equal(maturityOf(0, VIEWPORT), 0)
  assert.equal(maturityOf(6, VIEWPORT), 0.5)
  assert.equal(maturityOf(12, VIEWPORT), 1)
  assert.equal(maturityOf(400, VIEWPORT), 1)
  assert.equal(maturityOf(16, PICTURE), 0.5)
})

// --- octahedral maps ------------------------------------------------------------

const unit = (v: number[]) => {
  const l = Math.hypot(...v)
  return v.map((x) => x / l) as [number, number, number]
}
const close = (a: readonly number[], b: readonly number[], eps = 1e-12) => a.every((x, i) => Math.abs(x - b[i]) <= eps) || assert.fail(`${a} ≠ ${b}`)

test('a direction encodes to a point in [-1, 1]² and decodes back, the lower hemisphere folded to the corners', () => {
  for (let k = 0; k < 2000; k++) {
    // Fibonacci points on the sphere, and the axes and the folds themselves.
    const y = 1 - (2 * (k + 0.5)) / 2000
    const r = Math.sqrt(1 - y * y)
    const a = k * Math.PI * (3 - Math.sqrt(5))
    const dir = unit([r * Math.cos(a), r * Math.sin(a), y])
    const e = encodeOct(dir)
    assert.ok(Math.abs(e[0]) <= 1 && Math.abs(e[1]) <= 1, `${e}`)
    close(decodeOct(e), dir, 1e-12)
  }
  for (const dir of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [1, 1, 0], [-1, 0, -1]]) close(decodeOct(encodeOct(unit(dir))), unit(dir))
  close(encodeOct([0, 0, 1]), [0, 0])
  close(encodeOct([0, 0, -1]), [1, 1], 0)
  assert.ok(Math.abs(encodeOct(unit([0.3, -0.2, -0.9]))[0]) + Math.abs(encodeOct(unit([0.3, -0.2, -0.9]))[1]) > 1, 'below the equator: outside the inner diamond')
})

/** A point beyond a tile's edge, folded back in as the octahedral map continues across it. */
function fold([u, v]: [number, number]): [number, number] {
  if (v < -1) [u, v] = [-u, -2 - v]
  if (v > 1) [u, v] = [-u, 2 - v]
  if (u < -1) [u, v] = [-2 - u, -v]
  if (u > 1) [u, v] = [2 - u, -v]
  return [u, v]
}

test('a tile’s border copies the interior texel across the fold, each border texel from one source', () => {
  for (const n of [8, 16]) {
    const sources = new Map<string, string>()
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        for (const [bi, bj] of bordersOf(i, j, n)) {
          assert.ok(bi === -1 || bi === n || bj === -1 || bj === n, `${bi}, ${bj} on the border`)
          assert.ok(!sources.has(`${bi},${bj}`), `${bi}, ${bj} written twice`)
          sources.set(`${bi},${bj}`, `${i},${j}`)
          // The border texel's centre, folded back, is the source's: the same direction.
          close(fold(texelCentre(bi, bj, n)), texelCentre(i, j, n), 1e-12)
          close(decodeOct(fold(texelCentre(bi, bj, n))), decodeOct(texelCentre(i, j, n)), 1e-12)
        }
      }
    }
    assert.equal(sources.size, 4 * n + 4, 'every border texel, corners included')
  }
  assert.deepEqual(bordersOf(3, 3, 8), [], 'an inner texel writes no border')
})

// --- Q2: encoding, normalized depth moments, zero-vector guards, lighting contract & relocation ---

const ENCODING_CANDIDATES: readonly { mode: ProbeEncodingMode; gamma: number }[] = [
  { mode: 'linear', gamma: 1 },
  { mode: 'rtxgi', gamma: 3 },
  { mode: 'rtxgi', gamma: 5 },
  { mode: 'cross', gamma: 3 },
  { mode: 'cross', gamma: 5 },
]

function fibonacciRays(count: number, distFn: (dir: Vec3) => number): ProbeRaySample[] {
  const out: ProbeRaySample[] = []
  for (let k = 0; k < count; k++) {
    const phi = ((k * 0.6180339887) % 1) * 2 * Math.PI
    const z = 1 - (2 * k + 1) / count
    const r = Math.sqrt(Math.max(1 - z * z, 0))
    const dir: Vec3 = [r * Math.cos(phi), r * Math.sin(phi), z]
    out.push({ dir, dist: distFn(dir) })
  }
  return out
}

test('Q2 locked production constants match Task 3.3 winning configuration', () => {
  assert.equal(PROBE_MAX_DISTANCE_FACTOR, 1.5 * Math.sqrt(3))
  assert.equal(PROBE_ENCODING, 'cross')
  assert.equal(PROBE_GAMMA, 3)
  assert.equal(PROBE_BACK_FLOOR, 0.02)
  assert.equal(PROBE_BIAS_SCALE, 0.5)
  assert.equal(PROBE_BIAS_NORMAL_WEIGHT, 0.2)
  assert.equal(PROBE_WEIGHT_FLOOR, 1e-6)
})

test('Q2 Tier 1 (FP32 algorithm): encoding round-trip < 1e-5, exact 0->0, pure RGB preserved, and zero-variance Chebyshev', () => {
  const samples: readonly Vec3[] = [
    [0, 0, 0],
    [1e-4, 1e-4, 1e-4],
    [0.5, 0.5, 0.5],
    [12.34, 0.78, 3.21],
    [100, 50, 25],
    [1, 0, 0],
    [0, 4.5, 0],
    [0, 0, 0.02],
  ]
  const weights = [0.05, 0.1, 0.15, 0.2, 0.12, 0.08, 0.18, 0.12]
  const totalW = weights.reduce((a, b) => a + b, 0)

  for (const { mode, gamma } of ENCODING_CANDIDATES) {
    for (const E of samples) {
      const enc = encodeIrradianceJS(E, mode, gamma)
      let s0 = 0
      let s1 = 0
      let s2 = 0
      for (const w of weights) {
        const d = decodeSampleIrradianceJS(enc, mode, gamma)
        s0 += d[0] * w
        s1 += d[1] * w
        s2 += d[2] * w
      }
      const out = decodeLevelIrradianceJS([s0 / totalW, s1 / totalW, s2 / totalW], mode, gamma)
      for (let c = 0; c < 3; c++) {
        assert.ok(Number.isFinite(out[c]), `${mode} g=${gamma} E=${E} c=${c} finite`)
        if (E[c] === 0) {
          assert.equal(out[c], 0, `${mode} g=${gamma} exact 0->0 on channel ${c} of ${E}`)
        } else {
          const rel = Math.abs(out[c] - E[c]) / E[c]
          assert.ok(rel < 1e-5, `${mode} g=${gamma} E=${E} rel=${rel}`)
        }
      }
    }
    // Negative inputs clamp cleanly to 0 without NaN.
    const neg = decodeLevelIrradianceJS(decodeSampleIrradianceJS(encodeIrradianceJS([-1, 0, 2], mode, gamma), mode, gamma), mode, gamma)
    assert.equal(neg[0], 0)
    assert.equal(neg[1], 0)
    assert.ok(Math.abs(neg[2] - 2) / 2 < 1e-5)
  }

  // Normalized single-distance depth moments: strict 0 variance and exact 0 out-of-band Chebyshev.
  for (const spacing of [0.25, 0.5, 1, 2, 4]) {
    const farthest = spacing * PROBE_MAX_DISTANCE_FACTOR
    for (const frac of [0.05, 0.25, 0.5, 0.8, 1.0]) {
      const dist = frac * farthest
      const u = normalizeDepthWrite(dist, farthest, false)
      assert.ok(u >= 0 && u <= 1)
      const [m1, m2] = depthMomentsJS(u)
      assert.equal(Math.max(m2 - m1 * m1, 0), 0, 'FP32 single-distance variance is strictly 0')
      assert.equal(chebyshevJS(u, m1, m2, dist), 1, 'at or in front of blocker => cheb = 1')
      assert.equal(chebyshevJS(u * 0.5, m1, m2, dist * 0.5), 1)
      assert.equal(chebyshevJS(u + 0.2, m1, m2, dist + 0.2 * farthest), 0, 'out-of-band => strict 0')
      assert.equal(chebyshevJS(1.35, m1, m2, 1.35 * farthest), 0, 'unclamped dNorm > 1 => finite 0')
      // Tiny diff with 0 variance stays finite via 1e-12 denominator floor.
      const tiny = chebyshevJS(u + 1e-9, m1, m2, dist + 1e-9)
      assert.equal(tiny, 0)
      assert.ok(Number.isFinite(tiny))
    }
  }
})

test('Q2 Tier 2 (IEEE binary16 FP16 round-trip): <= gamma * 2^-10, exact 0->0, rescale x100/x0.01, and single-distance variance [0, 5e-4]', () => {
  // Verify toHalfFloat bit-accuracy against Math.f16round (if available) and key IEEE 754 binary16 values.
  assert.equal(toHalfFloat(0), 0)
  assert.equal(toHalfFloat(1), 1)
  assert.equal(toHalfFloat(65504), 65504)
  assert.equal(toHalfFloat(2 ** -24), 2 ** -24)
  assert.equal(toHalfFloat(2 ** -25), 0, 'halfway tie to even rounds to 0')
  const f16 = (Math as unknown as { f16round?: (x: number) => number }).f16round
  if (typeof f16 === 'function') {
    for (const v of [0, -0, 1e-8, 2 ** -24, 2 ** -14, 0.001, 0.1, 0.3333333, 1.5, 3.14159265, 100.125, 1023.75, 65504, -42.375]) {
      assert.equal(toHalfFloat(v), f16(v), `toHalfFloat(${v}) matches IEEE binary16`)
    }
  }

  // 1) Constant radiance field FP16 round-trip (interior + octahedral border copy stays identical).
  const radiances: readonly Vec3[] = [
    [0, 0, 0],
    [0.01, 0.01, 0.01],
    [0.25, 0.75, 1.5],
    [1, 0, 0],
    [0, 8.2, 0],
    [40, 20, 5],
  ]
  for (const { mode, gamma } of ENCODING_CANDIDATES) {
    const bound = gamma * 2 ** -10
    for (const E of radiances) {
      const fp16Atlas = toHalfFloatVec3(encodeIrradianceJS(E, mode, gamma))
      // Border texels hold an exact copy of the encoded FP16 texel; bilinear blend of identical texels equals fp16Atlas.
      const sample = decodeSampleIrradianceJS(fp16Atlas, mode, gamma)
      const decoded = decodeLevelIrradianceJS(sample, mode, gamma)
      for (let c = 0; c < 3; c++) {
        assert.ok(Number.isFinite(decoded[c]))
        if (E[c] === 0) {
          assert.equal(decoded[c], 0, `${mode} g=${gamma} FP16 exact 0->0`)
        } else {
          const rel = Math.abs(decoded[c] - E[c]) / E[c]
          assert.ok(rel <= bound, `${mode} g=${gamma} E=${E[c]} rel=${rel} > ${bound}`)
        }
      }
    }
  }

  // 2) Non-unit exposure (preExposure != 1) + rescaleKernel x100 then x0.01 round-trip.
  const preExp = 0.25
  const sEnv = 4
  const toStored = sEnv / preExp // 16
  const toExposed = preExp / sEnv // 1/16
  const exposedInput: Vec3 = [0.6, 1.2, 0.15]
  const linearHistory0: Vec3 = [exposedInput[0] * toStored, exposedInput[1] * toStored, exposedInput[2] * toStored]
  for (const { mode, gamma } of ENCODING_CANDIDATES) {
    // Rescale x100 (FP32 history stays linear; atlas re-encoded) then x0.01.
    const up = linearHistory0.map((x) => Math.fround(x * 100)) as [number, number, number]
    const upAtlas = toHalfFloatVec3(encodeIrradianceJS(up, mode, gamma))
    assert.ok(upAtlas.every(Number.isFinite), `${mode} g=${gamma} x100 stays finite in FP16`)
    const down = up.map((x) => Math.fround(x * 0.01)) as [number, number, number]
    const downAtlas = toHalfFloatVec3(encodeIrradianceJS(down, mode, gamma))
    const decodedStored = decodeLevelIrradianceJS(decodeSampleIrradianceJS(downAtlas, mode, gamma), mode, gamma)
    const exposedOut = decodedStored.map((x) => x * toExposed)
    const bound = gamma * 2 ** -10
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(down[c] - linearHistory0[c]) / linearHistory0[c] < 1e-6, 'FP32 history exact linear round-trip')
      assert.ok(Math.abs(exposedOut[c] - exposedInput[c]) / exposedInput[c] <= bound, `${mode} g=${gamma} rescale round-trip rel error`)
    }
  }

  // 3) Single-distance FP16 normalized depth moments: variance in [0, 5e-4] and low out-of-band Chebyshev.
  for (const spacing of [0.25, 0.5, 1, 2, 4]) {
    const farthest = spacing * PROBE_MAX_DISTANCE_FACTOR
    for (let i = 1; i <= 40; i++) {
      const u = i / 40
      const m1 = toHalfFloat(u)
      const m2 = toHalfFloat(u * u)
      const variance = Math.max(m2 - m1 * m1, 0)
      assert.ok(variance >= 0 && variance <= 5e-4, `s=${spacing} u=${u} FP16 variance=${variance} outside [0, 5e-4]`)
      const outBand = chebyshevJS(u + 0.2, m1, m2, (u + 0.2) * farthest)
      assert.ok(Number.isFinite(outBand) && outBand >= 0 && outBand < 0.02, `s=${spacing} u=${u} out-of-band cheb=${outBand}`)
    }
  }
})

test('Q2 Tier 3 (zero-vector guards): probe == P and probe == biased never produce NaN', () => {
  const nGeom: Vec3 = [0, 0, 1]
  // Case A: probe == P
  const atP = evaluateProbeWeightJS({
    P: [1, 2, 3],
    biased: [1, 2, 3.1],
    nGeom,
    probe: [1, 2, 3],
    spacing: 0.5,
    moments: [0.5, 0.25],
    trilinear: 1,
    valid: true,
  })
  assert.deepEqual(atP.dirToProbe, [0, 0, 1])
  assert.equal(atP.side, 1)
  assert.ok(Number.isFinite(atP.weight) && atP.weight > 0)
  assert.ok(encodeOct(atP.dirToProbe).every(Number.isFinite))

  // Case B: probe == biased
  const atBiased = evaluateProbeWeightJS({
    P: [1, 2, 2.9],
    biased: [1, 2, 3],
    nGeom,
    probe: [1, 2, 3],
    spacing: 0.5,
    moments: [0.2, 0.04],
    trilinear: 1,
    valid: true,
  })
  assert.deepEqual(atBiased.dirFrom, [0, 0, 1])
  assert.equal(atBiased.cheb, 1)
  assert.ok(Number.isFinite(atBiased.weight) && atBiased.weight > 0)
  assert.ok(encodeOct(atBiased.dirFrom).every(Number.isFinite))

  // Case C: probe == P == biased simultaneously (sub-1e-6 epsilon too)
  const both = evaluateProbeWeightJS({
    P: [1, 2, 3],
    biased: [1, 2, 3 + 1e-8],
    nGeom,
    probe: [1, 2, 3],
    spacing: 0.5,
    moments: [0, 0],
    trilinear: 1,
    valid: true,
  })
  assert.deepEqual(both.dirToProbe, [0, 0, 1])
  assert.deepEqual(both.dirFrom, [0, 0, 1])
  assert.equal(both.side, 1)
  assert.equal(both.cheb, 1)
  assert.ok(Number.isFinite(both.weight) && both.weight > 0)
})

test('Q2 lighting contract: 5 frozen energy-conservation boundary cases and probeLight pack/unpack algebra', () => {
  const checkPackRoundTrip = (pre: Vec3, coverage: number, env: Vec3, expected: Vec3, label: string) => {
    const packed: Vec3 = [pre[0] / Math.max(coverage, 1e-6), pre[1] / Math.max(coverage, 1e-6), pre[2] / Math.max(coverage, 1e-6)]
    const unpacked: Vec3 = [
      packed[0] * coverage + (1 - coverage) * env[0],
      packed[1] * coverage + (1 - coverage) * env[1],
      packed[2] * coverage + (1 - coverage) * env[2],
    ]
    close(unpacked, expected, 1e-6)
    assert.ok(Number.isFinite(unpacked[0]), label)
  }

  // 1. Mature closed dark room under bright outdoor physical sky: coverage ~ 1, pre ~ 0, no sky leak.
  const sky: Vec3 = [10, 12, 15]
  const c1 = evaluateCascadeLighting([{ stored: [0, 0, 0], coverage: 1 }], sky)
  close(c1.pre, [0, 0, 0], 1e-12)
  assert.equal(c1.coverage, 1)
  close(c1.composite, [0, 0, 0], 1e-12)
  checkPackRoundTrip(c1.pre, c1.coverage, sky, [0, 0, 0], 'dark room')

  // 2. Outdoor wall foot (partial coverage c = 0.25, E = 1, E_env = 1): 0.25 + 0.75 * 1 = 1.0 (no 75% loss!).
  const c2 = evaluateCascadeLighting([{ stored: [1, 1, 1], coverage: 0.25 }], [1, 1, 1])
  close(c2.pre, [0.25, 0.25, 0.25], 1e-12)
  assert.equal(c2.coverage, 0.25)
  close(c2.composite, [1, 1, 1], 1e-12)
  checkPackRoundTrip(c2.pre, c2.coverage, [1, 1, 1], [1, 1, 1], 'outdoor wall foot')

  // 3. Half-warm fine (c0 = 0.5) + mature coarse (c1 = 1.0): 0.5 * E0 + 0.5 * E1, coverage = 1.0.
  const c3 = evaluateCascadeLighting(
    [
      { stored: [2, 0, 0], coverage: 0.5 },
      { stored: [0, 4, 0], coverage: 1.0 },
    ],
    sky,
  )
  close(c3.pre, [1, 2, 0], 1e-12)
  assert.equal(c3.coverage, 1)
  close(c3.composite, [1, 2, 0], 1e-12)
  checkPackRoundTrip(c3.pre, c3.coverage, sky, [1, 2, 0], 'half-warm fine + mature coarse')

  // 4. All off / uninitialized (a.w < 0 or 0 -> coverage = 0 at every level): honest env fallback.
  const c4 = evaluateCascadeLighting(
    [
      { stored: [0, 0, 0], coverage: 0 },
      { stored: [0, 0, 0], coverage: 0 },
      { stored: [0, 0, 0], coverage: 0 },
    ],
    [3, 4, 5],
  )
  close(c4.pre, [0, 0, 0], 1e-12)
  assert.equal(c4.coverage, 0)
  close(c4.composite, [3, 4, 5], 1e-12)
  checkPackRoundTrip(c4.pre, c4.coverage, [3, 4, 5], [3, 4, 5], 'all off')

  // 5. Outside cascade box (fade = 0 -> coverage = 0): smooth fallback to sky.
  const c5 = evaluateCascadeLighting([], [2.5, 3.5, 4.5])
  close(c5.pre, [0, 0, 0], 1e-12)
  assert.equal(c5.coverage, 0)
  close(c5.composite, [2.5, 3.5, 4.5], 1e-12)
  checkPackRoundTrip(c5.pre, c5.coverage, [2.5, 3.5, 4.5], [2.5, 3.5, 4.5], 'outside box')
})

test('Q2 relocation: uniform box scaling preserves escape direction without per-axis bend', () => {
  const limit = 0.45
  // Diagonal move (0.9, 0.45, 0) hits X boundary at t = 0.5: uniform scale gives (0.45, 0.225, 0), preserving exact 2:1 ratio.
  const s1 = uniformScaleIntoBoxJS([0, 0, 0], [0.9, 0.45, 0], limit)
  assert.equal(s1.tScale, 0.5)
  close(s1.applied, [0.45, 0.225, 0], 1e-12)
  close(s1.nextOffset, [0.45, 0.225, 0], 1e-12)

  // Already on +X boundary pushing further +X and +Y: tScale = 0 (does NOT slide sideways along the wall).
  const s2 = uniformScaleIntoBoxJS([0.45, 0, 0], [0.2, 0.1, 0], limit)
  assert.equal(s2.tScale, 0)
  close(s2.applied, [0, 0, 0], 1e-12)
  close(s2.nextOffset, [0.45, 0, 0], 1e-12)

  // Moving back inward from +X boundary succeeds freely with tScale = 1.
  const s3 = uniformScaleIntoBoxJS([0.45, 0, 0], [-0.2, 0.1, 0], limit)
  assert.equal(s3.tScale, 1)
  close(s3.nextOffset, [0.25, 0.1, 0], 1e-12)
})

test('Q2 relocation: clearance heuristic, move history reset, frame-8 post-sample off decision, and thin sheet vs closed box', () => {
  const s = 1.0

  // 1. Open space behind a zero-thickness FrontSide partition or DoubleSide thin sheet:
  //    rays with dx > 0.1 hit the sheet's backface at distance 0.05 / dx; opposing hemisphere sees open room (dist = 2.0).
  const thinSheetRays = fibonacciRays(RAYS, ([dx]) => (dx > 0.1 ? -0.05 / dx : 2.0))
  const thinCls = classifyEnclosedJS(thinSheetRays)
  assert.equal(thinCls.enclosed, false, 'open space behind single/DoubleSide sheet is NOT enclosed')
  assert.equal(thinCls.singleSidedBack, true, 'classified as singleSidedBack')
  // Non-enclosed backface keeps true distance abs(r) in depth moments (NOT 0.2x!).
  const farthest = s * PROBE_MAX_DISTANCE_FACTOR
  assert.equal(normalizeDepthWrite(-0.5, farthest, thinCls.enclosed), 0.5 / farthest)
  assert.equal(normalizeDepthWrite(-0.5, farthest, true), (0.5 * 0.2) / farthest)

  // Step from relocationAge = 0: retreats along -backDir (~ -X), resets ages to 0 (stateAtlasW = 0).
  const start: RelocationState = { offset: [0, 0, 0], on: 1, dataAge: 5, editAge: 5, geometryAge: 5, relocationAge: 0 }
  const stepThin = relocateStepJS(thinSheetRays, s, start)
  assert.equal(stepThin.moved, true)
  assert.ok(stepThin.applied[0] < -0.1, `retreated away from sheet along -X: ${stepThin.applied}`)
  assert.equal(stepThin.state.dataAge, 0, 'move resets dataAge to 0')
  assert.equal(stepThin.state.editAge, 0, 'move resets editAge to 0')
  assert.equal(stepThin.state.geometryAge, 0, 'move resets geometryAge to 0')
  assert.equal(stepThin.stateAtlasW, 0, 'stateAtlas a.w = 0 on move frame')
  // At frame 8 (relocationAge === RELOCATION_UPDATES), stays ON because enclosed is false.
  const stepThinFrame8 = relocateStepJS(thinSheetRays, s, { ...start, relocationAge: RELOCATION_UPDATES })
  assert.equal(stepThinFrame8.moved, false)
  assert.equal(stepThinFrame8.state.on, 1, 'probe near thin sheet stays ON at frame 8')

  // 2. Narrow corridor between two front-facing walls: +X wall at 0.08m, -X wall at 0.12m (open elsewhere).
  const corridorRays = fibonacciRays(RAYS, ([dx]) => {
    if (dx > 0.2) return 0.08 / dx
    if (dx < -0.2) return 0.12 / -dx
    return 10
  })
  const clearNegX = clearanceAlongJS(corridorRays, [-1, 0, 0])
  assert.ok(Math.abs(clearNegX - 0.12) < 1e-6, `projected clearance along -X is 0.12 (got ${clearNegX})`)
  const stepCorr = relocateStepJS(corridorRays, s, start)
  assert.equal(stepCorr.moved, true)
  // Retreats away from +X wall capped by half the remaining clearance gap so it never crosses into the -X wall.
  const corrAway: Vec3 = [-stepCorr.classification.frontDir[0], -stepCorr.classification.frontDir[1], -stepCorr.classification.frontDir[2]]
  const expectedCorrStep = Math.max(0, Math.min(0.2 * s - stepCorr.classification.front, (clearanceAlongJS(corridorRays, corrAway) - stepCorr.classification.front) * 0.5))
  assert.ok(stepCorr.applied[0] < -0.01 && stepCorr.applied[0] > -0.025, `safely retreats toward corridor midpoint without crossing -X wall (got ${stepCorr.applied})`)
  assert.ok(Math.abs(Math.hypot(...stepCorr.applied) - expectedCorrStep) < 1e-12, 'applied step matches clearance heuristic exactly')

  // Tight slit where opposite wall is even closer (0.06m < 0.08m): stays put, ages increment.
  const tightSlitRays = fibonacciRays(RAYS, ([dx]) => {
    if (dx > 0.2) return 0.08 / dx
    if (dx < -0.2) return 0.06 / -dx
    return 10
  })
  const stepTight = relocateStepJS(tightSlitRays, s, start)
  assert.equal(stepTight.moved, false, 'tight slit keeps probe in place')
  assert.equal(stepTight.state.dataAge, 6, 'non-move increments dataAge')
  assert.equal(stepTight.state.editAge, 6)
  assert.equal(stepTight.state.geometryAge, 6)

  // 3. Inside closed solid box (both FrontSide and DoubleSide return negative t on all rays):
  //    Frame 7 escapes vs Frame 7 still trapped -> on decided ONLY on frame 8 after tracing at final offset!
  const enclosedRays = fibonacciRays(RAYS, () => -0.03)
  const openRays = fibonacciRays(RAYS, () => 2.0)
  const encCls = classifyEnclosedJS(enclosedRays)
  assert.equal(encCls.enclosed, true)
  assert.equal(encCls.singleSidedBack, false)

  // Scenario A: Probe trapped on frame 7 (relocationAge = 7), takes final escape move -> stays on = 1 after frame 7!
  // Then on frame 8 (relocationAge = 8) traces at escaped position (openRays) -> stays on = 1!
  const frame7Escape = relocateStepJS(enclosedRays, s, { offset: [0, 0, 0], on: 1, dataAge: 0, editAge: 0, geometryAge: 0, relocationAge: RELOCATION_UPDATES - 1 })
  assert.equal(frame7Escape.moved, true)
  assert.equal(frame7Escape.state.on, 1, 'frame 7 must NOT prematurely turn off probe before tracing at final offset')
  assert.equal(frame7Escape.state.relocationAge, RELOCATION_UPDATES)
  const frame8Escaped = relocateStepJS(openRays, s, frame7Escape.state)
  assert.equal(frame8Escaped.moved, false)
  assert.equal(frame8Escaped.state.on, 1, 'frame 8 keeps escaped probe ON')
  assert.equal(frame8Escaped.state.dataAge, 1)

  // Scenario B: Probe still trapped inside solid box on frame 8 -> turns OFF (on = 0, stateAtlasW = -1)!
  const frame8Trapped = relocateStepJS(enclosedRays, s, frame7Escape.state)
  assert.equal(frame8Trapped.moved, false)
  assert.equal(frame8Trapped.state.on, 0, 'frame 8 turns still-enclosed probe OFF')
  assert.equal(frame8Trapped.stateAtlasW, -1)

  // 4. P0-1 regression (open narrow slit): thin-sheet backface at x = -0.01 m, near front wall at x = +0.02 m (s = 1 m).
  //    With 64 Fibonacci rays, backs = 31, oppTotal = 23, oppBacks = 0. Must NOT be misclassified as enclosed!
  const narrowSlitRays = fibonacciRays(RAYS, ([dx]) => {
    if (dx < 0) return -0.01 / -dx
    if (dx > 0) return 0.02 / dx
    return 1e4
  })
  const slitCls = classifyEnclosedJS(narrowSlitRays)
  assert.equal(slitCls.backs, 31)
  assert.equal(slitCls.oppTotal, 23)
  assert.equal(slitCls.oppBacks, 0)
  assert.equal(slitCls.enclosed, false, 'P0-1: open narrow slit between backface (-0.01) and front wall (+0.02) is NOT enclosed')
  assert.equal(slitCls.singleSidedBack, true, 'P0-1: enters singleSidedBack with clearanceAlong instead of jumping through sheet')
  const slitStep = relocateStepJS(narrowSlitRays, s, start)
  assert.ok(slitStep.applied[0] >= 0, `P0-1: must never cross thin sheet at -0.01 (got applied=${slitStep.applied})`)
  assert.ok(slitStep.state.offset[0] >= 0 && slitStep.state.offset[0] < 0.02, `P0-1: stays safely inside open slit (got offset=${slitStep.state.offset})`)
  const slitFrame8 = relocateStepJS(narrowSlitRays, s, { ...slitStep.state, relocationAge: RELOCATION_UPDATES })
  assert.equal(slitFrame8.state.on, 1, 'P0-1: probe in open narrow slit stays ON at frame 8')
})

test('Q2 WGSL codegen: locked cross(gamma=3) lookup/kernels, safePow3 has no all() bug, 2 barriers and <= 7 storage buffers', () => {
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  Object.assign(renderer, { hasFeature: () => false })

  // 1. safePow3 must NOT emit Three's `if ( all(` from select(bvec3, ...).
  const u = tsl.uniform(new Vector3(1, 0, 0)) as never
  const mPow = new NodeMaterial()
  mPow.colorNode = safePow3(u, 1 / PROBE_GAMMA) as never
  const bPow = (renderer.backend as unknown as { createNodeBuilder(o: Mesh, r: WebGPURenderer): { scene: Scene; camera: PerspectiveCamera; build(): void; fragmentShader: string } }).createNodeBuilder(
    new Mesh(new BoxGeometry(), mPow),
    renderer,
  )
  bPow.scene = new Scene()
  bPow.camera = new PerspectiveCamera()
  bPow.build()
  assert.ok(!/if\s*\(\s*all\(/.test(bPow.fragmentShader), 'safePow3 must be component-wise without if(all(...))')
  assert.ok(bPow.fragmentShader.includes('step('), 'safePow3 uses branchless step() guard')

  // 2. Build locked probeIrradiance, updateKernel, rescaleKernel (cross, gamma = 3, backFloor = 0.02).
  const n = 3
  const atlas = (w: number, h: number, type: typeof HalfFloatType | typeof FloatType, filter: typeof LinearFilter | typeof NearestFilter) => {
    const t = new StorageTexture(w, h)
    t.type = type
    t.minFilter = t.magFilter = filter
    t.generateMipmaps = false
    return t
  }
  const atlases = {
    irradiance: atlas(TILES * IRRADIANCE_TILE, TILES * IRRADIANCE_TILE * n, HalfFloatType, LinearFilter),
    depth: atlas(TILES * DEPTH_TILE, TILES * DEPTH_TILE * n, HalfFloatType, LinearFilter),
    state: atlas(TILES * 2, TILES * n, FloatType, NearestFilter),
  }
  const probes = n * PROBES
  const nodes: ProbeNodes = {
    allocated: n,
    rows: tsl.uniform(n) as never,
    irradiance: tsl.texture(atlases.irradiance) as never,
    depth: tsl.texture(atlases.depth) as never,
    state: tsl.texture(atlases.state) as never,
    origins: Array.from({ length: LEVELS_MAX }, () => tsl.uniform(new Vector4()) as never),
    levels: tsl.uniform(3, 'uint') as never,
    fadeLo: tsl.uniform(new Vector3(1, 1, 1)) as never,
    fadeHi: tsl.uniform(new Vector3(1, 1, 1)) as never,
    fadeIn: tsl.uniform(12) as never,
    toExposed: tsl.uniform(1) as never,
  }
  const data: ProbeData = {
    nodes,
    rays: tsl.instancedArray(probes * RAYS, 'vec4') as never,
    irradiance: tsl.instancedArray(probes * IRRADIANCE_TEXELS ** 2, 'vec4') as never,
    depth: tsl.instancedArray(probes * DEPTH_TEXELS ** 2, 'vec2') as never,
    offsets: tsl.instancedArray(probes, 'vec4') as never,
    cells: tsl.instancedArray(probes, 'vec4') as never,
    ages: tsl.instancedArray(probes, 'vec4') as never,
    geometry: tsl.instancedArray(probes, 'vec2') as never,
    atlases,
    u: {
      due: Array.from({ length: LEVELS_MAX }, () => tsl.uniform(0, 'uint') as never),
      rotation: tsl.uniform(new Matrix3()) as never,
      frame: tsl.uniform(0, 'uint') as never,
      A0: tsl.uniform(12) as never,
      alphaMax: tsl.uniform(0.93) as never,
      geometryCount: tsl.uniform(0) as never,
      follow: tsl.uniform(0) as never,
      editCount: tsl.uniform(0) as never,
      relocationCount: tsl.uniform(0) as never,
      editedMin: tsl.uniform(new Vector3(Infinity, Infinity, Infinity)) as never,
      editedMax: tsl.uniform(new Vector3(-Infinity, -Infinity, -Infinity)) as never,
      toStored: tsl.uniform(1) as never,
      rescale: tsl.uniform(1) as never,
      fill: tsl.uniform(1) as never,
    },
  }

  const mLookup = new NodeMaterial()
  const res = probeIrradiance(nodes, tsl.vec3(0, 0, 0) as never, tsl.vec3(0, 0, 1) as never, tsl.vec3(0, 1, 0) as never, tsl.vec3(1, 0, 0) as never)
  mLookup.colorNode = res.pre.add(res.coverage) as never
  const bLookup = (renderer.backend as unknown as { createNodeBuilder(o: Mesh, r: WebGPURenderer): { scene: Scene; camera: PerspectiveCamera; build(): void; fragmentShader: string } }).createNodeBuilder(
    new Mesh(new BoxGeometry(), mLookup),
    renderer,
  )
  bLookup.scene = new Scene()
  bLookup.camera = new PerspectiveCamera()
  bLookup.build()
  assert.match(
    bLookup.fragmentShader,
    /fn probeIrradiance\s*\(\s*at\s*:\s*vec3<f32>,\s*geomNormal\s*:\s*vec3<f32>,\s*queryDir\s*:\s*vec3<f32>,\s*toward\s*:\s*vec3<f32>\s*\)\s*->\s*vec4<f32>/,
    'probeIrradiance compiles with 4 vec3 inputs',
  )
  assert.ok(!/if\s*\(\s*all\(/.test(bLookup.fragmentShader), 'lookup has no select(bvec3) all() bug')
  assert.ok(bLookup.fragmentShader.includes('+ 0.02'), 'lookup locks PROBE_BACK_FLOOR = 0.02')
  assert.ok(bLookup.fragmentShader.includes('vec3<f32>( 3.0, 3.0, 3.0 )'), 'lookup locks cross-probe decode pow(..., 3.0)')

  const buildCompute = (node: unknown) => {
    const b = (renderer.backend as unknown as { createNodeBuilder(o: unknown, r: WebGPURenderer): { compute: unknown; build(): void; computeShader: string } }).createNodeBuilder(node, renderer)
    b.compute = node
    b.build()
    return b.computeShader
  }
  const uWgsl = buildCompute(updateKernel(data, 3 * PROBES * RAYS))
  const rWgsl = buildCompute(rescaleKernel(data, 3 * PROBES * RAYS))
  assert.equal((uWgsl.match(/workgroupBarrier\(\)/g) ?? []).length, 2, 'updateKernel has 2 workgroupBarriers')
  assert.ok(uWgsl.includes('array< f32, 1 >'), 'updateKernel shares enclosed via 1-element workgroupArray')
  assert.ok((uWgsl.match(/var<storage/g) ?? []).length <= 7, 'updateKernel keeps <= 7 storage buffers (no BVH bound)')
  assert.ok(uWgsl.includes('pow(') && uWgsl.includes('step('), 'updateKernel encodes atlas via locked cross(gamma=3)')
  assert.ok(rWgsl.includes('pow(') && rWgsl.includes('step('), 'rescaleKernel encodes atlas via locked cross(gamma=3)')
})

test('Q2 WGSL guard (#90/#91): hit.ts surfaceHit lifted is assigned before directAt branches, never hoisted inside if (total > 0)', () => {
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  Object.assign(renderer, { hasFeature: () => false })
  const layer = new TraceLayer(1 << 20, 'test_lifted_hoist')
  const tables = new TraceTables()
  const shading = hitShading(layer, tables, new Scene())
  const mat = new NodeMaterial()
  mat.colorNode = (
    tsl.Fn(() => {
      const b = shading.bounce(tsl.vec3(0, 0, 1) as never, tsl.vec3(0, 0, -1) as never, tsl.uint(7) as never, () => tsl.vec3(0) as never, tsl.float(1) as never)
      return b.L.add(b.lifted)
    }) as unknown as () => unknown
  )() as never
  const builder = (renderer.backend as unknown as { createNodeBuilder(o: Mesh, r: WebGPURenderer): { scene: Scene; camera: PerspectiveCamera; build(): void; fragmentShader: string } }).createNodeBuilder(
    new Mesh(new BoxGeometry(), mat),
    renderer,
  )
  builder.scene = new Scene()
  builder.camera = new PerspectiveCamera()
  builder.build()
  const lines = builder.fragmentShader.split('\n')
  const indentOf = (line: string) => /^(\t*)/.exec(line)?.[1].length ?? 0

  const liftedIdx = lines.findIndex((l) => /\bnodeVar\d+\s*=\s*\([^;]*max\(\s*0\.001,\s*\(\s*\([^;]*\*\s*0\.00001\s*\)\s*\)\s*\)/.test(l))
  const lightLoopIdx = lines.findIndex((l) => /for\s*\(\s*var\s+i\s*:\s*u32\s*=\s*0u;\s*i\s*<\s*u32\(\s*trace_table\.value\[\s*0u\s*\]\.x\s*\)/.test(l))
  assert.ok(liftedIdx >= 0, 'found surfaceHit lifted computation in compiled WGSL')
  assert.ok(lightLoopIdx >= 0, 'found directAt light loop in compiled WGSL')
  assert.ok(liftedIdx < lightLoopIdx, `lifted (line ${liftedIdx}) MUST be computed BEFORE directAt loop (line ${lightLoopIdx})`)
  assert.equal(
    indentOf(lines[liftedIdx]),
    indentOf(lines[lightLoopIdx]),
    `lifted (indent ${indentOf(lines[liftedIdx])}) MUST be at same unconditional scope as directAt (indent ${indentOf(lines[lightLoopIdx])}), never hoisted into a nested branch`,
  )
  const liftedVar = /\b(nodeVar\d+)\s*=/.exec(lines[liftedIdx])?.[1]
  assert.ok(liftedVar, 'extracted lifted WGSL variable name')
  const copyIdx = lines.findIndex((l, idx) => idx > lightLoopIdx && new RegExp(`=\\s*${liftedVar}\\s*;`).test(l))
  assert.ok(copyIdx > lightLoopIdx, `out.lifted copies pre-assigned ${liftedVar} after directAt`)
  assert.equal(indentOf(lines[copyIdx]), indentOf(lines[lightLoopIdx]), 'out.lifted copy runs at unconditional surfaceHit/bounce scope')
})

test('Q2 P0-2 guard: hit.ts DFG_LUT_DATA matches three DFGLUT.js byte-for-byte and shade/bounce emit zero implicit textureSample inside if blocks', () => {
  // (a) Exact byte parity with three/src/nodes/functions/BSDF/DFGLUT.js
  const upstreamSrc = readFileSync(new URL('../node_modules/three/src/nodes/functions/BSDF/DFGLUT.js', import.meta.url), 'utf8')
  const dataMatch = /const DATA = new Uint16Array\(\s*\[([\s\S]*?)\]\s*\)/.exec(upstreamSrc)
  assert.ok(dataMatch, 'found DATA Uint16Array in upstream three DFGLUT.js')
  const upstreamValues = dataMatch[1].match(/0x[0-9a-fA-F]+/g)?.map((hex) => Number.parseInt(hex, 16)) ?? []
  assert.equal(upstreamValues.length, 512, 'upstream DFG_LUT is 16x16x2 = 512 uint16 entries')
  assert.equal(DFG_LUT_DATA.length, upstreamValues.length)
  for (let i = 0; i < upstreamValues.length; i++) {
    assert.equal(DFG_LUT_DATA[i], upstreamValues[i], `DFG_LUT_DATA[${i}] matches upstream three DFGLUT.js`)
  }
  assert.match(upstreamSrc, /vec2\(\s*roughness,\s*dotNV\s*\)/, 'upstream DFGLUT UV order is vec2(roughness, dotNV)')

  // (b) Both hit.ts shade() and bounce() use textureSampleLevel for DFG LUT with ZERO implicit textureSample( inside if blocks.
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  Object.assign(renderer, { hasFeature: () => false })
  const layer = new TraceLayer(1 << 20, 'test_dfg_lod')
  const tables = new TraceTables()
  const shading = hitShading(layer, tables, new Scene())

  const assertNoImplicitSampleInBranches = (label: string, colorNode: unknown) => {
    const mat = new NodeMaterial()
    mat.colorNode = colorNode as never
    const builder = (renderer.backend as unknown as { createNodeBuilder(o: Mesh, r: WebGPURenderer): { scene: Scene; camera: PerspectiveCamera; build(): void; fragmentShader: string } }).createNodeBuilder(
      new Mesh(new BoxGeometry(), mat),
      renderer,
    )
    builder.scene = new Scene()
    builder.camera = new PerspectiveCamera()
    builder.build()
    const wgsl = builder.fragmentShader
    assert.ok(wgsl.includes('textureSampleLevel('), `${label}: uses explicit-LOD textureSampleLevel() for DFG LUT`)
    // Check that no implicit textureSample( appears inside any conditional if block (or at all in trace shaders).
    const lines = wgsl.split('\n')
    let depth = 0
    const badLines: string[] = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (/\btextureSample\s*\(/.test(line) && depth > 1) badLines.push(`L${i + 1}: ${line.trim()}`)
      for (const ch of line) {
        if (ch === '{') depth++
        else if (ch === '}') depth--
      }
    }
    assert.deepEqual(badLines, [], `${label}: zero implicit textureSample() inside conditional blocks`)
    assert.ok(!/\btextureSample\s*\(/.test(wgsl), `${label}: zero implicit textureSample() calls anywhere in trace WGSL`)
  }

  assertNoImplicitSampleInBranches(
    'hit.ts shade',
    (
      tsl.Fn(() => {
        const s = shading.shade(tsl.vec3(0, 0, 1) as never, tsl.vec3(0, 0, -1) as never, tsl.float(0) as never, tsl.float(0.01) as never)
        return s.color
      }) as unknown as () => unknown
    )(),
  )
  assertNoImplicitSampleInBranches(
    'hit.ts bounce',
    (
      tsl.Fn(() => {
        const b = shading.bounce(tsl.vec3(0, 0, 1) as never, tsl.vec3(0, 0, -1) as never, tsl.uint(7) as never, () => tsl.vec3(0) as never, tsl.float(1) as never)
        return b.L
      }) as unknown as () => unknown
    )(),
  )
})
