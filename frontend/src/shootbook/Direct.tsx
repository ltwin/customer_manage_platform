import { fromDocument } from '../creative-scene/shots/address.ts'
import {liveSourceKey} from '../creative-scene/shots/source.ts'
import { visualDemo } from '../shootbinding/version.ts'
import { useContext } from 'react'
import { MessagesSquare, ScanEye, ClipboardList, Sparkles } from 'lucide-react'
import { Ask } from '../shootdirector/studioTools.ts'
import { Button } from '../shootplan/ui/components.tsx'
import type { Book } from './useBook.ts'
import { sequence, minute, windowMinutes } from './schedule.ts'
import type { Shot } from '../shootdemo/data.ts'
import { atMarker } from '../shootdemo/data.ts'
import { sourceKey } from '../shootplan/sources.ts'

const tasks = {
  full: [
    'cosplay-shoot-planning',
    '请全程负责创意、分镜、试灯和现场安排，沿用已有成果。造型、方向、选片、付费和外发由我拍板，其余请自主推进。',
  ],
  arrange: ['shoot-handoff', '结合现场时间和换灯成本，哪几镜值得优先保留？先给我建议，确认后再改。'],
  focus: [
    'shoot-adjust',
    '请接手这一镜，读最新场景与手改，结合我的批注和现场反馈给出改法。保留原机位和已采用画面，等我同意再在同一场景派生备选。',
  ],
  review: [
    'shoot-sequence',
    '请以摄影指导的视角看整组画面，按叙事顺序比较，指出最有价值的一处调整和可以保留的部分。只审片。',
  ],
} as const

export function Direct({ b, shot, review = false }: { b: Book; shot?: Shot; review?: boolean }) {
  const ask = useContext(Ask)
  const { host, plan } = b
  async function start(kind: keyof typeof tasks) {
    if (!(await b.flush())) return
    const [skill, task] = tasks[kind]
    const limit = windowMinutes(plan)
    const ambiguous =
      host.canvas.nodes.filter((n) => String(n.metadata.type_key) === 'photo.shoot_plan').length > 1
    const context = [
      visualDemo && kind === 'review' ? '有值得调整的画面关系时，画一张构图示意图帮助对照。' : '',
      '请先读画布和《' + b.view?.title + '》' + (ambiguous ? '（' + host.id + '）' : '') + '。',
      limit ? '拍摄窗口 ' + limit + ' 分钟。' : '',
    ]
    const ordered = sequence(plan, 'story')
    if (ordered.length) context.push('叙事顺序：' + ordered.map((s) => s.name).join(' / '))
    let scene
    if (shot) {
      const source = b.sources[sourceKey(shot)]
      const live = b.sources[liveSourceKey(shot)]
      const marker = atMarker(live, shot.marker)
      context.push(
        '仅处理第 ' + (ordered.findIndex((s) => s.id === shot.id) + 1) + ' 镜「' + shot.name + '」。',
        shot.cue && '当前口令：' + shot.cue,
        shot.performer ? '出镜者反馈：' + shot.performer : '',
      )
      if (source && marker) {
        context.push(
          '已选第 ' +
            marker.m.frame +
            ' 帧，' +
            (source.revision === live.revision ? '已与场景同步。' : '场景有更新，请先比较。'),
        )
        scene = {
          documentID: live.id,
          shot:live.shot_id?fromDocument(live):undefined,
          title: shot.name,
          objectIDs: [marker.camera.id],
          names: [marker.camera.name],
        }
      }
    }
    if (kind === 'arrange')
      context.push(
        '现场顺序：' +
          sequence(plan, 'field')
            .map((s) => s.name + ' ' + (minute(s) ?? '待估') + ' 分')
            .join(' / '),
      )
    const chosen = kind === 'review' || kind === 'full' ? ordered : shot ? [shot] : []
    const images = chosen
      .flatMap((s) => {
        const id = s.still || s.lit || s.clay || b.board.refs.find((r) => r.id === s.reference)?.source
        const node =
          id &&
          host.canvas.nodes.find((n) => n.data.content_revision_id === id && n.content?.kind === 'image')
        return node ? [node] : []
      })
      .slice(0, 6)
    if (images.length < chosen.length)
      context.push('有 ' + (chosen.length - images.length) + ' 镜未附图，请说明判断依据，不推断未见的画面。')
    host.setAgent(true)
    ask(
      [task, ...context].filter(Boolean).join('\n'),
      images,
      kind === 'focus' && !scene ? 'cosplay-shoot-planning' : skill,
      scene,
    )
  }
  const disabled = !!host.agentState || b.busy
  if (shot)
    return (
      <Button disabled={disabled} icon={<MessagesSquare size={15} />} onClick={() => void start('focus')}>
        和助手讨论这一镜
      </Button>
    )
  if (!review)
    return (
      <Button disabled={disabled} icon={<Sparkles size={15} />} onClick={() => void start('full')}>
        全程委托
      </Button>
    )
  return (
    <div className="bk-row bk-direct">
      <Button disabled={disabled} variant="ghost" onClick={() => void start('full')}>
        全程委托
      </Button>
      <Button
        disabled={disabled}
        variant="ghost"
        icon={<ClipboardList size={15} />}
        onClick={() => void start('arrange')}
      >
        讨论排期
      </Button>
      <Button disabled={disabled} icon={<ScanEye size={15} />} onClick={() => void start('review')}>
        整组审片
      </Button>
    </div>
  )
}
