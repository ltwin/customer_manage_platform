import { studioGoal } from '../shootgeneration/brief.ts'
import {
  intentStudio,
  referenceStudio,
  visualDemo,
  generationDemo,
  studioDemo,
} from '../shootbinding/version.ts'
import { contextOf, type Conditions, type Task } from '../shootdirector/briefing.ts'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import type { Frame } from '../shootdirector/data.ts'
import { briefField, studyLabel } from './resume.ts'
import type { TakeAction, Take } from './takes.ts'

export const example: Conditions = {
  ...(generationDemo ? { character: true } : {}),
  theme: generationDemo
    ? '《明日方舟》近卫阿米娅，默认服装，漫展场照。想拍她做出决定的瞬间，克制但有力量。希望用半写实 CG 做造型参考。'
    : '《明日方舟》近卫阿米娅 · 漫展场照。想拍她做出决定的瞬间，克制但有力量。请区分公开设定和这次的摄影演绎。',
  research: '',
  subjects: '单人',
  method: referenceStudio ? '待定' : 'CG 半合成',
  prop: studioDemo ? '有实物' : '待确认',
  venue: 'hall',
  count: '3',
  card: '',
  limits: studioDemo
    ? '成人出镜，20 分钟，水平退距最多 4 m。软质直剑全长 1.0 m、握区 20 cm，头饰高出头顶 24 cm。动作可定格，不挥动。助手手持一盏 60 cm 柔光灯，不落架、不占通道。'
    : '成人出镜，20 分钟，一名助手，一盏手持柔光灯。不落灯架、不占通道。实物剑规格待确认。',
}

export function durable(b: Conditions, card?: CanvasNode) {
  return [
    contextOf({ ...b, theme: briefField(b.theme), limits: briefField(b.limits) }, card),
    b.research && b.subjects !== '空镜' ? studyLabel + '\n　' + briefField(b.research) : '',
    b.count ? '成片目标　' + b.count + ' 镜（备选另计）' : '',
  ]
    .filter(Boolean)
    .join('\n')
}
export function briefRequest(task: Task, b: Conditions, card?: CanvasNode, ask?: string) {
  const goals: Partial<Record<Task, string>> = {
    idea: '先核对角色版本、已有画布资料与获准访问的角色卡。缺设定时主动查公开资料并展示有出处的候选，建卡先问我。给两个有分歧的创意方向，各写一张独立画布文字卡。先讨论，不搭景。',
    scout: visualDemo
      ? '请画场地俯视示意，标出人、相机、可用灯位、退距和通道。未知尺寸保留待核，只讨论，不搭景。'
      : '核对场地、退距、通行和可用灯位。给一条人多时能执行的备选。只勘景。',
    compose:
      '按已选创意做可编辑白模。缺设定先研究。以角色动机设计重心、动线、眼神和握持，核实道具。有勘景布置先沿用。一个布景共用一份场景，用 compose_shots 为连续镜头一次写入不同帧和机位。保留原稿，整组回看后先交给我选片，不连续微调、不生图、不收录。',
  }
  if (!generationDemo && studioDemo && task === 'compose' && b.subjects !== '空镜')
    goals.compose = [
      card ? '以所选创意的最新内容为准。' : '先给两种不同的拍法，各写一张画布创意卡，优先围绕动作动机展开。',
      '如有明确角色，缺卡时先核对公开造型和已有资料，提出建卡候选后等我选主图。我委托你在我确认画布角色卡后继续分镜。',
      '在同一场景试摆比较，让我能对照主镜的不同表演。选定后一次写入整组，回看每一镜，保留原稿。先不试灯、不生图。',
    ].join('')
  if (generationDemo && (task === 'idea' || task === 'compose')) goals[task] = studioGoal(task, b, !!card)
  return [durable(b, card), goals[task], ask || b.request?.trim()].filter(Boolean).join('\n\n')
}

export function frameRequest(action: TakeAction, frame: Frame, take: Take, note: string) {
  const goals: Partial<Record<TakeAction, [Task, string]>> = {
    adjust: [
      'compose',
      '只调整这一镜的动作。先核对角色动机和支撑，保留机位与其他镜头，在同一场景另存姿态备选。',
    ],
    camera: ['compose', '保持这一帧的人物、道具和用光，在同场景同帧试一个不同景别的独立机位，保留原镜。'],
    lighting: [
      'light',
      intentStudio
        ? '动作与机位已通过，按现场器材给两种布光氛围，先和我讨论，选定后再锁定手改、动作与机位，只在同一场景做实时 GI 试灯，不生图。'
        : visualDemo
          ? '结合已知器材画灯位示意图，说明明暗对人物和背景的作用。先不试灯。'
          : '结合现场器材讨论两种光影动机。说明脸部、手、道具和背景如何控制，只讨论，先不改场景。',
    ],
    test: [
      'light',
      '请按前面讨论在同一场景用 compose_shots 创建两个试灯备选，锁定这一版的动作和机位，仅改灯与曝光，保留原稿。',
    ],
    inspect: [
      'review',
      visualDemo
        ? '请按这一镜的真实画面审片，遇到构图或遮挡问题用图示说明，只读。'
        : '只评审这镜的支撑、遮挡、动作动机与实拍可行性，告诉我最值得调整的一处。只读。',
    ],
  }
  const [intent, goal] = goals[action]!
  const { marker: m, doc } = frame
  return {
    intent,
    text: [
      '本次只针对「' +
        m.name +
        '」 · ' +
        m.frame +
        ' 帧 · v' +
        doc.revision +
        '（场景 ' +
        doc.id +
        '，分镜 ' +
        m.id +
        '，相机 ' +
        m.camera_object_id +
        '，' +
        (take.mode === 'lit' ? '光影' : '结构') +
        '）。',
      '按这个来源版本查看。写入前读取当前修订，如果来源已变，保留最新手改并从指定版本做备选。不要替换其他镜头。',
      note.trim() ? '我的意见　' + note.trim() : '',
      goal,
    ]
      .filter(Boolean)
      .join('\n'),
  }
}
