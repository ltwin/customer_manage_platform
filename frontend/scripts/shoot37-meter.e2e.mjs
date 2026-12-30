import { testStudio } from './shoot34-harness.mjs'
import { strict as assert } from 'node:assert'
if (!['v37', 'v38', 'v39'].includes(process.env.EXPO_DEMO)) throw Error('只使用 V37、V38 或 V39 演示')
await testStudio('同一受光点测量与反推', async ({ fresh, ph, ready, page, click, shot, until, writes }) => {
  await fresh('V37 现场测光', true)
  await page.locator('.ph-startup').getByText('放置摄影棚', { exact: true }).click()
  await ready()
  const count = writes.length
  await click('测光表')
  const read = () => ph.getByLabel('综合测光').innerText()
  const position = ph.getByLabel('测光位置')
  const first = await read()
  assert.match(first, /f\//)
  await shot('meter')
  await position.selectOption('knees')
  assert.notEqual(first, await read())
  await position.selectOption('head')
  assert.equal(first, await read())
  await click('在影棚取点')
  const stage = ph.locator('.ph-stageview')
  const bounds = await stage.boundingBox()
  await stage.click({ position: { x: bounds.width * 0.5, y: bounds.height * 0.79 } })
  await until(async () => (await position.inputValue()) === 'custom', '影棚取点')
  await shot('pin')
  await position.selectOption('head')
  const mode = ph.getByLabel('画面检查')
  for (const name of ['color', 'warning', 'spot']) {
    await mode.selectOption(name)
    const scope = ph.locator('.ex-scope[data-mode=' + name + '] canvas')
    await scope.waitFor({ timeout: 30000 })
    if (name === 'spot') {
      await scope.click({ position: { x: 6, y: 11 } })
      assert.match(await ph.locator('.ex-scope span').innerText(), /^RGB /)
    } else if (name === 'color')
      assert.ok(
        await scope.evaluate((c) =>
          c
            .getContext('2d')
            .getImageData(0, 0, c.width, c.height)
            .data.some((v) => v > 100),
        ),
      )
    await shot(name)
  }
  await mode.selectOption('normal')
  assert.equal(count, writes.length)
  await ph
    .locator('[aria-label="顶视图选择 灯 1"]')
    .count()
    .then((n) => assert.equal(n, 0))
  await ph.locator('.ex-lamp').first().click()
  const solve = ph.locator('.ex-fit')
  if (await solve.isDisabled()) await click('闪光减少三分之一档')
  const target = await solve.innerText()
  assert.match(target, /匹配 f/)
  await solve.click()
  await ready()
  await until(async () => (await solve.innerText()).includes('已匹配'))
  const after = await read()
  console.log('meter', first, target, after)
  await shot('corrected')
  await page.keyboard.press('Control+z')
  await until(async () => (await solve.innerText()).includes('匹配 f'))
  await ph.getByLabel('取景快门').selectOption({ label: '1/500' })
  await ph.getByText('快门超过普通同步 1/200 秒', { exact: true }).waitFor()
  assert.equal(await solve.count(), 0)
})
