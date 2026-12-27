import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { packCamera } from '../v23/pack.mjs'
const guide = readFileSync(new URL('photographer.md', import.meta.url), 'utf8').trim()
export function packReview(out) {
  packCamera(out)
  const stage = resolve(out, 'shoot-audition.v1')
  mkdirSync(stage, { recursive: true })
  writeFileSync(resolve(stage, 'SKILL.md'), readFileSync(new URL('audition.md', import.meta.url)))
  writeFileSync(
    resolve(stage, 'manifest.json'),
    JSON.stringify({
      manifest_schema_version: 2,
      display_name: '白模试摆与审片',
      required_tools: [
        'read_canvas@1',
        'read_scene@1',
        'edit_canvas@1',
        'preview_poses@1',
        'audition_poses@1',
        'delegate_task@1',
        'observe_frames@1',
        'review_frames@1',
      ],
      required_model_capabilities: ['tool_calling'],
      output_guidance: '以画面为准，交用户选择。',
    }),
  )
  for (const id of ['cosplay-shoot-planning', 'shoot-direction', 'shoot-previs']) {
    const root = resolve(out, id + '.v1')
    const path = resolve(root, 'SKILL.md')
    const prior = readFileSync(path, 'utf8')
      .split('## 直接试镜')[0]
      .replace(/首次拍人按下文直接试镜。/g, '先确定拍摄方向。')
      .replace(
        /^allowed-tools: /m,
        'allowed-tools: propose_shots delegate_task observe_frames review_frames ',
      )
    writeFileSync(path, prior.trim() + '\n\n' + guide + '\n')
    if (id !== 'shoot-previs') continue
    const geometry = resolve(root, 'references/geometry.md')
    const text = readFileSync(geometry, 'utf8').replace(
      '先用 audition_poses。',
      '人确认逐镜方向后再用 audition_poses。',
    )
    writeFileSync(
      geometry,
      text +
        '\n手部 IK 可用 relative_to 和 offset_m 代替 at。relative_to 取 hips、chest、head、leftUpperLeg、rightUpperLeg、leftUpperArm、rightUpperArm。offset_m 是从这个人体地标出发，沿角色左、上、前方向的米数。例：右拳收至右腰时从 rightUpperLeg 向外、向上并向前留出衣装厚度，给肘 pole 方向，不填 bend。看 wrists 的实际画幅百分比并校正。不要用绝对坐标猜腰的位置。\n',
    )
  }
}
if (import.meta.main) packReview(resolve('var/v24/skills'))
