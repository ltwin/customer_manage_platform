// Only launched by docs/prototypes/creative-workspace/v17/verify.mjs.
// Same app, disposable authenticated API and local provider fixtures.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { join } from 'node:path'

const qa = process.env.SHOOT_PREVIEWS
assert.ok(qa && (await fetch('http://127.0.0.1:18817/healthz')).ok, '请通过 V17 verify.mjs 运行')
const origin = 'http://127.0.0.1:8797',
  entry = origin + '/v17.html'
const browser = await chromium.launch(
  process.env.SHOOT_METAL === '1'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const context = await browser.newContext({ viewport: { width: 1440, height: 940 } })
const page = await context.newPage()
page.setDefaultTimeout(16000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('response', (r) => {
  if (r.status() >= 400 && !r.url().includes('agent-connections') && !r.url().includes('refresh'))
    console.log(r.status(), new URL(r.url()).pathname)
})
await page.addInitScript(() => localStorage.setItem('creative-scene:first-run-seen', '1'))
await context.route('**/api/**', async (r) => {
  const u = new URL(r.request().url())
  if (!u.pathname.startsWith('/api/')) return r.continue()
  if (u.origin !== origin) {
    errors.push('禁止外部调用 ' + u.pathname)
    return r.abort()
  }
  u.port = '18817'
  return r.continue({ url: u.href })
})
const btn = (name, root = page) => root.getByRole('button', { name, exact: true }).first()
const shot = (i) => page.locator('.sp-shot').nth(i)
const text = async (selector) => (await page.locator(selector).first().innerText()).trim()

await page.goto(entry)
await page.waitForSelector('.sp-desk')
await page.waitForSelector('.sp-summary')
assert.ok((await text('.sp-summary')).includes('镜数'), '摘要条应包含镜数')
assert.equal(await page.locator('.sp-shot').count(), 0, '新计划应从空计划表开始')

// 1. 一句话起草
await page.fill('#sp-draft-line', '黄昏海堤，回头望向镜头，留出远处的海')
await btn('开始起草').click()
await page.waitForSelector('.sp-shot')
assert.equal(await page.locator('.sp-shot').count(), 1)
assert.match(await shot(0).locator('textarea[aria-label="动作口令"]').inputValue(), /黄昏海堤/)
await page.screenshot({ path: join(qa, 'desk-draft.jpg'), type: 'jpeg', quality: 82 })

// 2. 添加第二镜并就地编辑
await btn('添加镜头').click()
await page.waitForFunction(() => document.querySelectorAll('.sp-shot').length === 2)
await shot(1).locator('input[aria-label="镜头名"]').fill('半身回望')
await shot(1).locator('textarea[aria-label="动作口令"]').fill('肩膀斜向一侧，听到口令再回头。')
await shot(1).locator('input[aria-label="预估时长（分钟）"]').fill('15')
await shot(1).locator('input[aria-label="用光"]').fill('侧逆光，正面白板补光')
await shot(0).locator('.sp-shot__priority').getByRole('button', { name: '必拍', exact: true }).click()
await shot(0).locator('.sp-shot__status').getByRole('button', { name: '已拍', exact: true }).click()
await page.waitForFunction(() => document.querySelector('.sp-summary')?.textContent?.includes('1 / 1'))

// 3. 三种顺序与拖动
await page.getByRole('group', { name: '计划顺序' }).getByRole('button', { name: '现场', exact: true }).click()
await page.waitForFunction(() => location.hash.includes('order=field'))
await page.screenshot({ path: join(qa, 'desk.jpg'), type: 'jpeg', quality: 82 })
await page.getByRole('group', { name: '计划顺序' }).getByRole('button', { name: '叙事', exact: true }).click()

// 4. 预演室
await shot(1).getByRole('button', { name: '预演', exact: true }).click()
await page.waitForSelector('.sp-previs')
assert.ok((await text('.sp-previs__rail-head')).includes('预演室'))
assert.ok((await text('.sp-stage__side')).includes('单镜安排'))
assert.equal(await page.locator('.sp-stage__name').inputValue(), '半身回望')
await page.screenshot({ path: join(qa, 'previs.jpg'), type: 'jpeg', quality: 82 })
await btn('策划台').click()
await page.waitForSelector('.sp-desk')

// 5. 现场单
await btn('打开现场单').click()
await page.waitForSelector('.sp-field')
assert.ok((await text('.sp-field__progress')).includes('已拍 1 / 2'))
assert.ok((await text('.sp-field__cue')).includes('回头') || (await text('.sp-field__cue')).includes('肩膀'))
await page.screenshot({ path: join(qa, 'field.jpg'), type: 'jpeg', quality: 82 })
// 现场单切换状态
await page.locator('.sp-field__actions .sp-seg').getByRole('button', { name: '已拍', exact: true }).click()
await page.waitForFunction(() => document.querySelector('.sp-field__progress')?.textContent?.includes('已拍 2 / 2'))

// 6. 出镜者视图：做不到
await btn('给出镜者看').click()
await page.waitForSelector('.sp-performer')
assert.ok((await text('.sp-performer__cue')).length > 2)
await page.screenshot({ path: join(qa, 'performer.jpg'), type: 'jpeg', quality: 82 })
await btn('做不到').click()
await page.fill('#sp-performer-why', '这个动作膝盖会疼')
await btn('告诉摄影师').click()
await page.waitForSelector('.sp-field__unable')
assert.ok((await text('.sp-field__unable')).includes('膝盖'))
await page.setViewportSize({ width: 375, height: 812 })
await page.waitForTimeout(150)
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(overflow <= 1, '出镜者视图窄屏不应横向溢出：' + overflow)
await page.screenshot({ path: join(qa, 'performer-mobile.jpg'), type: 'jpeg', quality: 82 })
await page.setViewportSize({ width: 1440, height: 940 })
await btn('回到摄影师视图').click()
await page.waitForSelector('.sp-field__card')
assert.ok((await text('.sp-field__unable')).includes('膝盖'))

// 7. 打印样式
await page.emulateMedia({ media: 'print' })
const printVisible = await page.evaluate(() => {
  const el = document.querySelector('.sp-print')
  return !!el && getComputedStyle(el).display !== 'none'
})
assert.ok(printVisible, '打印时现场单应显示打印版式')
assert.ok((await text('.sp-print')).includes('现场单'))
await page.emulateMedia({ media: 'screen' })

// 8. 视觉断言：token 来自设计语言，没有绿色强调色
await btn('策划台').click()
await page.waitForSelector('.sp-desk')
const visual = await page.evaluate(() => {
  const root = document.querySelector('.sp-workspace')
  const primary = document.querySelector('.sp-btn--primary')
  const card = document.querySelector('.sp-shot')
  const pic = document.querySelector('.sp-shot__pic')
  const cs = (el) => (el ? getComputedStyle(el) : null)
  const style = cs(root)
  return {
    bg: style?.backgroundColor,
    fg: style?.color,
    font: style?.fontFamily,
    primaryBg: cs(primary)?.backgroundColor,
    primaryFg: cs(primary)?.color,
    cardBg: cs(card)?.backgroundColor,
    picRatio: cs(pic)?.aspectRatio,
    green: [...document.querySelectorAll('*')].some((el) => {
      const s = getComputedStyle(el)
      return s.backgroundColor === 'rgb(20, 102, 87)' || s.color === 'rgb(20, 102, 87)'
    }),
  }
})
assert.equal(visual.bg, 'rgb(18, 18, 20)', '工作台底色应为 v6 近黑中性 #121214')
assert.equal(visual.primaryBg, 'rgb(243, 243, 245)', '主操作应为白色 --primary')
assert.equal(visual.primaryFg, 'rgb(20, 20, 22)', '主操作文字应为 --on-primary')
assert.equal(visual.green, false, '不应出现 V16 绿色强调色 #146657')
assert.match(visual.font, /PingFang|Hiragino|system-ui|Inter/, '字体应来自 --font-body')
assert.ok(visual.picRatio && visual.picRatio !== 'auto', '画面应按比例渲染')
assert.equal(errors.length, 0, '页面错误：' + errors.join('; '))

// 9. 现场单纸面断言
await btn('打开现场单').click()
await page.waitForSelector('.sp-field')
const paper = await page.evaluate(() => {
  const root = document.querySelector('.sp-paper')
  const s = getComputedStyle(root)
  return { bg: s.backgroundColor, fg: s.color, card: getComputedStyle(document.querySelector('.sp-field__facts')).backgroundColor }
})
assert.notEqual(paper.bg, 'rgb(18, 18, 20)', '现场单应为浅色暗房阅读面')
assert.equal(paper.card, 'rgb(255, 255, 255)', '现场单卡片应为白色表面')

// 10. 窄屏现场单
await page.setViewportSize({ width: 375, height: 812 })
await page.waitForTimeout(150)
const fieldOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
assert.ok(fieldOverflow <= 1, '现场单窄屏不应横向溢出：' + fieldOverflow)
await page.screenshot({ path: join(qa, 'field-mobile.jpg'), type: 'jpeg', quality: 82 })

await browser.close()
console.log('V17 e2e 通过')
