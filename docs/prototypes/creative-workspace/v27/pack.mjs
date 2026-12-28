import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { packReferences } from '../v26/pack.mjs'

export function packSocial(out) {
  packReferences(out)
  const study = readFileSync(new URL('./social.md', import.meta.url), 'utf8').trim()
  for (const slug of [
    'shoot-set',
    'cosplay-shoot-planning',
    'shoot-direction',
    'shoot-previs',
    'visual-research',
  ]) {
    const path = resolve(out, slug + '.v1/SKILL.md')
    const source = readFileSync(path, 'utf8')
    const standalone = slug === 'visual-research'
    const start = source.indexOf(standalone ? '1. 按缺口选来源' : '- 漫展场照优先分别搜索')
    const stop = source.indexOf(standalone ? '拿到的图如果只是封面' : '- propose_shots 每镜', start)
    if (start < 0 || stop <= start) throw new Error('未找到调研段落 ' + slug)
    const guide = (source.slice(0, start) + study + '\n' + source.slice(stop)).replace(
      /^allowed-tools: /m,
      'allowed-tools: search_social ',
    )
    const rules = guide.replace(
      '按已确认的每镜制作方式，给整组摄影方向和参考图提示词。只规划，不下单。',
      '先发卡由摄影师确认每镜制作方式，再调研并给整组方向。明确说了制作方式也须先发卡。',
    )
    const setting = '  social-after: production'
    writeFileSync(
      path,
      standalone
        ? rules
        : rules.includes('\nmetadata:\n')
          ? rules.replace('\nmetadata:\n', '\nmetadata:\n' + setting + '\n')
          : rules.replace('allowed-tools:', 'metadata:\n' + setting + '\nallowed-tools:'),
    )
  }
}
if (import.meta.main) packSocial(resolve('var/v27/skills'))
