// Bundle the original PNGs, measurements and slider for offline review.
// Do not include logs, project data, model files, credentials or vendor archives.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const dir = resolve(process.argv[2] ?? 'var/v36/qa')
const folder = fileURLToPath(new URL('../v36-plates/', import.meta.url))
const stage = mkdtempSync(dir + '/v36-export-')
const pack = dir + '/V36-lighting.zip'
try {
  mkdirSync(stage + '/images')
  const read = (name) => readFileSync(folder + name, 'utf8')
  const data = JSON.parse(readFileSync(dir + '/measures.json', 'utf8'))
  const counts = {}
  for (const track of [
    'portrait',
    'modifiers',
    'measured',
    'duet',
    'spill',
    'shadow',
    'mirror',
    'mist',
    'gi',
  ]) {
    const source =
      dir + '/' + (['portrait', 'modifiers', 'measured', 'duet'].includes(track) ? 'plates-' : 'p3-') + track
    const { info, samples } = JSON.parse(readFileSync(source + '/samples.json', 'utf8'))
    assert.ok(info.world && !info.trace && !info.shadow && !info.gather)
    counts[track] = 0
    for (const id of Object.keys(samples)) {
      if (id === 'bareAgain') continue
      assert.match(id, /^[a-zA-Z0-9]+$/)
      copyFileSync(source + '/' + id + '.png', stage + '/images/' + track + '-' + id + '.png')
      counts[track]++
    }
  }
  assert.equal(
    Object.values(counts).reduce((sum, n) => sum + n),
    62,
  )
  writeFileSync(
    stage + '/index.html',
    read('index.html')
      .replace('../v36.html', 'http://127.0.0.1:8816/v36.html')
      .replace('进入摄影棚', '本机摄影棚'),
  )
  writeFileSync(stage + '/plates.js', read('plates.js').replaceAll('.webp', '.png'))
  writeFileSync(stage + '/measurements.js', 'window.plateValues = ' + JSON.stringify(data, null, 2) + '\n')
  copyFileSync(folder + 'plates.css', stage + '/plates.css')
  copyFileSync(dir + '/measures.json', stage + '/measures.json')
  writeFileSync(
    stage + '/README.txt',
    'V36 同光位试灯\n\n请完整解压，打开 index.html。选择人像、附件变化或双色轮廓，点击画面后左右拖动。Esc 回到总览。\nimages 内含 62 张 WebGPU 原始渲染 PNG。measures.json 保存显示像素读数和半影宽度。现场光度请另行标定。\n查看图版可完全离线。右上角的摄影棚入口要求本地 V36 服务运行。\n',
  )
  execFileSync(
    'zip',
    [
      '-q',
      '-r',
      '-0',
      stage + '/output.zip',
      'index.html',
      'plates.css',
      'plates.js',
      'measurements.js',
      'measures.json',
      'README.txt',
      'images',
    ],
    { cwd: stage },
  )
  execFileSync('unzip', ['-tq', stage + '/output.zip'])
  copyFileSync(stage + '/output.zip', pack)
  console.log(pack, counts)
} finally {
  rmSync(stage, { force: true, recursive: true })
}
