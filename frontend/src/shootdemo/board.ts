import { productionDemo } from '../shootbinding/version.ts'
import { preparationLines } from './checklist.ts'
import { type Board, type Doc, type Reference, newShot } from './data.ts'

export const groups = ['角色', '场景', '姿态', '光影', '道具', '构图', '其他']
export const categories = ['漫展场照', 'Cosplay 正片', '实景拍摄', '创意写真', '其他']
export function emptyBoard(): Board {
  return { refs: [], category: '', location: '', day: '', start: '', minutes: '', target: '', checked: [] }
}
export function boardFor(doc: Doc): Board {
  if (doc.plan.board) return doc.plan.board
  if (doc.title !== '潮汐守望者 · 策划') return emptyBoard()
  const refs: Reference[] = [
    [0, '角色', '银发与铜灯，视线越过肩膀'],
    [1, '场景', '海岸逆光，给人物留出远方'],
    [2, '道具', '手指和提灯的接触'],
    [3, '姿态', '衣摆顺着风延伸'],
    [4, '光影', '日落时发丝上的暖边'],
    [5, '构图', '前景铜灯与远处灯塔呼应'],
  ].map(([i, label, note]) => ({
    id: 'tide-' + i,
    label: String(label),
    note: String(note),
    source: 'tide:' + i,
  }))
  return { ...emptyBoard(), category: categories[1], minutes: '60', location: '海堤 · 石廊', refs }
}

export const checkItems = (text: string) =>
  productionDemo
    ? preparationLines(text)
    : text
        .split(/[\n、；;]|(?<=。)(?!$)/u)
        .map((item) => item.trim())
        .filter(Boolean)
export const referenceOf = (board: Board, id?: string) => board.refs.find((r) => r.id === id)
export const starts = [
  {
    name: '漫展场照',
    minutes: '20',
    names: ['眼神特写', '半身回望', '全身动作'],
    cues: [
      '保持下巴的位置，眼睛先看过来。',
      '肩膀斜向一侧，听到口令再回头。',
      '错开双脚，让道具轮廓离开身体。',
    ],
    framing: ['靠近眼睛，避开杂乱背景。', '把视线方向留空。', '检查鞋底、道具和路人入镜。'],
    prep: '整理假发与服装\n确认道具活动范围\n检查背景与人流',
  },
  {
    name: 'Cosplay 正片',
    minutes: '90',
    names: ['环境交代', '动作转折', '情绪落点'],
    cues: ['沿着场景动线进入画面。', '转移重心，给动作一个明确的方向。', '放松肩颈，让眼神停在故事的终点。'],
    framing: ['环境全景，交代角色尺度。', '侧面中景，检查双手和道具接触。', '面部近景，留出视线空间。'],
    prep: '确认服装与道具\n拍摄灰卡与同机位空景\n记录光位与焦距',
  },
  {
    name: '实景拍摄',
    minutes: '45',
    names: ['场地空镜', '走入画面', '环境人像'],
    cues: ['等待画面清空。', '自然走到明暗交界处。', '停步，看向场景中的亮处。'],
    framing: ['全景，建立空间关系。', '利用前景遮挡形成层次。', '半身，背景保留地标。'],
    prep: '确认场地与可拍时段\n检查光线方向\n准备雨天备选点',
  },
  {
    name: '创意写真',
    minutes: '60',
    names: ['轮廓', '材质细节', '情绪肖像'],
    cues: ['背向光，侧脸与肩线错开。', '指尖轻触道具。', '闭眼呼吸，再慢慢睁开。'],
    framing: ['侧面全身，强调负空间。', '特写，手指与道具形成对角线。', '中近景，突出眼神。'],
    prep: '试光与色彩确认\n整理服装和造型\n拍摄材质细节',
  },
]
export function starter(index: number) {
  const t = starts[index]
  const shots = t.names.map((name, i) => ({
    ...newShot(name),
    guide: [
      ['特写', '半身', '全身'],
      ['远景', '半身', '特写'],
      ['空镜', '全身', '半身'],
      ['全身', '细节', '特写'],
    ][index][i],
    anchor: ['居中', '靠右', '靠左'][i],
    cue: t.cues[i],
    framing: t.framing[i],
    method: index === 2 ? '纯实拍' : '待定',
  }))
  return { shots, order: shots.map((s) => s.id), prep: t.prep, category: t.name, minutes: t.minutes }
}
