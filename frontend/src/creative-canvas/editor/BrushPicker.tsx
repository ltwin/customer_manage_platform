import { useState } from 'react'
import { brushName, withBrushColor, type BrushHint } from './brushHints.ts'
import './brushPicker.css'

type Props = {
  hints: BrushHint[]
  partial?: boolean
  take: (hint: BrushHint) => boolean | undefined
  preview?: boolean
}

export function BrushPicker({ hints, partial, take, preview }: Props) {
  const [picked, setPicked] = useState('')
  if (!hints.length && !partial) return null
  function apply(hint: BrushHint) {
    setPicked(take(hint) ? '已取用 ' + brushName(hint) : '请先结束当前操作')
  }
  return <details className="cc-borrow">
    <summary>{preview ? '借用预览中的笔' : '接着画'} · {hints.length} 支笔{partial && '（部分可用）'}</summary>
    <p>{preview ? '取笔会关闭预览，不提交重画。' : '只切换工具，保留当前图层和颜色。'}
      {partial ? '仅列可用设置，旧笔尖和小数可能近似，色带、笔路与随机变化不随笔。' : '不复制笔路。'}</p>
    {hints.map((hint, i) => {
      const s = hint.settings
      return <div className="cc-borrow-row" key={i}>
        <strong>{brushName(hint)}</strong>
        <span>硬度 {s.hardness}% · 流量 {s.flow}% · 不透明度 {s.opacity}%</span>
        <span>间距 {s.spacing}% · 平滑 {s.smoothing}%{s.pressureOpacity && ' · 浓淡压感'}
          {(s.aspect ?? 1) < 1 && ' · ' + ((s.aspect ?? 1) * 100).toFixed(1) + '% / ' + (s.angle_deg ?? 0) + '°' + (s.follow ? ' 随笔' : '')}</span>
        {hint.dynamics && <span>起笔 {hint.dynamics.start_px ?? 0} · 收笔 {hint.dynamics.end_px ?? 0} · 最细 {hint.dynamics.min_width_px ?? 0} px</span>}
        <div>
          <button type="button" className="btn is-compact" onClick={() => apply(withBrushColor(hint))}>取用</button>
          {hint.color && <button type="button" className="btn is-compact" onClick={() => apply(hint)}>
            <i style={{ backgroundColor: hint.color }} />连颜色取用</button>}
        </div>
      </div>
    })}
    {picked && <p role="status">{picked}</p>}
  </details>
}
