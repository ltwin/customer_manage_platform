import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { packOutfit } from '../v22/pack.mjs'
const guide = readFileSync(new URL('photographer.md', import.meta.url), 'utf8').trim()
export function packCamera(out) {
  packOutfit(out)
  for (const name of [
    'cosplay-shoot-planning',
    'shoot-direction',
    'shoot-previs',
    'shoot-lighting',
    'shoot-review',
  ]) {
    const path = resolve(out, name + '.v1/SKILL.md')
    const before = readFileSync(path, 'utf8')
    const next = before
      .replace(/^## (?:选图到机位|用画面讨论|空间和审片也能用图沟通)\n[\s\S]*?(?=^## |(?![\s\S]))/gm, '')
      .replace(/初拍角色先用 audition_poses[^\n]*/g, '首次拍人按下文直接试镜。')
      .replace(/首次人物镜在 audition_poses[^\n]*/g, '')
      .replace(/可用 present_visual 和摄影师讨论大形。|SVG 交流先用[^。]+。/g, '')
    const field = name === 'shoot-review'
    if (name === 'shoot-lighting') {
      const parameters = next.split('\n').find((line) => line.startsWith('试灯工具只需'))
      if (!parameters) throw Error('缺少试灯参数说明')
      const light =
        next.split('# 摄影布光')[0] +
        '# 摄影布光\n\n仅讨论时不写入，按题材、现场和器材提出光线动机，需要时查 references/lighting.md。已明确试灯并给出最新场景、标记、修订、人物和机位时直接 compose_shots。否则读场景和目标分镜核对。保持原机位、人物、道具，只改灯。不传 engine、actors、camera。未要求对比时只做一版。\n\n' +
        parameters +
        '\n\n写入后用 render_view 以 shot 和 mode=lit 回看。仅 world_trace.state=ready_full 是完整实时 GI，其他状态说明限制。看不见图不要声称看到。等待人决定，不重画、不擅自生图。'
      writeFileSync(path, light + '\n')
      continue
    }
    if (name === 'shoot-previs') {
      // A focused pose pass needs the cast and geometry, not a second copy
      // of the character-research and image-generation specifications.
      const body =
        next.split('# 分镜与姿态设计')[0] +
        '# 分镜与姿态设计\n\n先 read_canvas 核对角色卡与场景。具名角色缺卡先核实，转交造型制作。空镜和匿名练习按委托处理。只研究姿势时用 preview_poses 查看资产，已有参考时按它推导，外部动作检索按 references/motion.md。人手改后不替换指定保留的关节。\n\n' +
        guide
      writeFileSync(path, body + '\n')
      continue
    }
    writeFileSync(path, next.trim() + '\n\n' + (field ? guide.split('\n').at(-1) : guide) + '\n')
  }
}
if (import.meta.main) packCamera(resolve('var/v23/skills'))
