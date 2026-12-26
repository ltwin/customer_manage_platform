import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { packResearch } from '../v21/pack.mjs'
const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').trim()
export function packOutfit(out) {
  packResearch(out)
  const old = read('../v21/outfit.md')
  for (const key of ['character-card', 'character-sheet', 'cosplay-shoot-planning', 'shoot-direction']) {
    const dir = resolve(out, key + '.v1')
    const path = dir + '/SKILL.md'
    let skill = readFileSync(path, 'utf8')
    if (!skill.includes(old)) throw Error('造型指南缺失 ' + key)
    const guide = dir + '/references/research.md'
    writeFileSync(guide, read('research.md') + '\n')
    const manifest = JSON.parse(readFileSync(dir + '/manifest.json', 'utf8'))

    skill = skill.replace(/^allowed-tools: /m, 'allowed-tools: verify_outfit inspect_outfit ')
    manifest.required_tools.push('verify_outfit@1', 'inspect_outfit@1')
    writeFileSync(dir + '/manifest.json', JSON.stringify(manifest))
    const notes = ['research.md', 'identity.md', 'art.md'].map(read).join('\n\n')
    writeFileSync(
      path,
      skill
        .replace(old, () => notes)
        .replace(
          '按画风、视觉依据和需要拟定完整提示词。',
          '由你编写造型与视角正文，工具按目标画风统一渲染要求。',
        ),
    )
  }

  const path = resolve(out, 'generation-review.v1/SKILL.md')
  writeFileSync(path, readFileSync(path, 'utf8').split('# 设定图核对')[0] + read('review.md') + '\n')
}
if (import.meta.main) packOutfit(resolve('var/v22/skills'))
