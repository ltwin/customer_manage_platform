import { packArtDirection } from '../v32/pack.mjs'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function packStudio(out) {
  packArtDirection(out)
  cpSync(new URL('./skills/', import.meta.url), out, { recursive: true })
  for (const skill of ['shoot-adjust', 'shoot-lighting']) {
    const path = resolve(out, skill + '.v1/SKILL.md')
    const current = readFileSync(path, 'utf8')
    const next = current
      .replace(
        /^allowed-tools: (.+)$/m,
        (_, names) =>
          'allowed-tools: ' +
          Array.from(
            new Set(
              (
                names +
                ' inspect_studio adjust_studio inspect_grip set_grip pose_character edit_scene write_model search_assets read_asset read_scene'
              ).split(/\s+/),
            ),
          ).join(' '),
      )
      .replace(
        /^(# [^\n]+)\n/m,
        '$1\n\n若从摄影师工作区就地发起，优先参考摄影现场（photo-studio）。此处只讨论或就地调整，保留手动草稿。默认 inspect_studio 检查、adjust_studio 单调一灯或一台相机，不自动派生分镜、询问已知信息或要求先收录策划。以下派生流程仅用于创作者明确要求另做备选时。\n',
      )
    if (next === current) throw Error('未找到技能入口 ' + skill)
    writeFileSync(path, next)
  }
}
if (import.meta.main) packStudio('var/v34/skills')
