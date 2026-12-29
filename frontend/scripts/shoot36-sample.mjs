import { chromium } from 'playwright'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'

const entry = demoURL('v36')
const dual = process.env.DUET === '1'
const name = process.argv[2] || (dual ? 'V36 · 双色轮廓光' : 'V36 · 同光位试灯')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  await page.route('**/api/**', (route) => {
    const r = route.request()
    if (
      r.method() === 'POST' &&
      /\/(runs|executions|generations|social|search)(\/|$)/.test(new URL(r.url()).pathname)
    )
      return route.abort()
    return route.continue()
  })
  await page.goto(entry)
  await page.locator('.cc-canvas-controls,.bk-launch,.bk').first().waitFor()
  const { blank, sample, created } = await page.evaluate(
    async ({ name, entry, dual }) => {
      if (location.origin + location.pathname !== entry) throw Error('使用独立 V36 入口')
      const { create, fetchCanvas, projectList } = await import('/src/shootexpo/data.ts')
      const { lightingTest, plates, duet } = await import('/src/shootphoto/lightingTest.ts')
      const { createScene } = await import('/src/shootpose/bridge.ts')
      const { newMarkerID } = await import('/src/creative-scene/ids.ts')
      const { temporary } = await import('/src/shootphoto/grounds.ts')
      const existing = await projectList()
      const previous = existing.find((p) => p.name === name && !p.archived)
      const prefix = entry + '#/creative/canvases/'
      const empty = 'V36 · 从零搭棚'
      const blank =
        prefix +
        (existing.find((p) => p.name === empty && !p.archived)?.default_canvas_id ?? (await create(empty)))
      const id = previous?.default_canvas_id ?? (await create(name))
      let doc = (await fetchCanvas(id)).nodes.find((n) => n.metadata.type_key === 'core.scene')?.data
        .document_id
      // Never replace, amend or re-seed a project the photographer has already edited.
      if (previous && !doc) throw Error('同名项目已存在且无场景，请另取试拍名称')
      if (!previous) {
        const { actor, background, camera, lamp, rim, ev } = await lightingTest()
        const names = dual
          ? [
              '条形轮廓',
              '轮廓加栅格',
              '琥珀轮廓',
              '青色轮廓',
              '红色轮廓',
              '蓝色轮廓',
              '青主光 · 暖边',
              '暖主光 · 青边',
            ]
          : [
              '裸灯头',
              '标准罩',
              '八角柔光箱',
              '八角 · 40° 栅格',
              '雷达罩',
              '雷达罩 · 25°',
              'NOVA · 柔光',
              'NOVA · 栅格',
            ]
        const markers = names.map((name, i) => ({
          id: newMarkerID(),
          frame: i * 24,
          camera_object_id: camera.id,
          name,
        }))
        lamp.animation = {
          'light.fixture': {
            keys: (dual ? duet : plates).map(([, value], i) => ({
              frame: i * 24,
              value,
              interp: 'constant',
            })),
          },
        }
        if (dual) {
          lamp.light.fixture = duet[0][1]
          rim.animation = {
            'light.fixture': {
              keys: duet.map(([, , value], i) => ({ frame: i * 24, value, interp: 'constant' })),
            },
          }
        }
        const layout = {
          objects: [background, actor, lamp, ...(dual ? [rim] : []), camera].map((o, i) => ({
            ...o,
            order: i + 1,
          })),
          markers,
          cameraID: camera.id,
          environment: {
            sky: { kind: 'color', color: '#000000' },
            ambient: { color: '#ffffff', intensity: 0 },
            fog: null,
          },
          render: { ...temporary().scene.render, exposure_ev: ev },
        }
        doc = (await createScene(id, dual ? '双色轮廓光' : '同光位 · 八次试灯', layout)()).data.document_id
      }
      return { blank, sample: prefix + id + '?rehearse=' + doc, created: !previous }
    },
    { name, entry, dual },
  )
  assert.ok(sample.startsWith(entry + '#/creative/canvases/'))
  console.log(created ? '新建' : '沿用', name)
  console.log(blank)
  console.log(sample)
} finally {
  await browser.close()
}
