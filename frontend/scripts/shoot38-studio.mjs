// Observe the actual frame in the test browser without adding hooks to the shipped application.
import { testStudio } from './shoot34-harness.mjs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { demoURL } from '../src/shootdemo/entry.ts'
const version = process.env.EXPO_DEMO
const baseline = process.env.V38_BASELINE === '1'
assert.ok(baseline ? version === 'v37' : ['v38', 'v39', 'v40', 'v41', 'v42'].includes(version), '请明确选择隔离库')
const name = 'eurika-shoot-' + version + '-postgres'
assert.equal(
  execFileSync('docker', ['inspect', '-f', '{{index .Config.Labels "eurika.shootdemo"}}', name], {
    encoding: 'utf8',
  }).trim(),
  version,
)
assert.equal(
  execFileSync(
    'docker',
    ['exec', name, 'psql', '-d', 'eurika_' + version, '-U', 'postgres', '-Atc', 'select current_database()'],
    { encoding: 'utf8' },
  ).trim(),
  'eurika_' + version,
)
const instrument = async (page) => {
  await page.route(/\/src\/creative-scene\/SceneEditor\.tsx(\?|$)/, async (route) => {
    const response = await route.fetch()
    const src = await response.text()
    const marker = 'const photoBlocked ='
    assert.ok(src.includes(marker))
    await route.fulfill({
      response,
      body: src.replace(
        marker,
        'globalThis.edit38={ui,handle,projected,shownObjects,work,session};\n' + marker,
      ),
    })
  })
  await page.route(/\/src\/shootphoto\/SetView\.tsx(\?|$)/, async (route) => {
    const response = await route.fetch()
    const src = await response.text()
    const marker = 'const eye = camera(shot).position;'
    assert.ok(src.includes(marker))
    await route.fulfill({
      response,
      body: src.replace(
        marker,
        marker + '\n globalThis.probe38 = { s, c, free, w, h, surface, device, tool };',
      ),
    })
  })
}
export const range = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]))
export function write(name, data) {
  const dir = process.env.QA_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name + '.json'), JSON.stringify(data, null, 2))
}
export async function studio(name, run) {
  await testStudio(
    name,
    async (h) => {
      const { page, ph, click, btn, until, read, ready, enter, fresh } = h
      assert.equal(page.url().split('#')[0], demoURL(version))
      const records = []
      const settle = () =>
        page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
      const snap = async (tag = '') => {
        await settle()
        const state = await page.evaluate(async () => {
          const { s, c, free, w, h, surface } = globalThis.probe38
          const { atFrame } = await import('/src/creative-scene/rig/relations.ts')
          const { space, report } = await import('/src/creative-scene/rig/attachments.ts')
          const { b, world, focus, scene, view } = s
          const actor = scene.objects.find((o) => o.id === focus.id)
          const rig = view.rig
          const box = surface.current.getBoundingClientRect()
          const project = (pt) => {
            const v = pt.clone().project(c)
            return [box.left + ((1 + v.x) * box.width) / 2, box.top + ((1 - v.y) * box.height) / 2]
          }
          const objects = scene.objects
            .filter((o) => o.model || o.light || o.camera || o.name.startsWith('V38'))
            .map((o) => ({
              id: o.id,
              name: o.name,
              transform: o.transform,
              world: world(o.id).toArray(),
              camera: o.camera,
              light: o.light,
              link: atFrame(o.bone_links, b.shot.frame),
              pose: o.pose,
              visible: o.visible,
            }))
          const holds = []
          for (const o of scene.objects) {
            const k = atFrame(o.bone_links, b.shot.frame)
            if (!actor || !k || k.actor_id !== actor.id || !o.visible) continue
            rig.set(actor.pose ?? {})
            const ctx = space(rig.rig, world(actor.id), world(o.parent_id))
            for (const sock of [k.driver, ...(k.targets ?? [])].filter(Boolean)) {
              const r = report(ctx, sock, o.transform)
              holds.push({
                id: o.id,
                bone: r.bone,
                mm: 1000 * r.error,
                palm: r.palmGap == null ? null : 1000 * r.palmGap,
                point: r.socket.toArray(),
                xy: project(r.socket),
              })
            }
          }
          rig.set(actor?.pose ?? {})
          const points = {},
            xy = {},
            rot = {}
          if (actor)
            for (const bone of [
              'hips',
              'head',
              'chest',
              'neck',
              ...['left', 'right'].flatMap((x) =>
                ['Hand', 'Foot', 'UpperArm', 'LowerArm', 'UpperLeg', 'LowerLeg', 'Shoulder'].map(
                  (y) => x + y,
                ),
              ),
            ]) {
              const p = rig.point(bone).applyMatrix4(world(actor.id))
              points[bone] = p.toArray()
              rot[bone] = rig.rotation(bone).toArray()
              xy[bone] = project(p)
            }
          const controls = Object.fromEntries(
            [...document.querySelectorAll('.ph-stage [aria-label^=拖动]')].map((x) => {
              const r = x.getBoundingClientRect()
              return [x.getAttribute('aria-label').slice(2), [r.left + r.width / 2, r.top + r.height / 2]]
            }),
          )
          return {
            past: globalThis.edit38.projected.past?.length,
            future: globalThis.edit38.projected.future?.length,
            revision: b.doc.revision,
            marker: b.shot,
            tab: s.tab,
            picked: s.current?.id,
            handle: view.handle,
            actor: actor?.id,
            transform: actor?.transform,
            objects,
            holds,
            points,
            xy,
            rot,
            free,
            controls,
            w,
            h,
            cam: c.matrixWorld.toArray(),
            projection: c.projectionMatrix.toArray(),
            dirty: !!document.querySelector('dialog.ph .ph-top .ph-alert'),
            history: [...document.querySelectorAll('dialog.ph .ph-undo button')].map((x) => !x.disabled),
          }
        })
        if (tag) records.push({ tag, ...state })
        return state
      }
      const drag = async (from, delta, opt = {}) => {
        const { key, button = 'left', steps = 6, tag, hold = false } = opt
        const m = page.mouse
        if (key) await page.keyboard.down(key)
        await m.move(...from)
        await m.down({ button })
        if (tag) await snap(tag + ' down')
        for (let i = 1; i <= steps; i++) {
          await m.move(from[0] + (delta[0] * i) / steps, from[1] + (delta[1] * i) / steps)
          if (tag && (i === Math.ceil(steps / 2) || opt.continuous)) await snap(tag + ' move ' + i)
        }
        if (!hold) await m.up({ button })
        if (key) await page.keyboard.up(key)
        return snap(tag ? tag + ' up' : '')
      }
      const keys = async (seq) => {
        for (const k of seq.split(' ')) await page.keyboard.press(k)
        await settle()
      }
      const open = async (sword = true) => {
        const ids = await fresh('V38 ' + name)
        await enter()
        await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
        await ready()
        if (sword) {
          await click('姿态预设')
          await ph.getByLabel('同时套用摄影机').check()
          await ph.getByLabel('带入道具').check()
          await click('预览姿态 破阵前一刻')
          await btn('套用姿态').waitFor()
          await click('套用姿态')
          await click('拍摄分镜')
          await until(async () => (await read(ids.doc)).scene.timeline.markers[0])
          await ready()
        }
        if (version === 'v40' || version === 'v41' || version === 'v42') await click('人物属性')
        await click('摆姿')
        await click('聚焦人物')
        await ph.locator('[aria-label="拖动右手"]').first().waitFor()
        await settle()
        return ids
      }
      const visit = async (n) => {
        await ph.locator('.ph-categories button').filter({ hasText: '分镜' }).first().click()
        const el = ph.locator('.ph-strip button[aria-label^="查看"]').nth(n - 1)
        await el.click()
        await until(async () => (await el.getAttribute('aria-pressed')) === 'true')
        await ready()
        return snap('回读' + n)
      }
      const shoot = async (doc, n) => {
        await click('拍摄分镜')
        await until(async () => (await read(doc)).scene.timeline.markers[n - 1], '拍摄未落盘')
        await until(
          async () =>
            await page.evaluate((n) => globalThis.probe38.s.b.doc.scene.timeline.markers.length === n, n),
        )
        await ready()
        return snap('拍摄' + n)
      }
      try {
        await run({ ...h, open, drag, keys, snap, visit, shoot, baseline, settle, records })
      } finally {
        write(name, records)
      }
    },
    instrument,
  )
}
