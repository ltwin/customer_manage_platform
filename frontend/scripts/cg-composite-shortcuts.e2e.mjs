// From frontend: node scripts/cg-composite-shortcuts.e2e.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { openDemo } from './cg-demo-browser.mjs'

test('合成工作台在画布、机位匹配和场景之间交还快捷键', async (t) => {
  const page = await openDemo(t)
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const press = (key) => page.keyboard.press(key)
  const scene = page.locator('.cc-scene-editor')
  const tool = page.locator('.cc-image-toolrail [aria-pressed="true"]')
  const x = scene.locator('.cc-scene-props input[type=number]').first()
  const transform = async (key, mode) => {
    await press(key)
    await scene.getByText(new RegExp('^' + mode + ' .*锁轴')).waitFor({ timeout: 3000 })
  }

  await page.locator('.vf-start-main input[type=file]').setInputFiles('public/cg-demo-assets/base-plate.jpg')
  await click('3D 摆位')
  await scene.getByRole('button', { name: '应用到场景' }).waitFor()
  await press('g')
  assert.equal(await tool.getAttribute('aria-label'), '移动图层')
  await click('应用到场景')
  const initial = Number(await x.inputValue())
  await transform('g', '移动')
  for (const key of ['x', '1', 'Enter']) await press(key)
  await scene.locator('button[aria-label="撤销"]:enabled').waitFor()
  assert.ok(Math.abs(Number(await x.inputValue()) - initial - 1) < 0.002)
  await press('ControlOrMeta+z')
  await scene.locator('button[aria-label="重做"]:enabled').waitFor()
  // The history stack can emit before the restored document reaches the inspector.
  await page.waitForFunction(
    (value) => document.querySelector('.cc-scene-props input[type=number]')?.valueAsNumber === value,
    initial,
    { timeout: 3000 },
  )
  assert.equal(Number(await x.inputValue()), initial)

  await click('点选落地')
  await click('取消')
  await transform('r', '旋转')
  await press('Escape')
  await click('匹配照片')
  await press('Escape')
  await transform('s', '缩放')
  await press('Escape')
  const search = scene.getByRole('searchbox', { name: '搜索物件' })
  await search.pressSequentially('grs')
  assert.equal(await search.inputValue(), 'grs')
  await click('2D 合成')
  assert.equal(await tool.getAttribute('aria-label'), '移动图层')
  await press('g')
  await page.locator('.cc-image-toolrail [aria-label="油漆桶"][aria-pressed="true"]').waitFor()
})
