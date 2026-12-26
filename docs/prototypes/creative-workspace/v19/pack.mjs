// Keep the published V16–V18 demos immutable. Compose one isolated package per slug.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
const here = fileURLToPath(new URL('.', import.meta.url))
if (import.meta.main) pack(resolve('var/v19/skills'))
export function pack(out) {
  const read = (p) => readFileSync(p, 'utf8')
  mkdirSync(out, { recursive: true })
  for (const parent of ['v16', 'v18']) {
    const root = resolve(here, '..', parent, 'skills')
    for (const slug of readdirSync(root).filter((n) => n.endsWith('.v1'))) {
      const target = resolve(out, slug)
      rmSync(target, { recursive: true, force: true })
      cpSync(resolve(root, slug), target, { recursive: true })
      const stem = slug.split('.')[0],
        skill = target + '/SKILL.md'
      const ref = target + '/references/research.md'
      if (existsSync(ref)) writeFileSync(ref, read(here + 'skills/research.md'))
      const extra = here + 'skills/' + stem + '.md'
      let text = read(skill)
      if (existsSync(extra)) text += '\n' + read(extra)
      if (['cosplay-shoot-planning', 'shoot-direction', 'shoot-previs'].includes(stem)) {
        text += '\n' + read(here + 'skills/previs.md')
        if (stem !== 'shoot-previs') {
          text = text.replace(/^角色已就绪或不涉及角色，.*$/m, '')
          text += '\n' + read(here + 'skills/direction.md')
        }
      }
      if (
        [
          'cosplay-shoot-planning',
          'shoot-lighting',
          'shoot-location',
          'shoot-review',
          'shoot-sequence',
          'shoot-adjust',
          'shoot-direction',
        ].includes(stem)
      ) {
        text += '\n' + read(here + 'skills/diagram.md')
      }
      if (stem === 'shoot-lighting')
        text = text
          .replace('先说明几种可行方案分别让视线落在哪里', '先说明视线落在哪里')
          .replace(
            '给出明暗各一版的可执行布光与一个选择问题',
            '画一份可执行布光示意，有分歧或要求比较再画另一版',
          )
      if (
        [
          'cosplay-shoot-planning',
          'shoot-direction',
          'shoot-previs',
          'shoot-lighting',
          'shoot-location',
          'shoot-review',
          'shoot-sequence',
          'shoot-adjust',
        ].includes(stem)
      ) {
        text = text.replace('allowed-tools: ', 'allowed-tools: present_visual read_visual ')
        const meta = target + '/manifest.json',
          m = JSON.parse(read(meta))
        m.required_tools.push('present_visual@1', 'read_visual@1')
        writeFileSync(meta, JSON.stringify(m))
      }
      writeFileSync(skill, text)
    }
  }
}
