// Model selection goes through the real Agent API and gateway. Every protocol
// terminates in browser_test.go, including fallback and image inputs.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from './cg-assistant-host.mjs'

const routes = {
  'claude-opus-5-5': ['anthropic_messages', 'fourrouter'],
  'claude-sonnet-5-5': ['anthropic_messages', 'fourrouter'],
  'deepseek-flash-thinking': ['openai_compatible', 'deepseek'],
  'gemini-4-hydrogen': ['google_gemini', 'aicodewith'],
  'gemini-4-neon': ['google_gemini', 'aicodewith'],
  'gpt-6.1-sol': ['openai_responses', 'krill-ai'],
  'gpt-6.2-astra': ['openai_responses', 'krill-ai'],
  'gpt-6.2-sol': ['openai_responses', 'krill-ai'],
  'gpt-6.3-astra': ['openai_responses', 'krill-ai'],
}
const efforts = { low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }

test('原型助手的主线模型选择、思考强度、工具与图像输入', { timeout: 180000 }, async (t) => {
  let stage = 0,
    title = '',
    deny = false
  const { page, calls } = await fixture(
    t,
    () => {
      if (deny) {
        deny = false
        return { deny: true }
      }
      stage++
      if (stage === 1) return { calls: [{ name: 'read_workspace', args: {} }] }
      if (stage === 2) return { calls: [{ name: 'view_artwork', args: { source: 'canvas', reason: '核对画幅' } }] }
      return { text: title }
    },
    { routing: true },
  )
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const panel = page.getByRole('complementary', { name: '创作助手' })
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
  const picker = (label) => panel.getByRole('combobox', { name: label, exact: true })
  const menu = (label) => page.getByRole('listbox', { name: label, exact: true })
  await click('空白画布')
  const loaded = page.waitForResponse((res) => res.ok() && res.url().endsWith('/assistant/creative/agent/catalog'))
  await click('切换助手面板')
  const { models } = await (await loaded).json()
  assert.deepEqual(models.map((m) => m.model_key).sort(), Object.keys(routes).sort())
  assert.ok(models.every((m) => m.available && m.capability.image_input))
  const first = models.find((m) => m.available)
  const modelPicker = picker('模型')
  await modelPicker.waitFor()
  await modelPicker.click()
  const dropdown = menu('模型')
  assert.deepEqual(
    await dropdown.locator('.cc-picker-label').allTextContents(),
    models.map((m) => m.display_name),
  )
  assert.equal(await dropdown.locator('[aria-selected=true] .cc-picker-label').textContent(), first.display_name)
  // Streaming scrolls the history pane independently of the anchored input.
  await panel.getByRole('log').dispatchEvent('scroll')
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.ok(await dropdown.isVisible(), '对话内容滚动时应保持模型列表展开')
  await panel.locator('.cc-agent-compose').dispatchEvent('scroll')
  await dropdown.waitFor({ state: 'hidden' })
  const answer = panel.getByRole('textbox', { name: '创作问题' })
  let selectedEffort
  await page.getByText('2D 图像 · 1 个图层', { exact: true }).waitFor()
  for (const [index, m] of models.entries()) {
    await t.test(m.display_name, async () => {
      const [protocol, vendor] = routes[m.model_key]
      stage = 0
      title = '完成第 ' + (index + 1) + ' 次画幅核对'
      const start = calls.length
      await modelPicker.click()
      await dropdown.getByText(m.display_name, { exact: true }).click()
      const strength = picker('思考强度')
      await strength.click()
      const allowed = m.capability.reasoning_efforts
      const levels = menu('思考强度')
      assert.deepEqual(
        await levels.locator('.cc-picker-label').allTextContents(),
        allowed.map((key) => efforts[key]),
      )
      const expected = allowed.includes(selectedEffort) ? selectedEffort : m.default_reasoning_effort
      assert.equal(await levels.locator('[aria-selected=true] .cc-picker-label').textContent(), efforts[expected])
      const mode = allowed.at(-1)
      await levels.getByText(efforts[mode], { exact: true }).click()
      selectedEffort = mode
      const label = modelPicker.locator('.cc-picker-value')
      assert.equal(await label.textContent(), m.display_name)
      assert.ok(await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), '模型名不应截断')
      await answer.fill('确认当前画布的尺寸')
      assert.equal(calls.length, start)
      deny = m.model_key === 'gpt-6.2-sol' || m.model_key === 'claude-sonnet-5-5'
      const fallback = deny
      await click('发送', panel)
      if (index === 0) {
        await page.getByRole('alertdialog').filter({ hasText: '备用服务商' }).waitFor()
        await click('同意并发送')
      }
      await panel.getByText('共享2D 画布预览', { exact: true }).waitFor()
      assert.ok(calls.slice(start).every((req) => req.images === 0))
      await click('同意发送这张预览', panel)
      await panel.getByText(title, { exact: true }).waitFor()
      const sent = calls.slice(start)
      assert.equal(sent.length, fallback ? 4 : 3)
      assert.ok(
        sent.every(
          (req) =>
            req.protocol === protocol &&
            req.model === m.model_key &&
            req.effort === mode &&
            req.tools.includes('read_workspace'),
        ),
        JSON.stringify(sent.map(({ protocol, model, effort }) => ({ protocol, model, effort }))),
      )
      assert.equal(sent[0].vendor, vendor)
      if (fallback) assert.equal(sent[1].vendor, 'aicodewith')
      assert.equal(sent.at(-1).images, 1)
    })
  }
  assert.deepEqual(errors, [])
})
