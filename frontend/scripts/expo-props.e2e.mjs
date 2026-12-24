// Compile the same source exposed by write_model in the actual browser sandbox.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { params } from '../src/shootexpo/propModel.mjs'

const code = await readFile(new URL('../src/shootexpo/propModel.mjs', import.meta.url), 'utf8')
const b = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
try {
  const p = await b.newPage()
  await p.goto('http://127.0.0.1:8789/v9.html')
  const models = await p.evaluate(
    async ({ code, kinds }) => {
      const { SandboxHost, iframeFactory } = await import('/src/creative-scene/sandbox/host.ts')
      const sandbox = new SandboxHost(iframeFactory(document.body))
      try {
        const result = []
        for (const kind of kinds) {
          const compiled = await sandbox.compile({ code, params: { kind }, libVersion: 1 })
          if (!compiled.ok) throw new Error(kind + ': ' + compiled.error.message)
          result.push({ kind, ...compiled.manifest })
        }
        return result
      } finally {
        sandbox.dispose()
      }
    },
    { code, kinds: params.kind.options },
  )
  assert.equal(models.length, 9)
  for (const { kind, triangles, anchors, bounds } of models) {
    assert.ok(triangles > 0 && bounds.max[1] > 0.3, kind)
    const expected = ['grip', 'tip']
    if (!['西洋刺剑', '单手斧'].includes(kind)) expected.push('support')
    assert.deepEqual(anchors.map((a) => a.id).sort(), expected.sort(), kind)
    assert.ok(
      anchors.every((a) => a.position.every(Number.isFinite)),
      kind,
    )
    console.log(kind, triangles, anchors.map((a) => a.id).join('/'))
  }
} finally {
  await b.close()
}
