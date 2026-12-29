import { packInspiration } from '../v31/pack.mjs'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const guide = (name) => readFileSync(new URL('./' + name + '.md', import.meta.url), 'utf8').trim()
export function packArtDirection(out) {
  packInspiration(out)
  for (const skill of [
    'shoot-location',
    'shoot-adjust',
    'shoot-sequence',
    'shoot-handoff',
    'shoot-render',
    'shoot-review',
    'visual-research',
    'character-card',
    'character-sheet',
  ]) {
    const path = resolve(out, skill + '.v1/SKILL.md')
    writeFileSync(path, withQuestions(readFileSync(path, 'utf8')))
  }
  for (const skill of [
    'shoot-set',
    'shoot-direction',
    'shoot-previs',
    'cosplay-shoot-planning',
    'shoot-audition',
    'shoot-lighting',
  ]) {
    const folder = resolve(out, skill + '.v1')
    const path = resolve(folder, 'SKILL.md')
    const text = readFileSync(path, 'utf8')
    mkdirSync(resolve(folder, 'references'), { recursive: true })
    for (const ref of ['composition', 'production', 'convention']) {
      writeFileSync(resolve(folder, 'references', ref + '.md'), guide(ref) + '\n')
    }
    let next
    if (skill === 'shoot-audition') {
      const start = text.indexOf('脚本有第九列时')
      if (start < 0) throw Error(skill)
      next =
        text.slice(0, start) +
        '脚本第九列是制作方式和可选附图号。只用该镜的附图，可能是外部参考、摄影师自带图或已选初稿，均仅作为视觉依据。无图按已确认脚本。不要求先生成初稿。以第七列动作和第八列机位为准。换视角后重排遮挡和边距，保留摄影师手改，只调整委托镜。优先使用已关联的同一场景。先检查握点、手脸间隔、主亮面和动作去向。'
    } else if (skill === 'shoot-lighting') {
      next =
        text.replace('先提出两种明确、可实现的布光氛围', '光线未定时先提出两种明确、可实现的布光氛围') +
        '\n只调灯时，使用指定版本的姿态、道具和机位。若已选光向，不另起选择。必要时读 references/convention.md。'
    } else {
      const start = text.indexOf('优先检查最新一条用户消息。')
      const stop = text.indexOf('## 读懂角色和现场', start)
      const at = text.indexOf('## 从参考到分镜脚本', stop)
      if (start < 0 || stop <= start || at <= stop) throw Error(skill)
      next =
        text.slice(0, start) +
        '最新委托优先。采用逐镜回执后在授权范围内调研。离线、已有资料或明确跳过时就地设计。收到选图或要求交稿，用 propose_shots 给紧凑脚本。交稿后停下。可直接用现有图、试摆或另做 MJ 初稿，按本人选择继续。未经委托不搜图、不建景、不生成、不收录。\n\n' +
        text.slice(stop, at) +
        guide('art') +
        '\n\n' +
        text
          .slice(at)
          .replace('高低机位决定俯仰', '机位高度与俯仰分开判断')
          .replace('景别决定透视的力度', '按景别分配画面空间')
    }
    writeFileSync(path, withQuestions(next))
  }
}
if (import.meta.main) packArtDirection('var/v32/skills')

function withQuestions(text) {
  const next = text
    .replace(/^allowed-tools: /m, 'allowed-tools: ask_user ')
    .replace(/^当下一步取决于创作者的取舍，最后调用一次 push_suggestions。.*$/m, '')
    .replace(/^确实有两种审美取舍时调用一次 push_suggestions.*$/m, '')
    .replace('用 push_suggestions 让人选择或补充', '用 ask_user 让人选择或补充，用选项说明交代光向和情绪')
    .replace(
      /缺少决定拍法的信息才用 offer_choices，kind=choice，.*?自带物件。/,
      '缺少决定拍法的信息才用 ask_user 问未定道具，选项如有实物、后期添加、不使用。',
    )
    .replace('没说数量只问几张。', '没说数量时用 ask_user 问几张，允许直接输入。')
    .replace(
      /关系未定时用 offer_choices，kind=choice，.*?不要连发多张选择单。/,
      '关系未定时用 ask_user 问怎么组织这组照片。选项为自由分镜、剧情组图，分别说明可逐镜自定或先选故事方向。可与镜数合问，不连发。',
    )
    .replace(
      '先用 kind=choice 提出 2–3 个符合角色的不同发展方向，examples',
      '先用 ask_user 提出 2–3 个符合角色的不同发展方向，description',
    )
  const recovery = next.includes('propose_shots')
    ? '若 MJ 某镜失败，原节点还在时点「重试」，删除后点「重建并生成」。沿用该镜上次的提示词和参数，点击即按次生成，价格变化时先提示，已有画布出图可补入。不要重发脚本、代替人重下单或宣称已经选完。'
    : ''
  return (
    next.trim() +
    '\n\n## 简短问答\n\n有影响后续的简单取舍才单独调用 ask_user，一次合并 1–3 个独立问题，每题 2–4 个选项或直接填空。推荐须说明理由。发完停下，收到回答后沿用已知条件，不反复确认。闲聊和可选建议不打断。逐镜预填、素材与初稿挑选、生成估价和付费确认用各自专用卡。普通回答不授权联网、写入或付费。' +
    recovery +
    '\n'
  )
}
