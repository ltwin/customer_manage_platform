// Compare actual export pixels with and without equipment placed in front of the lens.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { testStudio } from './shoot34-harness.mjs'
assert.equal(process.env.EXPO_DEMO, 'v40')
await testStudio('器材出图', async ({ page, writes }) => {
  const pictures = await page.evaluate(async () => {
    const { openShooter } = await import('/src/creative-scene/host/render.ts')
    const { framingFor } = await import('/src/creative-scene/host/framing.ts')
    const { temporary } = await import('/src/shootphoto/grounds.ts')
    const { bakeEquipmentProp } = await import('/src/creative-scene/fixtures/equipmentProp.ts')
    const { studioLamp, kitFor } = await import('/src/creative-scene/fixtures/catalog.ts')
    const cachePath = '/src/creative-scene/models/cache.ts'
    // Register the local fixtures in the same module as the running Vite editor.
    const { modelCache } = await import(performance.getEntriesByType('resource')
      .find((x) => new URL(x.name).pathname === cachePath)?.name ?? cachePath)
    const { cameraDefaults } = await import('/src/creative-scene/state/apply.ts')
    const data = temporary().scene
    const tr = (position) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] })
    const front = { kind: 'camera', camera: cameraDefaults, visible: true, transform: tr([0, 1.1, 4]), id: 'front' }
    const second = { ...front, id: 'second', transform: tr([-0.45, 1.2, 0.25]) }
    const lamp = { id: 'lamp', kind: 'light', visible: true,
      light: studioLamp({ ...kitFor('octa'), grid: 40 }), transform: tr([0.37, 1.3, 0.35]) }
    const base = { ...data, objects: [...data.objects, front] }
    const rig = { ...base, objects: [...base.objects, lamp, second] }
    const models = {}
    const copies = []
    for (const o of [lamp, second]) {
      const { glb, manifest, position } = await bakeEquipmentProp(o, rig.objects)
      const id = 'model-' + o.id
      const summary = { content_id: id, usable: true, manifest, generator: { language: 'merged', mount: 'floor' } }
      modelCache.register(id, { glb, summary })
      await modelCache.load(id)
      models[id] = summary
      copies.push({ id, kind: 'model_instance', visible: true, model: { content_revision_id: id },
        transform: tr([o.transform.position[0], position[1], o.transform.position[2]]) })
    }
    const frame = framingFor(base, models, { camera_object_id: front.id }, 480)
    const shooter = await openShooter(base, models)
    const images = []
    try {
      for (const scene of [base, rig, { ...rig, objects: rig.objects.concat(copies) }]) {
        if (scene !== base) await shooter.setScene(scene)
        const picture = await shooter.shoot(frame, { kind: 'clay', type: 'image/png' })
        await shooter.confirm()
        const bitmap = await createImageBitmap(picture)
        const canvas = document.createElement('canvas')
        canvas.width = frame.width
        canvas.height = frame.height
        canvas.getContext('2d').drawImage(bitmap, 0, 0)
        bitmap.close()
        images.push(canvas.toDataURL())
      }
      return images
    } finally {
      shooter.close()
      for (const id of Object.keys(models)) modelCache.unregister(id)
    }
  })
  if (process.env.QA_SHOTS)
    pictures.forEach((src, i) => writeFileSync(process.env.QA_SHOTS + '/export-' + i + '.png', Buffer.from(src.split(',')[1], 'base64')))
  console.log('出图对照 PNG 长度', pictures.map((x) => x.length))
  assert.ok(pictures[0] === pictures[1], '镜头前的器材不应进入白模成片')
  assert.ok(pictures[1] !== pictures[2], '复制为道具后应当能入镜')
  assert.deepEqual(writes, [])
})
