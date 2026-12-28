import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { packSocial } from '../v27/pack.mjs'

export function packPicker(out) {
  packSocial(out)
  const selection = readFileSync(new URL('./selection.md', import.meta.url), 'utf8').trim()
  for (const name of [
    'shoot-set',
    'cosplay-shoot-planning',
    'shoot-direction',
    'shoot-previs',
    'visual-research',
  ]) {
    const path = resolve(out, name + '.v1/SKILL.md')
    const src = readFileSync(path, 'utf8').replace(
      /^allowed-tools: /m,
      'allowed-tools: present_search_results ',
    )
    const independent = name === 'visual-research'
    const start = src.indexOf(independent ? '- 在组照策划中' : '## 提案前的视觉调研')
    const end = src.indexOf(independent ? '拿到的图如果只是封面' : '   以选择单每行实际提交', start)
    if (start < 0 || end <= start) throw Error('请核对调研段落 ' + name)
    const body = independent ? selection.split('## 组照')[0] : selection
    writeFileSync(
      path,
      (src.slice(0, start) + body + '\n\n' + src.slice(end))
        .replace('再调研并给整组方向', '再调研并交还选图，收到图片后再给整组方向')
        .replace(
          '确认后先做下面的视觉调研，再用 propose_shots 一次给齐方向',
          '确认后按下面的视觉调研规则处理，等待选图回执',
        ),
    )
  }
}
if (import.meta.main) packPicker(resolve('var/v28/skills'))
