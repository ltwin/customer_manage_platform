import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, Mesh, PCFShadowMap, PerspectiveCamera, Scene } from 'three'
import { MeshPhysicalNodeMaterial, PointShadowNode, WebGPURenderer } from 'three/webgpu'
import { buildLight, disposeLight } from '../src/creative-scene/objects/lights.ts'
import { installLightModel } from '../src/creative-scene/render/lightModel/nodes.ts'
import { attachSoftShadow } from '../src/creative-scene/render/lightModel/shadowFilter.ts'

// Build real WGSL on CPU. The only change in the control is three's original
// cube filter on this one light. No patch to any shared Three prototype.
function make(type, soft, projection, control) {
  const renderer = new WebGPURenderer({
    canvas: { style: {} },
    reversedDepthBuffer: projection === 'reversed',
    logarithmicDepthBuffer: projection === 'log',
  })
  Object.assign(renderer, { hasFeature: () => false, hasCompatibility: () => false })
  installLightModel(renderer)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = PCFShadowMap
  const scene = new Scene()
  const camera = new PerspectiveCamera()
  const lamp = buildLight(type)
  const { light } = lamp
  light.castShadow = true
  if (type === 'point') light.size = soft ? 0.1 : 0
  if (soft) attachSoftShadow(light)
  if (control) light.shadow.shadowNode.setupShadowFilter = PointShadowNode.prototype.setupShadowFilter
  const material = new MeshPhysicalNodeMaterial()
  const mesh = new Mesh(new BoxGeometry(), material)
  mesh.receiveShadow = true
  scene.add(light, mesh)
  const lightsNode = renderer.lighting.getNode(scene)
  lightsNode.setLights([light])
  const build = () => {
    const b = renderer.backend.createNodeBuilder(mesh, renderer)
    Object.assign(b, { camera, scene, material, lightsNode })
    b.build()
    return { shader: b.fragmentShader, weak: new WeakRef(b), updates: b.updateNodes, groups: b.getBindings() }
  }
  return {
    build,
    light,
    close() {
      disposeLight(lamp)
      mesh.geometry.dispose()
      material.dispose()
    },
  }
}

for (const [type, soft, projection] of [
  ['area', true, 'standard'],
  ['point', true, 'standard'],
  ['point', false, 'reversed'],
  ['point', false, 'log'],
]) {
  test(`切换灯组不改变立方体阴影程序 · ${type} / ${soft ? 'PCSS' : 'PCF'} / ${projection}`, () => {
    const old = make(type, soft, projection, true)
    const next = make(type, soft, projection, false)
    try {
      const first = old.build()
      const current = next.build()
      assert.ok(current.shader.includes('texture_depth_cube'))
      assert.ok(current.shader === first.shader, '同灯型、同投影的片元代码应当保持一致')
      assert.ok(next.build().shader === old.build().shader, '同一盏灯第二次构建也要一致')
    } finally {
      old.close()
      next.close()
    }
  })
}

if (globalThis.gc) {
  test('灯光绑定仍在使用时可释放上次的材质构建器', async () => {
    const lamp = make('area', true, 'standard', false)
    try {
      const retained = [lamp.build(), lamp.build(), lamp.build()]
      for (let i = 0; i < 3; i++) {
        await new Promise(setImmediate)
        globalThis.gc()
      }
      for (const { weak, groups, updates } of retained) {
        assert.ok(groups.length && updates.length)
        assert.equal(weak.deref() === undefined, true, '跨帧使用的更新函数不应持有编译器')
      }
    } finally {
      lamp.close()
    }
  })
}
