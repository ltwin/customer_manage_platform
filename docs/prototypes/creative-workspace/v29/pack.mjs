import { packPicker } from '../v28/pack.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
export function packInspiration(out) {
  packPicker(out)
  const source = readFileSync(new URL('./inspiration.md', import.meta.url), 'utf8')
  for (const skill of [
    'shoot-set',
    'cosplay-shoot-planning',
    'shoot-direction',
    'shoot-previs',
    'visual-research',
  ]) {
    const path = resolve(out, skill + '.v1/SKILL.md')
    const text = readFileSync(path, 'utf8')
    const start = text.indexOf('## 搜索与交还选择')
    const end = text.indexOf(
      skill === 'visual-research' ? '拿到的图如果只是封面' : '## 组照的三个时点',
      start,
    )
    if (start < 0 || end <= start) throw Error(skill)
    const tail = text
      .slice(end)
      .replace(
        '「允许小红书公开搜图与看图，先交我选图」就是本次调研授权',
        '「视觉调研」行只授权该行点名的平台，旧选择单只允许小红书',
      )
    writeFileSync(path, text.slice(0, start) + source + '\n' + tail)
  }
}
if (import.meta.main) packInspiration('var/v29/skills')
