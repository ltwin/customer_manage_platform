import { cpSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pack } from '../v19/pack.mjs'
const here = fileURLToPath(new URL('.', import.meta.url))
if (import.meta.main) packPoses(resolve('var/v20/skills'))
export function packPoses(out) {
  pack(out)
  for (const slug of readdirSync(out)) {
    const root = resolve(out, slug),
      skill = root + '/SKILL.md',
      meta = root + '/manifest.json'
    let txt = readFileSync(skill, 'utf8')
    if (slug === 'shoot-lighting.v1') {
      const updated = txt
        .replace(
          'shots 一次给两组不同的 light',
          'shots 按委托数量给 light，没有指定时先做一组。仅在明确要对照时给两组',
        )
        .replace('shots:[{name,light},{name,light}]', 'shots:[{name,light}]')
        .replace('若已要求做两版试灯，成功写入后各用一次', '已委托试灯，成功写入后按实际镜数各用一次')
        .replace(
          '画面以实际回看为准。',
          '这个上界不能保证保留亮部。白模在浅色展馆受地面反射影响，试暗调先收窄面光，保护脸部明暗转折，逐镜检查实际回看。',
        )
      writeFileSync(skill, updated)
    }
    if (slug === 'shoot-handoff.v1') {
      writeFileSync(
        skill,
        txt +
          '\n逐项对照创作者确认的拍摄方法、实物、人数和安全限制。若定为静态分层合成，现场口令写有支撑的定格动作，把离地与飞行效果写入合成目标。禁止将悬空造型转写为现场起跳，或擅自增加实物、灯具与助手。区分采用的试灯图、结构预演、AI 生成图与现场实拍。写入后读回核对。\n',
      )
    }
    if (!/^allowed-tools: .*\baudition_poses\b/m.test(txt)) continue
    cpSync(here + 'lessons', root + '/references', { recursive: true })
    const geometry = root + '/references/geometry.md'
    if (slug === 'shoot-previs.v1')
      writeFileSync(
        geometry,
        readFileSync(geometry, 'utf8') +
          '\nIK 的 pole 是世界方向向量，不能当作肘的位置。每项 ik 可选 bend 1–145 度，指定弯曲时 at 表示从肩或髋出发的目标方向，距离按骨长求解。要精确到点、握实物或踩地就省略 bend。elbows 是左右肘实际弯曲度，missed 是未到位的目标。合成腾空 support=free，说明合成方法。头饰按 limits.headwear_m 检查，试摆图只展示人体及实际挂载器材。\n',
      )
    txt = txt
      .replace(
        '匿名练习可指定 subject=anonymous',
        '匿名练习在 design 根级填写 subject="anonymous"，与 cast 同级，不写在单个演员身上',
      )
      .replace('allowed-tools: ', 'allowed-tools: preview_poses ')
      .replace('选稿前可修正一轮结构错误。', '选稿前核对试摆图并修正明显的结构错误。')
    writeFileSync(skill, txt + '\n' + readFileSync(here + 'previs.md', 'utf8'))
    const m = JSON.parse(readFileSync(meta, 'utf8'))
    m.required_tools.push('preview_poses@1')
    writeFileSync(meta, JSON.stringify(m))
  }
}
