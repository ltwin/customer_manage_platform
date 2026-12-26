// Build the demo’s original kit with native pose payloads and real, validated GLBs.
// No writes to an account. Only --apply publishes new, versioned catalog entries.
import { chromium } from 'playwright'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const scene = resolve(root, 'backend/internal/creativescene')
const dir = resolve(root, 'var/v11/build-assets')
const guidesPath = resolve(root, 'frontend/src/shootpose/guides.json')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const save = (path, content) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}
const apply = process.argv.includes('--apply')
const browser = await chromium.launch(
  process.platform === 'darwin'
    ? { channel: 'chrome', args: ['--use-angle=metal'] }
    : { args: ['--enable-unsafe-swiftshader'] },
)
const results = {}
try {
  const page = await browser.newPage()
  await page.route(/\/(runs|executions)(\/|\?|$)/, (r) => r.abort())
  await page.goto(process.env.SHOOT_PROOF_URL || 'http://127.0.0.1:8791/v11.html')
  await page.locator('.pr-desk').waitFor()
  for (const key of ['models', 'poses']) {
    const rows = await page.evaluate(async (key) => (await import('/scripts/poses/publish.ts'))[key](), key)
    const staged = resolve(dir, key + '.json')
    save(staged, JSON.stringify(rows))
    // Compare the serialized payload: optional, absent settings such as a
    // chair are not stored as explicit undefined properties in JSON.
    results[key] = json(staged)
  }
} finally {
  await browser.close()
}

const guides = existsSync(guidesPath) ? json(guidesPath) : {}
const changes = []
function immutable(path, value) {
  if (!existsSync(path)) changes.push([path, value])
  else assert.deepEqual(readFileSync(path), value, 'Existing model has different bytes ' + path)
}
const ids = new Set()
for (const [key, rows] of Object.entries(results)) {
  const file = resolve(scene, key + '.json')
  const directory = json(file)
  const entries = directory[key]
  const newCategory = key === 'poses' && !directory.categories.some((c) => c.id === 'cosplay')
  if (newCategory) directory.categories.push({ id: 'cosplay', label: 'Cosplay' })
  let added = 0
  for (const { entry, blob, guide, thumbnail } of rows) {
    const id = entry.id
    assert.match(id, /^[a-z0-9_]+@[1-9][0-9]*$/)
    assert.ok(!ids.has(id), 'Duplicate ' + id)
    ids.add(id)
    if (key === 'models') {
      const data = Buffer.from(blob, 'base64')
      const name = createHash('sha256').update(data).digest('hex') + '.glb'
      entry.glb = { name, bytes: data.length }
      immutable(resolve(scene, 'builtin_props', name), data)
    } else {
      if (guides[id]) assert.deepEqual(guides[id], guide, 'Version the changed stage for ' + id)
      guides[id] = guide
    }
    const previous = entries.find((x) => x.id === id)
    if (previous) assert.deepEqual(previous, entry, 'Version the changed entry ' + id)
    else {
      entries.push(entry)
      added++
    }
    const path = resolve(scene, 'builtin_thumbnails', key, id.replace('@', '_') + '.webp')
    // WebGL pixels may differ across GPUs; never rewrite a published preview.
    if (!existsSync(path)) changes.push([path, Buffer.from(thumbnail, 'base64')])
  }
  if (added) {
    // Keep the original data verbatim. Serialize new entries with one bone
    // per line so adjacent poses remain reviewable.
    let text = readFileSync(file, 'utf8')
    if (newCategory)
      text = text.replace(
        /\n  \],\s*"poses":/,
        ',\n    { "id": "cosplay", "label": "Cosplay" }\n  ],\n  "poses":',
      )
    const at = text.lastIndexOf('\n  ]')
    assert.ok(at > 0)
    const tail = entries
      .slice(-added)
      .map((e) => {
        const pretty = JSON.stringify(e, null, 2)
        if (key === 'models') return pretty
        const boneText = Object.entries(e.bones)
          .map(([k, v]) => '    ' + JSON.stringify(k) + ': ' + JSON.stringify(v))
          .join(',\n')
        return pretty.replace(
          /"bones": \{[\s\S]+?\n  \},\n  "source":/,
          () => '"bones": {\n' + boneText + '\n  },\n  "source":',
        )
      })
      .join(',\n')
      .replace(/^/gm, '    ')
    const formatted = text.slice(0, at) + ',\n' + tail + text.slice(at)
    assert.deepEqual(JSON.parse(formatted), directory)
    changes.push([file, formatted])
  }
  console.log(key, rows.length, 'new', added)
}
if (!existsSync(guidesPath) || Object.keys(guides).length !== Object.keys(json(guidesPath)).length)
  changes.push([guidesPath, JSON.stringify(guides, null, 2) + '\n'])
if (apply) for (const [path, content] of changes) save(path, content)
console.log(apply ? 'Published' : 'Dry run', changes.length, 'files')
