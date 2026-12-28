import { referenceStudio, reviewStudio, photographer, visualDemo } from '../shootbinding/version.ts'
import type { Conditions, Task } from '../shootdirector/briefing.ts'

export function roleBrief(b: Conditions) {
  return b.subjects !== '空镜' && !!(b.character || b.research)
}

export function studioGoal(task: Extract<Task, 'idea' | 'compose'>, b: Conditions, selected: boolean) {
  const role =
    b.subjects === '空镜'
      ? ''
      : b.research?.trim()
        ? '先核对画布已确认的角色卡和当前修订，沿用本次造型。缺少适用卡时，先沟通服装差异并建画布卡。'
        : (roleBrief(b) ? '先准备角色卡。' : '有明确角色时，') +
          '先核对画布和已有库卡。缺卡则先研究造型、筛选可信参考图，整理外貌。需要三视图请把生成方案发给我选模型。建好画布角色卡后再提出拍法，先不入个人库。'
  if (referenceStudio)
    return '沿用已确认的镜数、逐镜制作方式和本人指定的镜头与构图。未指定的参数由你设计。缺少制作方式确认时先发多行选择卡。确认后先核对分镜参考，按授权补查，再规划。' + role
  if (reviewStudio)
    return role + '先讨论情绪、风格和组照关系，用 propose_shots 确认画幅及逐镜意图。暂不搭景。'
  if (photographer)
    return (
      role + (task === 'idea' ? '先讨论情绪与拍法，按委托直接试摆。' : '沿用同一场景试摆白模，交给我选。')
    )
  const goal =
    task === 'idea'
      ? visualDemo
        ? '和我讨论拍摄创意，适合看图时在对话里画构图草图。先由我决定，再搭景。'
        : '和我讨论拍摄创意，在画布写两种有区别的拍法，等我决定再搭景。'
      : (selected ? '沿用选定创意的最新内容。' : '') +
        '按委托在一个布景设计可编辑分镜。有创意分歧先跟我讨论。' +
        (b.subjects === '空镜' ? '只拍环境。' : '先试摆再完成一组，核对动作、机位与裁切。') +
        '只做白模，不生成效果图。'
  return role + goal
}
