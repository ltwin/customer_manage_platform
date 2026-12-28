import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { packChildren } from '../v25/pack.mjs'

export function packReferences(out) {
  packChildren(out)
  const guide = readFileSync(new URL('./reference.md', import.meta.url), 'utf8') + '\n'
  const audition = resolve(out, 'shoot-audition.v1/SKILL.md')
  writeFileSync(
    audition,
    readFileSync(audition, 'utf8')
      .replace('画幅、瞬间。', '画幅、瞬间。若有第八列，它是逐镜确认的焦距、机位高度与倾斜，按指定项执行。')
      .replace(
        'mm,aspect} 依确认画幅和退距设计。',
        'mm,aspect,roll} 依确认画幅、焦距和退距设计。保持水平用 roll=0，荷兰角给非零的倾斜角度。高机位时 at 的 Y 高于 to，低机位反之。',
      ),
  )
  const installFieldGuide = (dir) => {
    const refs = resolve(dir, 'references')
    mkdirSync(refs, { recursive: true })
    writeFileSync(resolve(refs, 'field.md'), readFileSync(new URL('field.md', import.meta.url)))
  }
  const setReview = resolve(out, 'shoot-set-review.v1')
  mkdirSync(setReview, { recursive: true })
  writeFileSync(
    resolve(setReview, 'SKILL.md'),
    `---
name: shoot-set-review
metadata:
  prompt-scope: confirmed-direction
description: 仅对创作者从选片卡指定的图片做独立审片。
allowed-tools: delegate_task
---
当且仅当收到「请独立审阅当前组图」与有序图片编号时，立即委托一次 delegate_task，agent=set-reviewer，task=逐镜评审当前组图，references=["current-set"]。不附猜想，不自己代审。收到报告只概括最重要取舍，勿展开技术编号。不换片，不重画。`,
  )
  writeFileSync(
    resolve(setReview, 'manifest.json'),
    JSON.stringify({
      manifest_schema_version: 2,
      display_name: '独立审阅组图',
      required_tools: ['delegate_task@1'],
      required_model_capabilities: ['tool_calling'],
      output_guidance: '仅审阅指定选择。',
    }),
  )
  const proposal = resolve(out, 'shoot-set.v1')
  installFieldGuide(proposal)
  writeFileSync(
    resolve(proposal, 'SKILL.md'),
    `---
name: shoot-set
description: 按已确认的每镜制作方式，给整组摄影方向和参考图提示词。只规划，不下单。
allowed-tools: read_canvas read_asset read_skill_resource search_images preview_web_images select_references offer_choices propose_shots
---
` +
      guide +
      '\n有卡时先 read_canvas 核对修订，再按上述视觉调研规则补足分镜依据。场照与布光笔记可用 read_skill_resource 读 references/field.md。缺造型时交回 Cosplay 拍摄协作。',
  )
  writeFileSync(
    resolve(proposal, 'manifest.json'),
    JSON.stringify({
      manifest_schema_version: 2,
      display_name: '组照方向',
      required_tools: ['read_canvas@1', 'read_skill_resource@2', 'offer_choices@1', 'propose_shots@1'],
      required_model_capabilities: ['tool_calling'],
      output_guidance: '逐镜规划。',
    }),
  )
  for (const key of ['cosplay-shoot-planning', 'shoot-direction', 'shoot-previs']) {
    const path = resolve(out, key + '.v1/SKILL.md')
    const [head, body] = readFileSync(path, 'utf8').split('\n---\n')
    installFieldGuide(resolve(out, key + '.v1'))
    const manifest = resolve(out, key + '.v1/manifest.json')
    const config = JSON.parse(readFileSync(manifest, 'utf8'))
    const remove =
      /^(present_visual|read_visual|preview_poses|audition_poses|compose_shots|render_view|edit_canvas|read_scene|write_plan|inspect_grip)@/
    config.required_tools = config.required_tools.filter((t) => !remove.test(t)).concat('offer_choices@1')
    writeFileSync(manifest, JSON.stringify(config))
    const rules = body.includes('## 生成选项')
      ? body.slice(body.indexOf('## 生成选项')).split('## 视觉依据')[0]
      : ''
    writeFileSync(
      path,
      head
        .replace('allowed-tools: ', 'allowed-tools: offer_choices ')
        .replace(
          / (present_visual|read_visual|preview_poses|audition_poses|compose_shots|render_view|edit_canvas|read_scene|write_plan|inspect_grip)\b/g,
          '',
        ) +
        '\n---\n' +
        guide +
        '\n按需用 read_skill_resource 读 references/field.md 的暗亮调和场照案例。\n' +
        rules.replace(/## 造型与审片[^]*?## 设定图参考/, '## 设定图参考'),
    )
  }
}
if (import.meta.main) packReferences(resolve('var/v26/skills'))
