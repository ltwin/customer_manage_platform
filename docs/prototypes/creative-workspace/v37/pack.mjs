import { packLighting } from '../v36/pack.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
export function packMeter(out) {
  packLighting(out)
  const source = readFileSync(new URL('./exposure.md', import.meta.url), 'utf8').trim()
  for (const name of ['photo-studio', 'shoot-lighting', 'shoot-adjust']) {
    const path = resolve(out, name + '.v1/SKILL.md')
    const prev = readFileSync(path, 'utf8')
    const title = /^(# [^\n]+)\n/m
    if (!title.test(prev)) throw Error('找不到技能标题')
    writeFileSync(
      path,
      prev.replace(title, (_, heading) => heading + '\n\n' + source + '\n'),
    )
  }
}
if (import.meta.main) packMeter('var/v37/skills')
