// Sanitised V19 failure geometry, never imported by the app, tools or Skills.
import { slate } from './shoot14-fixtures.mjs'
export function baseline() {
  return {
    target: slate(),
    studio: true,
    study: 'replay',
    revision: 1,
    bindings: [{ id: 'a', node_id: 'n', revision_id: 'r' }],
    design: {
      place: 'hall',
      limits: { props: 'none', headwear_m: 0.24 },
      cast: [{ id: 'a', model: 'female', name: '试拍' }],
      shots: [
        {
          name: 'A2 起势',
          intent: '提膝拖剑，前臂折起，右拳贴近髋高',
          adaptation: '双脚离地为合成，剑后加',
          camera: { at: [-0.18, 0.69, 3.85], mm: 45, to: [-0.18, 0.96, 0], aspect: '3:2' },
          actors: [
            {
              at: [0, 0, 0],
              id: 'a',
              ik: [
                { at: [0.34, 0.52, 0.24], end: 'leftFoot', pole: [1, 0.97, 0.6] },
                { at: [-0.44, 0.155, -0.16], end: 'rightFoot', pole: [0.3, 0.4, 0.68] },
                { at: [-0.345, 1.045, 0.215], end: 'rightHand', pole: [-1, 1.26, -0.22] },
                { at: [0.615, 1.33, 0.28], end: 'leftHand', pole: [0.65, 0.6, 0.23] },
              ],
              yaw: 47,
              gaze: [1.5, 1.16, 3.65],
              joints: {
                chest: { yaw: -28, roll: -5, pitch: 6 },
                spine: { roll: -7, pitch: 11 },
                leftShoulder: { protract: 12 },
                rightShoulder: { protract: -10 },
              },
              offset: [0, -0.015, 0],
              support: 'free',
              left_hand: 'open',
              right_hand: 'grip',
            },
          ],
        },
      ],
    },
  }
}
export const briefs = [
  [
    '起跳拖剑',
    '45 mm 横构图。左膝领向右前，后手低拖，朝右前露双眼，空手合成。',
    '剪影能否辨别蓄力与普通跑跳？',
  ],
  ['低位蓄力', '双手重剑。给出能定格的低位起势。', '能否看出下一拍从哪侧发力？'],
  ['横剑护人', '同一套服装，剑留在被保护者前面。', '去掉标题后能否认出防守？'],
  ['战损跪地', '单膝下沉，视线最后离开对手。', '哪一处在接住身体？'],
  ['静态英雄', '持剑伫立。给长耳和披风留剪影。', '没有大幅扭转还能看出决心吗？'],
  ['拔刀瞬间', '匿名剑士，手刚搭上刀柄。', '两手有分工，且有抽出空间吗？'],
  ['悬浮施法', '匿名法师，无武器，做腾空合成。', '眼神、掌心和法术落点能串起来吗？'],
  ['回身招手', '漫展偶遇的活泼角色，半身近景。', '回头和招手有时间差吗？'],
]
