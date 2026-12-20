import { useContext, useState } from 'react'
import { Box, ChevronLeft, ChevronRight, Layers, Sparkles } from 'lucide-react'
import { EditorContext } from '../../agent/host.ts'
import type { CompositionTools } from '../useComposition.ts'
import { MeshPanel } from '../proxy/MeshPanel.tsx'
import { VolumePanel } from './VolumePanel.tsx'
import { LightPanel, MapPanel } from './MapPanel.tsx'
import { SubjectAssistant } from './SubjectAssistant.tsx'
import { SourceRow } from './SourceControls.tsx'
import { activeRig } from '../proxy/geometry.ts'
import { lightState, normalBalance, shadowShape, taskStates } from './sourceState.ts'
import { applyTool } from './tools.ts'
import './subject.css'

type Props = { c: CompositionTools; ids: string[] }

export function SubjectShortcuts({ c, ids }: Props) {
  const host = useContext(EditorContext)
  const all = ids.length > 1
  const [problem, setProblem] = useState('')
  const apply = () => {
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
        <button aria-label="本机光影建议" onClick={() => c.openSubject('assistant')}>
          本机建议
        </button>
        <button onClick={() => host?.open('请检查所选主体的投影与受光，保留已有灯光，告诉我哪里需要调整。')}>
          <Sparkles />
          问助手
        </button>
      </div>
      {all ? (
        <>
          <button className="cx-wide" onClick={apply}>
            <Box />
            批量拟合体积
          </button>
          <small role="status">{problem}</small>
        </>
      ) : (
        <>
          <SourceRow c={c} source="mesh" />
          {activeRig(c.entry!) && (
            <button className="sx-summary" onClick={() => c.enterProxy()}>
              编辑代理 <span>Tab ↓</span>
              <ChevronRight />
            </button>
          )}
          <SourceRow c={c} source="normal" />
          {activeRig(c.entry!) && (
            <button className="sx-summary" onClick={() => c.openSubject('normal')} aria-label="调整受光方式">
              受光方式<span>{normalBalance(c.entry!).text}</span>
              <ChevronRight />
            </button>
          )}
          <div className="sx-destinations">
            <button aria-label="投影形体" onClick={() => c.openSubject('volume')}>
              投影<span>{c.entry!.flags.cast ? shadowShape(c) : '已关闭'}</span>
              <ChevronRight />
            </button>
            <button aria-label="主体受光" onClick={() => c.openSubject('light')}>
              受光<span>{lightState(c)}</span>
              <ChevronRight />
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function SubjectTabs({ c }: { c: CompositionTools }) {
  const state = taskStates(c)
  return (
    <div className="cx-segment sx-tabs sx-top" role="group" aria-label="主体光影设置">
      {(
        [
          ['volume', '投影'],
          ['mesh', '模型'],
          ['light', '受光'],
          ['normal', '法线'],
          ['assistant', '建议'],
        ] as const
      ).map(([key, title]) => {
        const action = key === 'mesh' || key === 'normal' ? state[key] : ''
        return (
          <button
            key={key}
            aria-pressed={c.subjectTab === key}
            title={action || title}
            onClick={() => c.openSubject(key)}
          >
            {title}
            {action && <i aria-hidden="true" className="px-dot" />}
          </button>
        )
      })}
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
        {ids.length === 1 && <SubjectTabs c={c} />}
        {tab === 'mesh' ? (
          <MeshPanel key={ids[0]} c={c} />
        ) : tab === 'volume' ? (
          <VolumePanel c={c} />
        ) : tab === 'light' ? (
          <LightPanel key={ids[0]} c={c} />
        ) : tab === 'normal' ? (
          <MapPanel key={ids[0]} c={c} />
        ) : (
          <SubjectAssistant c={c} ids={ids} />
        )}
      </section>
    </>
  )
}
