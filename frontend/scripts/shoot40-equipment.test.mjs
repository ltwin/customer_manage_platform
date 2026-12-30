import test from 'node:test'
import assert from 'node:assert/strict'
import { Box3, Vector3 } from 'three'
import { equipmentView } from '../src/creative-scene/fixtures/equipmentView.ts'
import { bakeEquipmentProp, buildEquipmentProp, canCopyEquipment } from '../src/creative-scene/fixtures/equipmentProp.ts'
import { createEquipment } from '../src/creative-scene/fixtures/equipment.ts'
import { studioLamp, aperture, kitFor, modifiers } from '../src/creative-scene/fixtures/catalog.ts'
import { worldOf } from '../src/creative-scene/state/world.ts'

test('两种工作区独立控制器材，取景、关闭辅助与出图一律不画器材', () => {
  for (const studio of [true, false]) {
    assert.equal(equipmentView(true, null, studio), studio ? 'physical' : 'wire')
    assert.equal(equipmentView(false, null, studio), 'hidden')
    for (const enabled of [true, false]) assert.equal(equipmentView(enabled, 'lens', studio), 'hidden')
  }
})

const tr = (position) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] })
const camera = { id: 'cam', camera: {}, transform: tr([1, 1.7, 3]) }
const light = (modifier) => ({ id: 'lamp', transform: tr([-1, 2.2, 1]), light: studioLamp(kitFor(modifier)) })
test('摄影机和灯具保持真实支架，只有选中的亮灯显示范围', () => {
  for (const o of [camera, light('octa'), light('box')]) {
    const m = worldOf([o])(o.id)
    const face = o.light && aperture(o.light)
    const gear = createEquipment(o, face?.width, face?.height)
    try {
      const count = () => {
        let beams = 0
        gear.rig.traverseVisible((p) => { if (p.isLineSegments && !p.name) beams++ })
        return beams
      }
      gear.update(m, o, true, 0, false)
      assert.equal(count(), 0)
      gear.update(m, o, true, 0, true)
      assert.equal(count(), o.camera ? 0 : 1)
      assert.ok(new Box3().setFromObject(gear.rig).min.y <= 0.001)
      gear.update(m, o, false, 0, true)
      assert.equal(count(), 0)
    } finally {
      gear.dispose()
    }
  }
})

test('道具只复制实体，保留变换和栅格，不带灯光、相机或辅助线', () => {
  assert.equal(canCopyEquipment({ light: { type: 'point' } }), false)
  assert.equal(canCopyEquipment({ light: studioLamp() }), false)
  const parent = { id: 'group', transform: { ...tr([8, 0.6, -2]), rotation: [0, 0.6, 0, 0.8] } }
  const lamp = light('octa')
  lamp.light.fixture.grid = 40
  for (const o of [lamp, camera]) {
    const src = { ...o, parent_id: parent.id }
    const before = structuredClone(src)
    const at = worldOf([parent, src])(o.id)
    const { group, position, cleanup } = buildEquipmentProp(src, at, 0.6)
    try {
      let meshes = 0
      group.traverse((p) => {
        assert.ok(!p.isCamera && !p.isLight && !p.isLine)
        if (p.isMesh) {
          meshes++
          assert.ok(p.material.isMeshStandardMaterial)
          assert.equal(p.material.emissive.getHex(), 0)
        }
      })
      assert.ok(meshes > (o.camera ? 20 : 60))
      const size = new Box3().setFromObject(group, true)
      assert.ok(Math.abs(size.min.y) < 0.001)
      assert.ok(new Vector3(...position).distanceTo(new Vector3().setFromMatrixPosition(at).setY(position[1])) > 0.6)
      assert.deepEqual(src, before)
    } finally { cleanup() }
  }
})

test('机身和各型控光附件均可经场景 GLB 校验', async () => {
  const original = globalThis.FileReader
  globalThis.FileReader = class {
    async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend?.() }
  }
  try {
    for (const o of [camera, ...modifiers.filter((m) => m !== 'custom').map(light)]) {
      if (o.light?.fixture.modifier === 'octa') o.light.fixture.grid = 40
      const { glb, manifest } = await bakeEquipmentProp(o, [o])
      assert.ok(glb.byteLength > 1024)
      assert.ok(!manifest.skeleton)
    }
  } finally {
    if (original) globalThis.FileReader = original
    else delete globalThis.FileReader
  }
})
