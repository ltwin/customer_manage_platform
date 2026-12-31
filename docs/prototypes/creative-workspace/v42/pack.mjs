import { packTracking } from '../v40/pack.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const out = 'var/v42/skills'
packTracking(out)
const rules = readFileSync(new URL('./shots.md', import.meta.url), 'utf8').trim()
for (const name of ['photo-studio', 'shoot-lighting', 'shoot-adjust']) {
  const path = resolve(out, name + '.v1/SKILL.md')
  const prev = readFileSync(path, 'utf8')
  const at = /^(# [^\n]+)\n/m
  if (!at.test(prev)) throw Error('技能标题缺失 ' + name)
  writeFileSync(
    path,
    prev.replace(at, (_, heading) => heading + '\n\n' + rules + '\n'),
  )
}
