import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DataUtils, Quaternion, Vector3 } from 'three'
import { boxFilter, brightest, clampHalf, decodePanorama, hdriGain, hdris } from '../src/creative-scene/world/hdri.ts'
import { inspectLighting } from '../src/creative-scene/state/inspectLighting.ts'
import { newLight, panoramaLight, withSkyKind } from '../src/creative-scene/editing.ts'
import { selectShadowCasters } from '../src/creative-scene/objects/shadowBudget.ts'
import type { EvaluatedScene, SceneEnvironment } from '../src/creative-scene/api.ts'

const half = DataUtils.toHalfFloat
const env: SceneEnvironment = {
  sky: { kind: 'hdri', hdri: 'studio_softbox@1', rotation_deg: 90 },
  ambient: { color: '#ffffff', intensity: 0.4 },
  fog: null,
}

test('catalog retains five groups, default ID and calibrated gain', () => {
  assert.equal(new Set(hdris.map((h) => h.category)).size, 5)
  const sky = withSkyKind({ ...env, sky: { kind: 'color', color: '#ffffff' } }, 'hdri').sky
  assert.equal(sky.hdri, hdris[0].id)
  assert.equal(hdriGain(sky), 2 ** hdris[0].ev_offset)
  assert.equal(hdriGain({ kind: 'hdri', content_revision_id: 'ccrv_x', intensity: 0 }), 0)
})

test('half floats clamp before filtering and direct sampling', () => {
  const input = Uint16Array.from([0xfc00, 0x8000, 0x7c00, 0x7e00, half(1), half(64000)])
  assert.deepEqual([...clampHalf(input)], [0, 0, half(60000), 0, half(1), half(60000)])
  const src = { data: Uint16Array.from([1, 2, 3, 1, 3, 6, 9, 1].map(half)), width: 2, height: 1 }
  assert.deepEqual([...boxFilter(src, 1, 1).data].map(DataUtils.fromHalfFloat), [2, 4, 6, 1])
  const peak = brightest(src)
  assert.ok(Math.abs(peak.direction[2] - 1) < 1e-6)
})

test('browser loaders normalize both formats to south-first rows', async () => {
  for (const file of ['rle.hdr', 'half3.exr', 'float2.exr']) {
    const b = readFileSync(new URL('../../backend/internal/creativemedia/hdr/testdata/' + file, import.meta.url))
    const image = await decodePanorama(Uint8Array.from(b).buffer)
    assert.equal(image.data[1], file.endsWith('.exr') ? half(10.5) : half((67 * 2) / 255))
  }
})

test('rotation applies to light placement, projection allocation follows the existing shadow budget', () => {
  const lights = Array.from({ length: 8 }, (_, i) => {
    const l = newLight('point', [0, 0, 0], [], [], () => String(i))
    l.light!.cast_shadow = true
    return l
  })
  const states = selectShadowCasters({ environment: env, objects: lights })
  assert.equal([...states.values()].filter((k) => k === 'on').length, 8)
  for (const count of [4, 8]) {
    const light = panoramaLight(lights.slice(0, count), env, [0, 0, 0], { direction: [0, 0, 1], luminance: 1234 }, 1, () => 'new')
    assert.equal(light.light?.cast_shadow, count === 4)
    assert.equal(light.light?.intensity, 1000)
    const position = new Vector3().fromArray(light.transform.position)
    assert.ok(position.distanceTo(new Vector3(10, 0, 0)) < 1e-6)
    const dir = new Vector3(0, 0, -1).applyQuaternion(new Quaternion().fromArray(light.transform.rotation))
    assert.ok(dir.dot(position.normalize()) < -0.9999)
  }
})

test('inspection is reversible and never mutates the original render input', () => {
  const scene = {
    environment: env,
    render: { exposure_ev: 2, transparent_background: true },
    objects: [{ light: { type: 'point', intensity: 20 } }, { camera: { depth_of_field: true } }],
  } as EvaluatedScene
  const before = JSON.stringify(scene)
  const view = inspectLighting(scene, 60)
  assert.equal(view.environment.sky.rotation_deg, 60)
  assert.equal(view.objects[0].light?.intensity, 0)
  assert.equal(view.objects[1].camera?.depth_of_field, false)
  assert.equal(view.render.exposure_ev, 0)
  assert.equal(inspectLighting(scene, null), scene)
  assert.equal(JSON.stringify(scene), before)
})
