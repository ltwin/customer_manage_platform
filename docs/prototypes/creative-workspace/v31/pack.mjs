import { packPicker } from '../v28/pack.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
export function packInspiration(out) {
  packPicker(out)
  const append = (skill, guide) => {
    const file = resolve(out, skill + '.v1/SKILL.md')
    writeFileSync(file, readFileSync(file, 'utf8') + '\n\n' + guide + '\n')
  }
  append(
    'shoot-audition',
    '脚本有第九列时，读取制作方式和本镜对应的本条消息附图号。附图是摄影师选定的 Midjourney 视觉初稿。先核对第八列机位与第七列动作，再对照附图。若初稿视角偏离确认值，保留已确认视角，重新投影前后手、遮挡与留白。只借鉴该镜列出的构图、动作线和支撑，不照抄角色服装或不可能的动作。收到调整意见时只改指定镜，保留其余镜头和脚本顺序。在同一个场景试摆，等摄影师在预演中选择、调整和保存。',
  )
  append(
    'shoot-adjust',
    '来自摄影师预演且明确指定场景、修订和标记时，可能尚未收录进策划。直接读指定场景及分镜核对，以这次保存的手改为准，只为该镜做一个动作备选，无需先建策划。',
  )
  append(
    'shoot-lighting',
    '若摄影师点了动作通过，先提出两种明确、可实现的布光氛围，用 push_suggestions 让人选择或补充。选定后再在该标记派生试灯，锁定手改和机位，不擅自进入渲染。',
  )
  const source = readFileSync(new URL('./inspiration.md', import.meta.url), 'utf8')
  for (const skill of [
    'shoot-set',
    'cosplay-shoot-planning',
    'shoot-direction',
    'shoot-previs',
    'visual-research',
  ]) {
    const path = resolve(out, skill + '.v1/SKILL.md')
    const folder = resolve(out, skill + '.v1/references')
    mkdirSync(folder, { recursive: true })
    writeFileSync(resolve(folder, 'poses.md'), readFileSync(new URL('./poses.md', import.meta.url)))
    const text = readFileSync(path, 'utf8')
    if (skill === 'visual-research') {
      const start = text.indexOf('## 搜索与交还选择')
      const end = text.indexOf('拿到的图如果只是封面', start)
      if (start < 0 || end <= start) throw Error(skill)
      writeFileSync(path, text.slice(0, start) + source + '\n' + text.slice(end))
      continue
    }
    // Keep the tool manifest and outfit workflow, not accumulated older shot instructions.
    const end = text.indexOf('# 先确定交付')
    const outfit = text.indexOf('## 生成选项', end)
    if (end < 0 || (['cosplay-shoot-planning', 'shoot-direction'].includes(skill) && outfit < end))
      throw Error(skill)
    const header = text
      .slice(0, end)
      .replace(
        /^description:.*$/m,
        'description: 沿用角色卡和现场条件，确认自由分镜或剧情组图，摄影师核对逐镜单后再调研，收到选图再提案。',
      )
    const body = [
      header,
      readFileSync(new URL('./intent.md', import.meta.url), 'utf8'),
      source,
      readFileSync(new URL('./shot-design.md', import.meta.url), 'utf8'),
      '场照用光可按需读 references/field.md。缺造型时先完成角色卡。',
      outfit >= 0 ? text.slice(outfit) : '',
    ]
    writeFileSync(
      path,
      body
        .map((s) => s.trim())
        .filter(Boolean)
        .join('\n\n') + '\n',
    )
  }
}
if (import.meta.main) packInspiration('var/v31/skills')
