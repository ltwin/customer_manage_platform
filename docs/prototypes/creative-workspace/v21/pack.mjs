import { cpSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packPoses } from '../v20/pack.mjs'
const here = fileURLToPath(new URL('.', import.meta.url))
const read = (p) => readFileSync(here + p, 'utf8')
export function packResearch(out) {
  packPoses(out)
  const research = resolve(out, 'visual-research.v1')
  mkdirSync(research, { recursive: true })
  writeFileSync(
    research + '/manifest.json',
    JSON.stringify({
      manifest_schema_version: 2,
      display_name: '视觉调研',
      required_tools: [
        'read_canvas@1',
        'read_asset@1',
        'read_skill_resource@2',
        'preview_poses@1',
        'push_suggestions@1',
      ],
      required_model_capabilities: ['tool_calling'],
      output_guidance: '有图才做视觉判断，说明每条参考改变了什么。保留由摄影师决定。',
    }),
  )
  writeFileSync(research + '/SKILL.md', read('research.md'))
  const handoff = resolve(out, 'shoot-handoff.v1/SKILL.md')
  writeFileSync(
    handoff,
    readFileSync(handoff, 'utf8') +
      '\n若画布还没有拍摄策划且已委托新建，用 edit_canvas 的 actions 传 [{"type":"add_node","key":"plan","node_type":"shoot_plan","title":"本次拍摄标题"}]。从返回的 documents.plan 取文档编号。禁止反复搜同一工具。\n',
  )
  for (const slug of [
    'visual-research',
    'character-card',
    'character-sheet',
    'cosplay-shoot-planning',
    'shoot-direction',
    'shoot-previs',
    'shoot-lighting',
    'shoot-review',
  ]) {
    const dest = resolve(out, slug + '.v1')
    cpSync(here + 'lessons', dest + '/references', { recursive: true })
    const skill = dest + '/SKILL.md'
    let body = readFileSync(skill, 'utf8').replace(
      /^allowed-tools: (.*)$/m,
      (_, tools) =>
        'allowed-tools: ' +
        Array.from(
          new Set([
            ...tools.split(' '),
            ...(slug === 'shoot-lighting' ? ['read_scene'] : []),
            'search_web',
            'read_webpage',
            'search_images',
            'preview_web_images',
            'select_references',
            'import_web_images',
            'read_skill_resource',
          ]),
        ).join(' '),
    )
    body = body.replace(
      '有卡即沿用，不重复研究',
      '有卡即沿用，不重复考据服装。另按创作缺口判断是否研究动作、构图和光影',
    )
    if (body.includes('propose_character')) {
      const guide = dest + '/references/research.md'
      const source = readFileSync(guide, 'utf8')
      writeFileSync(
        guide,
        source.replace(/^3\..*$/m, () => read('outfit.md').trim()),
      )
      body = body.replace(
        '画布无图片但用户给了明确文字或可信事实时，可基于文字提案，注明缺失视角与推演。',
        '建卡时先按下文选图并落画布。不能把已有图片压成文字。无合格参考时停在造型资料。',
      )
      body += '\n## 设定图参考\n' + read('outfit.md')
    }
    if (slug !== 'visual-research' && !slug.startsWith('character-'))
      body +=
        '\n按需要用 references/motion.md、acting-study.md、lens.md、light.md、staging.md 和 review-study.md 研究表演、构图、打光、现场与对照。保持本轮委托的写入范围。\n'
    if (!slug.startsWith('character-')) body += '\n' + read('method.md')
    if (['shoot-previs', 'shoot-direction', 'cosplay-shoot-planning'].includes(slug))
      body += '\n' + read('lessons/review-study.md')
    writeFileSync(skill, body)
  }
}
if (import.meta.main) packResearch(resolve('var/v21/skills'))
