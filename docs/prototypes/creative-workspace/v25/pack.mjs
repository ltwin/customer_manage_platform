import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { packReview } from '../v24/pack.mjs'

const guide = readFileSync(new URL('delegation.md', import.meta.url), 'utf8').trim()
export function packChildren(out) {
  packReview(out)
  const recheck = resolve(out, 'shoot-recheck.v1')
  mkdirSync(recheck, { recursive: true })
  writeFileSync(resolve(recheck, 'SKILL.md'), readFileSync(new URL('recheck.md', import.meta.url)))
  writeFileSync(
    resolve(recheck, 'manifest.json'),
    JSON.stringify({
      manifest_schema_version: 2,
      display_name: '补审已有白模',
      required_tools: ['delegate_task@1'],
      required_model_capabilities: ['tool_calling'],
      output_guidance: '原图核对。',
    }),
  )
  for (const id of ['cosplay-shoot-planning', 'shoot-direction', 'shoot-previs', 'shoot-audition']) {
    const root = resolve(out, id + '.v1')
    const path = resolve(root, 'SKILL.md')
    const prior = readFileSync(path, 'utf8').replace(
      'delegate_task observe_frames review_frames',
      'delegate_task',
    )
    const [before, rest] = prior.split(id === 'shoot-audition' ? '## 派遣' : '## 独立审片')
    if (!rest) throw new Error('Missing delegation instructions for ' + id)
    const tail = rest.substring(rest.indexOf('\n\n', 3) + 2)
    const active = before
      .trim()
      .replace(
        '用 search_skills 与 load_skill 取当下需要的方法',
        '本 Skill 已加载。仅在缺少其他专业知识时再查找其他 Skill，勿重复加载当前 Skill',
      )
    writeFileSync(path, active + '\n\n' + guide + '\n\n' + tail)
    const manifest = resolve(root, 'manifest.json')
    const config = JSON.parse(readFileSync(manifest, 'utf8'))
    if (config.required_tools)
      config.required_tools = config.required_tools.filter(
        (key) => !['observe_frames@1', 'review_frames@1'].includes(key),
      )
    writeFileSync(manifest, JSON.stringify(config))
  }
}
if (import.meta.main) packChildren(resolve('var/v25/skills'))
