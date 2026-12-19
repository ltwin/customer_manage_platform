import { useState } from 'react'
import { Box, ChevronLeft, ChevronRight, Layers, Sparkles, Sun } from 'lucide-react'
import { isLit } from '../document.ts'
import type { CompositionTools } from '../useComposition.ts'
import { VolumePanel } from './VolumePanel.tsx'
import { MapPanel } from './MapPanel.tsx'
import { SubjectAssistant } from './SubjectAssistant.tsx'
import { applyTool } from './tools.ts'
import './subject.css'

type Props = { c: CompositionTools; ids: string[] }

export function SubjectShortcuts({ c, ids }: Props) {
  const e = c.entry!
  const all = ids.length > 1
  const [problem, setProblem] = useState('')
  const modes = { card: '平面', volume: '体积', linked: '手工' }
  const mode =
    e.subject?.proxyMode ??
    (c.objects.some((o) => c.doc.entries[o.id]?.proxyFor === c.active!.id) ? 'linked' : 'card')
  const volume = all ? '批量拟合' : modes[mode] + '投影'
  const count =
    c.objects.filter((o) => o.light && o.visible && isLit(e, o.id)).length +
    (c.hasSun && isLit(e, 'environment:sky') ? 1 : 0)
  const job = c.jobs?.tasks[ids[0]]
  const state = job
    ? job.status === 'candidate'
      ? '待采用'
      : job.status === 'ready'
        ? '待确认'
        : job.status === 'running'
          ? '生成中'
          : '查看任务'
    : ''
  const apply = () => {
    if (!all) return c.openSubject('volume')
    try {
      c.patch(ids, (e, id) => applyTool(e, { name: 'fit_volume', args: { subject: id } }), '批量拟合体积')
      setProblem('已按各自轮廓拟合。保留各项投影开关，单选可微调。')
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '请检查蒙版')
    }
  }
  return (
    <div className="sx-entry">
      <div className="cx-row sx-title">
        <strong>主体光影</strong>
        <button onClick={() => c.openSubject('assistant')}>
          <Sparkles />
          {c.jobs?.agent ? '查看建议' : '光影助手'}
        </button>
      </div>
      <div className="cx-row cx-equal">
        <button aria-label={all ? '批量拟合体积' : '投影形体'} onClick={apply}>
          <Box />
          {volume}
          <ChevronRight />
        </button>
        {!all && (
          <button aria-label="主体受光" onClick={() => c.openSubject('light')}>
            <Sun />
            {state || (count && !e.subject?.muted ? count + ' 盏灯' : '主体受光')}
            <ChevronRight />
          </button>
        )}
      </div>
      {all && <small role="status">{problem}</small>}
    </div>
  )
}

export function SubjectPanel({ c, ids }: Props) {
  const tab = c.subjectTab
  const title = ids.length === 1 ? c.active!.name : ids.length + ' 个主体'
  return (
    <>
      <div className="sx-head">
        <button aria-label="返回合成属性" onClick={() => c.openSubject()}>
          <ChevronLeft />
          <Layers />
          合成属性
        </button>
        <strong title={title}>{title}</strong>
      </div>
      <section className="sx-body" inert={ids.length === 1 && c.locked(ids[0])}>
        {ids.length === 1 && (
          <div className="cx-segment sx-tabs sx-top">
            <button aria-pressed={tab === 'volume'} onClick={() => c.openSubject('volume')}>
              <Box />
              体积
            </button>
            <button aria-pressed={tab === 'light'} onClick={() => c.openSubject('light')}>
              <Sun />
              受光
            </button>
            <button aria-pressed={tab === 'assistant'} onClick={() => c.openSubject('assistant')}>
              <Sparkles />
              助手
            </button>
          </div>
        )}
        {tab === 'volume' ? (
          <VolumePanel c={c} />
        ) : tab === 'light' ? (
          <MapPanel c={c} />
        ) : (
          <SubjectAssistant c={c} ids={ids} />
        )}
      </section>
    </>
  )
}
