// Rebuild numerical facts from the official archives. Do not include original
// fixture files, test headers or arbitrary zip paths in the application.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { readIes, candela, importIes } from '../src/creative-scene/fixtures/ies.ts'
const dir = process.argv[2]
if (!dir) throw Error('指定本机爱图仕 IES 压缩包目录，见 V36 运行指南')
const names = {
  'STORM 80c - Bare Head': 'storm_bare',
  'STORM 80c - Standard Reflector': 'storm_reflector',
  'STORM 80c - F4 Fresnel Spot': 'storm_spot',
  'STORM 80c - F4 Fresnel Wide': 'storm_wide',
  'NOVA II 1x1 - Bare Head 5600K': 'nova_bare',
  'NOVA II 1x1 - Diffuser Plate': 'nova_diffuser',
  'NOVA II 1x1 - Diffuser Plate + Single Grid': 'nova_diffuser_grid',
  'NOVA II 1x1 - Softbox 1-Stop Fabric': 'nova_box_1',
  'NOVA II 1x1 - Softbox 1-Stop Fabric + Grid': 'nova_box_1_grid',
  'NOVA II 1x1 - Softbox 2-Stop Fabric': 'nova_box_2',
  'NOVA II 1x1 - Softbox 2-Stop Fabric + Grid': 'nova_box_2_grid',
}
const profiles = {}
const paths = process.argv.slice(3)
for (const file of paths.length ? paths : ['0.zip', '1.zip', '6.zip', '14.zip']) {
  const entries = JSON.parse(
    execFileSync(
      'python3',
      [
        '-c',
        `
import json,zipfile,sys
with zipfile.ZipFile(sys.argv[1]) as z:
 print(json.dumps({n[:-4].split('/')[-1]:z.read(n).decode('latin1') for n in z.namelist() if n.lower().endswith('.ies') and '__MACOSX' not in n}))
`,
        join(dir, file),
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    ).toString(),
  )
  for (const [name, text] of Object.entries(entries)) {
    const w = readIes(text)
    const profile = importIes(text)
    let err = 0
    for (let p = 0; p <= 36; p++)
      for (let t = 0; t <= 90; t++) {
        const cd = candela(w, t, p * 10)
        err = Math.max(err, Math.abs(cd / profile.peak_cd - profile.samples[p * 91 + t] / 65535))
      }
    assert.ok(err < 1 / 65535)
    console.log(name, candela(w, 0, 0), candela(w, 45, 0), err.toFixed(7))
    const id = names[name]
    if (!id) continue
    // 16 measured C planes, 0–90° at 5°; no invented measurements.
    const front = Array.from({ length: 16 * 19 }, (_, i) =>
      Math.round(candela(w, (i % 19) * 5, Math.floor(i / 19) * 22.5) * 100),
    )
    profiles[id] = front
  }
}
const data =
  '{\n' +
  Object.values(names)
    .map((id) => {
      assert.ok(profiles[id], id)
      return '  ' + JSON.stringify(id) + ': ' + JSON.stringify(profiles[id])
    })
    .join(',\n') +
  '\n}\n'
const out = new URL('../src/creative-scene/fixtures/measured.gen.json', import.meta.url)
if (process.env.CHECK_IES) assert.equal(readFileSync(out, 'utf8'), data)
else writeFileSync(out, data)
