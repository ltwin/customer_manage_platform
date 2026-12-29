// Reuse the existing local seed. No agent, search, or image generation.
import { chromium } from 'playwright'
import { seed } from './shoot31-sample.mjs'
import { demoURL } from '../src/shootdemo/entry.ts'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.route('**/api/**', (r) =>
    r.request().method() === 'POST' && /\/(runs|executions|generations|search)(\/|$)/.test(r.request().url())
      ? r.abort()
      : r.continue(),
  )
  const id = await seed(page, process.argv[2], 'v32')
  console.log(demoURL('v32') + '#/creative/canvases/' + id + '?review=1')
} finally {
  await browser.close()
}
