import assert from 'node:assert/strict'
import { studio, write } from './shoot38-studio.mjs'
import { general } from './shoot38-set.mjs'
assert.ok(['v40', 'v41', 'v42'].includes(process.env.EXPO_DEMO))

export async function withTrackingSet(tag, run, { blank = false } = {}) {
  await studio(tag, async (h) => {
    const { page, ready, project, read, click, enter, ph, settle, shot } = h
    const { url, id } = await project(process.env.EXPO_DEMO.toUpperCase() + ' · ' + tag)
    console.log('isolated canvas', id)
    const doc = await page.evaluate(
      async ({ id, blank }) => {
        const { createScene } = await import('/src/shootpose/bridge.ts')
        const layout = await (await import('/scripts/shoot40-set.mjs')).trackingSet()
        if (blank)
          for (const o of layout.objects) {
            delete o.tracking
            if (o.animation) delete o.animation.tracking
          }
        const node = await createScene(id, '三镜约束验证', layout)()
        return node.data.document_id
      },
      { id, blank },
    )
    const address = url + '?rehearse=' + doc
    await page.goto(address)
    await ready()
    const scene = await read(doc)
    assert.equal(scene.scene.timeline.markers.length, 3)
    const primary = scene.scene.objects.find((o) => o.name === '主灯')
    const actor = scene.scene.objects.find((o) => o.model?.builtin === 'body_female@1')
    const camera = scene.scene.timeline.markers[0].camera_object_id
    const records = []
    async function probe(label, which = 'lamp') {
      await settle()
      const result = await page.evaluate(
        async ({ id, camera, actor }) => {
          const photo = !!document.querySelector('dialog.ph')
          const s = globalThis.probe38.s
          const ui = globalThis.edit38
          const objects = photo ? s.scene.objects : ui.shownObjects
          const { trackingOf, authoredObject } = await import(
            performance
              .getEntriesByType('resource')
              .find((e) => new URL(e.name).pathname === '/src/creative-scene/rig/tracking.ts')?.name ??
              '/src/creative-scene/rig/tracking.ts'
          )
          const { worldOf } = await import('/src/creative-scene/state/world.ts')
          const { camera: eye, relativeLens } = await import('/src/shootpose/frame.ts')
          const world = worldOf(objects)
          const item = objects.find((o) => o.id === id)
          const info = trackingOf(item)
          const target = info?.point
          const m = world(id)
          let direction
          if (target) {
            const p = target.clone().setFromMatrixPosition(m)
            const axis = p.clone().set(0, 0, -1).transformDirection(m)
            direction = axis.angleTo(target.clone().sub(p))
          }
          const cam = objects.find((o) => o.id === camera)
          let anchor, drift
          if (target && item === cam) {
            const c = eye(relativeLens(objects, cam))
            const p = target.clone().project(c)
            anchor = [(p.x + 1) / 2, (1 - p.y) / 2]
            const frame = document.querySelector('.ph-monitor .ph-film')?.getBoundingClientRect()
            const xy = cam.tracking.anchor ?? [0.5, 0.5]
            drift = Math.hypot(
              (xy[0] - anchor[0]) * (frame?.width || 800),
              (xy[1] - anchor[1]) * (frame?.height || 600),
            )
          }
          return {
            photo,
            marker: s.b.shot.frame,
            selection: photo ? s.current?.id : ui.ui.getState().selection.active,
            revision: s.b.doc.revision,
            past: ui.projected.past.length,
            serialized: item.tracking,
            rotation: item.transform.rotation,
            raw: authoredObject(item).transform,
            at: m.toArray().slice(12, 15),
            point: target?.toArray(),
            focus: info?.focus?.toArray(),
            depth: cam.camera.focus,
            hero: world(actor).toArray().slice(12, 15),
            direction,
            anchor,
            drift,
            error: info?.error,
          }
        },
        { id: which === 'lamp' ? primary.id : which === 'camera' ? camera : which, camera, actor: actor.id },
      )
      records.push({ label, ...result })
      console.log(
        label,
        JSON.stringify({
          mode: result.photo ? 'photo' : 'general',
          target: result.serialized?.target?.bone,
          angle: result.direction,
          anchor: result.anchor,
          drift: result.drift,
          past: result.past,
          err: result.error,
        }),
      )
      return result
    }
    const surface = page.locator('dialog.ph[open], .cc-scene-editor:not([inert])')
    async function field(name, value) {
      const el = surface.getByRole('textbox', { name, exact: true }).filter({ visible: true }).first()
      await el.fill(String(value))
      await el.press('Enter')
      await settle()
    }
    async function lighting() {
      await click('布光')
      await ph.locator('[aria-label="顶视图选择 灯 1"] circle').first().click()
      await ph.locator('.ct-panel').waitFor()
      await settle()
    }
    async function standard() {
      await general(h)
      await page.getByRole('tab', { name: '物体约束' }).click()
      await page.locator('.cc-scene-editor .ct-panel').waitFor()
      await settle()
    }
    async function back() {
      await enter()
      await ready()
      await settle()
    }
    const button = (name) =>
      surface.getByRole('button', { name, exact: true }).filter({ visible: true }).first()
    const act = async (name) => {
      await button(name).click()
      await settle()
    }
    const dragHandle = async (name, dx, dy, cancel = false) => {
      const b = await button(name).boundingBox()
      assert.ok(b, name)
      const x = b.x + b.width / 2,
        y = b.y + b.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 5 })
      if (cancel) await page.keyboard.press('Escape')
      await page.mouse.up()
      await settle()
    }
    try {
      await run({
        ...h,
        doc,
        old: scene,
        actor,
        primary,
        camera,
        probe,
        standard,
        back,
        field,
        lighting,
        button,
        act,
        dragHandle,
        address,
      })
      await shot('end')
    } finally {
      write(tag + '-checks', records)
    }
  })
}
export const diff = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]))
export const close = (a, b, eps = 0.0001) => assert.ok(diff(a, b) < eps, JSON.stringify({ a, b, eps }))
export const aim = (s) => {
  assert.equal(s.error, undefined)
  assert.ok(s.direction < 0.00005, 'off axis ' + s.direction)
}
export const framed = (s) => {
  assert.equal(s.error, undefined)
  assert.ok(s.drift < 2, 'anchor offset ' + s.drift)
}
