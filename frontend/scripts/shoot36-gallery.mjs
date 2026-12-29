import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const folder = fileURLToPath(new URL('../v36-plates/', import.meta.url))
const dir = process.argv[2] || 'var/v36/qa'
const checks = JSON.parse(readFileSync(dir + '/measures.json', 'utf8'))
mkdirSync(folder + 'images', { recursive: true })
const portraits = ['portrait', 'modifiers', 'measured', 'duet']
const tracks = [...portraits, 'spill', 'shadow', 'mirror', 'mist', 'gi']
for (const track of tracks) {
  const origin = dir + '/' + (portraits.includes(track) ? 'plates' : 'p3') + '-' + track
  const { info, samples } = JSON.parse(readFileSync(origin + '/samples.json', 'utf8'))
  if (!info.world || info.trace || info.gather || info.shadow) throw Error('需要实时 GI 的完整画面')
  for (const id of Object.keys(samples)) {
    if (!/^[A-Za-z0-9]+$/.test(id) || id === 'bareAgain') continue
    execFileSync('cwebp', [
      '-quiet',
      '-q',
      '97',
      '-m',
      '5',
      origin + '/' + id + '.png',
      '-o',
      folder + 'images/' + track + '-' + id + '.webp',
    ])
  }
}
writeFileSync(folder + 'measurements.js', 'window.plateValues = ' + JSON.stringify(checks, null, 2) + '\n')
