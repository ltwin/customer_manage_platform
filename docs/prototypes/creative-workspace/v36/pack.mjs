import { packStudio } from '../v34/pack.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function packLighting(out) {
  packStudio(out)
  const source = readFileSync(new URL('./fixtures.md', import.meta.url), 'utf8').trim()
  for (const name of ['photo-studio', 'shoot-adjust', 'shoot-lighting']) {
    const path = resolve(out, name + '.v1/SKILL.md')
    let prev = readFileSync(path, 'utf8')
    if (!prev.includes('adjust_studio')) throw Error('摄影现场工具未打包')
    if (name === 'photo-studio') prev = prev.replace('point 是裸灯', 'point 是普通全向点光')
    const title = /^(# [^\n]+)\n/m
    if (!title.test(prev)) throw Error('摄影技能缺少标题')
    writeFileSync(
      path,
      prev.replace(title, (_, t) => t + '\n\n' + source + '\n'),
    )
  }
}
if (import.meta.main) packLighting('var/v36/skills')
