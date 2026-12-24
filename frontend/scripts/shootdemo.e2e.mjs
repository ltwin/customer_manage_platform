// Local isolated V8 only. No messages are sent to a model in this test.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(45000)
const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
const title = 'V8 E2E ' + Date.now()
const thumbs = page.locator('.v8-thumb')
const saved = () => page.locator('.v8-editor header [role=status]').filter({ hasText: '已保存' }).waitFor()
try {
  await page.goto('http://127.0.0.1:8788/v8.html')
  await click('V8 · 项目')
  await page.locator('.v8-pop input[type=checkbox]').check()
  await page.getByPlaceholder('新项目名称').fill(title)
  await click('新建')
  await page.getByText(title, { exact: true }).first().waitFor()
  await page.locator('.v8-card').dblclick()
  await page.locator('.sp-mosaic').waitFor()
  assert.equal(await page.locator('.sp-art').count(), 6)
  await page.locator('.sp-art').first().click()
  await page.getByLabel('参考批注').fill('仅借用提灯的手势')
  await click('关闭')
  await page.getByRole('checkbox', { name: '铜灯' }).check()
  await saved()
  await click('分镜板')
  await page.locator('.sp-shot-cover').nth(1).click()
  await page.locator('.v8-stage img').waitFor()
  await click('采用此版')
  await saved()
  await click('进入 3D 调整')
  const scene = page.locator('.cc-scene-editor')
  await scene.locator('.cc-scene-row-name').filter({ hasText: '风中回望' }).click()
  await scene.getByText('第 30 帧', { exact: true }).first().waitFor()
  const height = scene.locator('input[value="1.18"]').first()
  await height.dblclick()
  await height.fill('0.94')
  await height.press('Enter')
  await page.waitForTimeout(900)
  await click('返回策划')
  await page.locator('.v8-compare img').nth(1).waitFor()
  const compare = await page.locator('.v8-stage').innerText()
  assert.match(compare, /1\.18 m/)
  assert.match(compare, /0\.94 m/)
  await click('采用新版')
  await saved()
  await click('试两个机位')
  await thumbs.nth(4).waitFor()
  await saved()
  assert.equal(await thumbs.count(), 5)
  assert.doesNotMatch(await thumbs.nth(1).innerText(), /来源已更新/)
  await thumbs.nth(1).click()
  await click('锁定本镜策划')
  await saved()
  await click('编辑动作口令')
  await page.getByLabel('动作口令', { exact: true }).fill('听见铃声，先抬眼。')
  await click('完成动作口令')
  await saved()
  await click('现场单')
  await click('标为已拍')
  await click('下移')
  await saved()
  await page.reload()
  await click('打开策划')
  await click('创意与准备')
  assert.equal(await page.getByRole('checkbox', { name: '铜灯' }).isChecked(), true)
  await page.locator('.sp-art').first().click()
  assert.equal(await page.getByLabel('参考批注').inputValue(), '仅借用提灯的手势')
  await click('关闭')
  await click('分镜板')
  await page.locator('.sp-shot-cover').nth(1).click()
  await page.locator('.v8-inspector').waitFor()
  assert.equal(await page.getByRole('button', { name: '编辑动作口令' }).innerText(), '听见铃声，先抬眼。')
  assert.match(await thumbs.nth(1).innerText(), /已锁定/)
  assert.equal(await thumbs.count(), 5)
  await click('现场单')
  assert.match(await page.locator('.v8-field article').nth(1).innerText(), /已拍/)
  await click('给出镜者看')
  assert.doesNotMatch(await page.locator('.v8-field').innerText(), /补拍|半合成|反光板/)
  assert.deepEqual(errors, [])
  console.log('PASS · native scene, adoption, camera variants, protected edits, on-set order and reload')
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(-480))
  throw error
} finally {
  // Archive only the temporary project created above, even if a check fails.
  await page
    .evaluate(async (title) => {
      const { read, send, currentAccount } = await import('/src/creative-canvas/editor/api.ts')
      const p = (await read('/projects')).items.find((p) => p.name === title)
      if (!p) return
      const id = crypto.randomUUID()
      await send(
        currentAccount(),
        '/projects/' + p.id + '/archive',
        JSON.stringify({
          operation_id: id,
          client_created_at: new Date().toISOString(),
          payload: { expected_revision: p.revision },
        }),
        id,
      )
    }, title)
    .finally(() => browser.close())
}
