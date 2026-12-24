// One-time migration for an old V11 installation. No startup seeding. Use
// the normal revision-checked, atomic library operation, never a database
// delete. A separately saved copy, edited asset, duplicate or star stays put.
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { studies } from './studies.ts'
import { readBuiltin, poseCard } from '../../src/shootpose/builtin.ts'

const key = execFileSync(
  'docker',
  ['inspect', '--format', '{{.Id}} {{index .Config.Labels "eurika.shootdemo"}}', 'eurika-shoot-v11-postgres'],
  { encoding: 'utf8' },
).trim()
if (!/^[a-f0-9]{64} v11$/.test(key)) throw Error('仅允许 V11 演示库')
const local = (prefix) =>
  new URL('../../../var/v11/' + prefix + '-' + key.split(' ')[0] + '.json', import.meta.url)
const receipt = local('poses-2')
const destination = local('retired-poses')
if (!existsSync(receipt) || existsSync(destination)) {
  console.log('没有待迁移的旧版导入批次。')
  process.exit(0)
}
const legacy = JSON.parse(readFileSync(receipt, 'utf8'))
if (legacy.total !== 55) throw Error('不认识的演示批次')
const cutoff = statSync(receipt).mtimeMs
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
try {
  const page = await browser.newPage()
  await page.route(/\/(runs|executions)(\/|\?|$)/, (r) => r.abort())
  await page.goto('http://127.0.0.1:8791/v11.html')
  await page.locator('.pr-desk').waitFor()
  const { assets, group, tags, retention } = await page.evaluate(async () => {
    const { read } = await import('/src/creative-canvas/editor/api.ts')
    const { getPose } = await import('/src/shootpose/assets.ts')
    const group = (await read('/asset-groups')).items.find((g) => g.name === 'Cosplay' && !g.parent_id)
    if (!group) throw Error('未找到旧样例分组')
    const tags = (await read('/tags')).items.map((t) => [t.id, t.name])
    const retention = (await read('/library-settings')).retention_days
    const assets = []
    let cursor = ''
    do {
      const list = await read(
        '/assets?kind=pose&group_id=' +
          encodeURIComponent(group.id) +
          '&limit=100&cursor=' +
          encodeURIComponent(cursor),
      )
      for (const a of list.items) {
        if (a.is_favorite || a.rating != null || a.unavailable || a.deleted_at || a.group_ids.length !== 1)
          continue
        const detail = await read('/assets/' + encodeURIComponent(a.id))
        if (detail.revision !== a.revision || detail.pose?.rig_kind !== 'humanoid') continue
        assets.push({ item: detail, base: await getPose(detail) })
      }
      cursor = list.next_cursor
    } while (cursor)
    return { assets, tags, group: group.id, retention }
  })
  const names = new Map(tags)
  const checked = []
  for (const [i, s] of studies.entries()) {
    const candidates = assets.filter(
      (a) => a.item.title === s.title && Date.parse(a.item.created_at) <= cutoff,
    )
    if (candidates.length !== 1) continue
    const [{ item: a, base }] = candidates
    if (a.revision !== a.content.sequence || !(a.revision === '1' || (i < 8 && a.revision === '2'))) continue
    const current = readBuiltin(poseCard(s.id).builtin)
    const expected = ['Cosplay', ...s.tags.split(' ')].sort()
    const original = { ...current.asset, source: { builtin_model_id: current.guide.body } }
    const checks = {
      group: a.group_ids[0] === group,
      description: base.description === current.description,
      tags: isDeepStrictEqual(a.tag_ids.map((t) => names.get(t)).sort(), expected),
      guide: isDeepStrictEqual(base.guide, current.guide),
      pose: isDeepStrictEqual(base.asset, original),
    }
    const changed = Object.keys(checks).filter((k) => !checks[k])
    if (changed.length) {
      console.log('保留个人版本', s.title, changed)
      continue
    }
    checked.push({ id: a.id, revision: a.revision, content: a.content_revision_id, builtin: s.id })
  }
  console.log('原样例与内置资产完全一致', checked.length, '回收站保留天数', retention ?? '不限')
  if (process.argv.includes('--apply') && checked.length) {
    const plan = local('retirement-plan')
    writeFileSync(plan, JSON.stringify(checked), { mode: 0o600 })
    const refs = checked.map((a) => ({ asset_id: a.id, expected_revision: a.revision }))
    await page.evaluate(
      async (assets) => (await import('/src/shootdemo/data.ts')).post('/assets/batch-trash', { assets }),
      refs,
    )
    writeFileSync(destination, JSON.stringify(checked), { mode: 0o600, flag: 'wx' })
    console.log('已移入回收站', refs.length)
  }
} finally {
  await browser.close()
}
