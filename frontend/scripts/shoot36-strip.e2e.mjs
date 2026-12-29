// Read-only exercise for the eight-frame scene printed by shoot36-sample.
import { testStudio } from './shoot34-harness.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
import assert from 'node:assert/strict'

const url = process.argv[2]
if (
  process.env.EXPO_DEMO !== 'v36' ||
  !url?.startsWith(demoURL('v36') + '#/creative/canvases/') ||
  !url.includes('?rehearse=')
)
  throw Error('请传入 V36 八镜试灯链接')
await testStudio('八镜灯光、缓存与试装隔离', async ({ page, ph, ready, shot, click, errors, read }) => {
  await page.route('**/commands', (route) => {
    errors.push('禁止改动试拍场景')
    return route.abort()
  })
  page.on('console', (msg) => {
    if (/validation error|error while parsing|exceed.*limit|shader error/i.test(msg.text()))
      errors.push(msg.text().slice(0, 170))
  })
  await page.goto(url)
  await ready()
  const doc = url.split('?rehearse=')[1]
  const initial = await read(doc)
  const m = initial.scene.timeline.markers
  assert.equal(m.length, 8)
  assert.equal(new Set(m.map((o) => o.camera_object_id)).size, 1)
  const lights = initial.scene.objects.filter((o) => o.light)
  assert.equal(lights.length, 1)
  const film = ph.locator('canvas[data-live]')
  const device = await film.elementHandle()
  const row = ph.locator('.ph-strip>button')
  const inspect = () =>
    ph
      .locator('.ph-proof canvas')
      .evaluateAll((nodes) =>
        nodes.map((c) =>
          c.dataset.ready === 'true'
            ? +c.getContext('2d').getImageData(Math.floor(0.12 * c.width), Math.floor(0.3 * c.height), 1, 1)
                .data[0]
            : c.title || '-',
        ),
      )
  const start = Date.now()
  await page.waitForFunction(
    () => document.querySelectorAll('.ph-proof canvas[data-ready=true]').length === 8,
    null,
    { timeout: 70000 },
  )
  const values = await inspect()
  console.log('缩略图就绪 ms', Date.now() - start, values)
  for (const i of [2, 4, 6]) assert.ok(values[i + 1] < values[i] * 0.7)
  await shot('strip')
  const ids = ['bare', 'reflector', 'octa', 'octa', 'dish', 'dish', 'nova_box', 'nova_box']
  for (const i of [1, 2, 3, 4, 5, 6, 7, 0]) {
    await row.nth(i).click()
    await page.waitForFunction(
      (n) => document.querySelectorAll('.ph-strip>button')[n].getAttribute('aria-pressed') === 'true',
      i,
    )
    await ready()
    await ph.locator('[data-fixture="' + ids[i] + '"]').waitFor()
    if ([3, 5, 7].includes(i))
      await ph
        .getByRole('group', { name: '蜂巢栅格' })
        .getByRole('button', { name: { 3: '40°', 5: '25°', 7: '配套' }[i], pressed: true })
        .waitFor()
    assert.equal(await film.evaluate((c, b) => c === b, device), true)
    assert.deepEqual(await inspect(), values)
    if (i === 3) await shot('octa-grid')
  }
  await click('红色片')
  await ready()
  assert.deepEqual(await inspect(), values)
  await shot('test-red')
  await click('对比')
  const pair = ph.locator('.ph-light-compare')
  assert.equal(await pair.getByRole('combobox', { name: '对比来源' }).inputValue(), m[0].id)
  const photos = pair.locator('.v8-frame img')
  await photos.nth(1).waitFor({ timeout: 60000 })
  await photos.first().waitFor({ timeout: 60000 })
  const rgb = await photos.evaluateAll(async (images) =>
    Promise.all(
      images.map(async (image) => {
        await image.decode()
        const c = document.createElement('canvas'),
          g = c.getContext('2d')
        c.width = c.height = 128
        g.drawImage(image, 0, 0, 128, 128)
        return [...g.getImageData(44, 53, 1, 1).data].slice(0, 3)
      }),
    ),
  )
  console.log('原镜与未拍红片', rgb)
  assert.ok(rgb[1][0] > 2 * rgb[1][1] && rgb[0][1] > rgb[1][1] + 30)
  await shot('red-compare')
  await click('关闭对比')
  await page.keyboard.press('Control+z')
  await ready()
  assert.deepEqual(await inspect(), values)
  await click('助手')
  await page.locator('.cc-agent-panel .ph-context').getByText('主灯', { exact: false }).first().waitFor()
  assert.equal((await read(doc)).revision, initial.revision)
})
