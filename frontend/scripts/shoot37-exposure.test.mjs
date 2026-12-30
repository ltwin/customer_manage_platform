import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { AmbientLight, Scene, PointLight } from 'three'
import { applyExposure, ev100, roomLux } from '../src/creative-scene/world/exposure.ts'
import { frameExposure } from '../src/creative-scene/render/litLook.ts'

const stage = (kind) => ({ environment: { sky: { kind } }, render: { exposure_ev: 2 } })
const lens = (n = 4, t = 1 / 160, s = 100) => ({ mode: 'photo', ev100: ev100(n, t, s), shutterS: t })
test('photo exposure is per camera on every sky, including a dark studio. Legacy renders keep their look', () => {
  for (const sky of ['color', 'hdri', 'procedural', 'physical']) {
    const f = (c) => frameExposure(stage(sky), true, c, 421)
    const base = f(lens())
    assert.equal(base.exposure, 1)
    assert.equal(base.shutterS, 1 / 160)
    for (const other of [lens(4, 1 / 80), lens(4, 1 / 160, 200), lens(Math.sqrt(8))])
      assert.ok(Math.abs(f(other).preExposure / base.preExposure - 2) < 1e-6)
    assert.equal(frameExposure(stage(sky), false, lens(), 421).preExposure, 1)
    if (sky !== 'physical')
      assert.deepEqual(f({ mode: 'manual', ev100: 13 }), { exposure: 4, preExposure: 1, nightLook: 0 })
  }
})
test('per-view irradiance has an absolute room scale and no cumulative drift', () => {
  const scene = new Scene(),
    room = new AmbientLight(),
    point = new PointLight()
  room.userData = { baseIntensity: 0.04, photoLevel: roomLux(0.2) }
  point.userData.baseIntensity = 12000
  scene.add(room, point)
  for (let i = 0; i < 3; i++) {
    applyExposure(scene, 0.01, 1 / 100)
    assert.equal(room.intensity, 2)
    assert.equal(point.intensity, 120)
    applyExposure(scene, 1)
    assert.equal(room.intensity, 0.04)
    assert.equal(point.intensity, 12000)
  }
})

import { lightView, lightSet } from '../src/shootphoto/lightView.ts'
import { withinSync } from '../src/creative-scene/fixtures/flash.ts'
test('flash integrates once regardless of exposure time and restores when leaving photo mode', () => {
  const stage = new Scene()
  const pulse = new PointLight(),
    fill = new PointLight()
  stage.add(pulse, fill)
  pulse.userData = { baseIntensity: 2, flash: true }
  fill.userData = { baseIntensity: 20 }
  applyExposure(stage, 0.01, 1 / 200)
  assert.equal(pulse.intensity, 4)
  assert.equal(fill.intensity, 0.2)
  applyExposure(stage, 0.02, 1 / 100)
  assert.equal(pulse.intensity, 4)
  assert.equal(fill.intensity, 0.4)
  applyExposure(stage, 1)
  assert.equal(pulse.intensity, 2)
  assert.ok(withinSync(1 / 200) && !withinSync(1 / 250))
})
test('splitting a monitor never mutates a saved light, even if a lamp is already off', () => {
  const doc = {
    scene: {
      environment: { ambient: { intensity: 0.3 }, sky: { kind: 'physical' } },
      objects: [
        { light: { fixture: { head: 'flash' }, intensity: 7 } },
        { light: { intensity: 5 } },
        { light: { intensity: 0 } },
      ],
    },
  }
  const both = structuredClone(doc)
  const powers = (mode) => lightView(doc, mode).scene.objects.map((o) => o.light.intensity)
  assert.deepEqual(powers('ambient'), [0, 5, 0])
  assert.deepEqual(powers('pulse'), [7, 0, 0])
  assert.equal(lightView(doc, 'pulse').scene.environment.ambient.intensity, 0)
  assert.equal(lightView(doc, 'mixed'), doc)
  assert.deepEqual(doc, both)
})

import { kitFor } from '../src/creative-scene/fixtures/catalog.ts'
import {
  axialEnergy,
  powerLabel,
  meterConstant,
  flashSource,
  godox,
} from '../src/creative-scene/fixtures/flash.ts'
test('ISO 100: original guide numbers apply only to the matching optical assembly', () => {
  for (const [head, modifier, gn] of [
    ['ad200', 'reflector', 60],
    ['ad200', 'h200', 52],
    ['ad400pro', 'reflector', 72],
  ]) {
    for (let k = 0; k >= godox[head].min; k--) {
      const kit = { head, modifier, flash_thirds: k }
      assert.ok(Math.abs(Math.sqrt((axialEnergy(kit) * 100) / meterConstant) - gn * 2 ** (k / 6)) < 0.0001)
      assert.ok(flashSource(kit).includes('GN' + gn))
    }
  }
  assert.equal(powerLabel(-21), '1/128')
  assert.equal(powerLabel(-24), '1/256')
  assert.equal(powerLabel(-14), '1/32 +⅓')
  const soft = kitFor('octa', { head: 'ad400pro', modifier: 'reflector', flash_thirds: -11 })
  assert.equal(soft.flash_thirds, -11)
  assert.equal(flashSource(soft), '附件配光估算')
  assert.ok(axialEnergy({ ...soft, grid: 40 }) < axialEnergy(soft))
})

test('standalone flash also isolates LED panels and emissive surfaces and never edits their slots', () => {
  const stage = {
    environment: { sky: { kind: 'hdri' }, ambient: { intensity: 1 } },
    objects: [
      { id: 'lamp', light: { fixture: { head: 'ad200' }, intensity: 18 } },
      { id: 'rim', light: { fixture: { head: 'ad400pro' }, intensity: 21 } },
      {
        id: 'sign',
        material_slots: {
          a: { preset: 'emissive@1', params: { strength: 4 } },
          b: { preset: 'principled@1', params: { emissive: '#ffffff' } },
        },
      },
    ],
  }
  const pulse = lightSet(stage, 'pulse', 'lamp')
  assert.deepEqual(
    pulse.objects.slice(0, 2).map((l) => l.light.intensity),
    [18, 0],
  )
  assert.equal(pulse.environment.sky.kind, 'color')
  assert.equal(pulse.objects[2].material_slots.a.params.strength, 0)
  assert.equal(pulse.objects[2].material_slots.b.params.emissive_intensity, 0)
  assert.equal(stage.objects[2].material_slots.a.params.strength, 4)
  assert.equal(lightSet(stage, 'ambient').objects[2], stage.objects[2])
})

import { photoMode } from '../src/creative-scene/fixtures/flash.ts'
test('studio opt-in only supplies a sync shutter for an unused ambient placeholder', () => {
  assert.equal(photoMode({ exposure_mode: 'ambient', shutter_s: 1 / 4000 }).shutter_s, 1 / 160)
  assert.equal(photoMode({ exposure_mode: 'ambient', shutter_s: 1 / 4000 }, true).shutter_s, undefined)
  for (const exposure_mode of ['manual', 'photo'])
    assert.equal(photoMode({ exposure_mode, shutter_s: 1 / 4000 }).shutter_s, undefined)
  assert.equal(photoMode({ exposure_mode: 'ambient', shutter_s: 1 / 60 }).shutter_s, undefined)
})
