import { useState } from 'react'
import { Bookmark, Brush, ChevronLeft, ChevronRight, Eraser } from 'lucide-react'
import { useStore } from 'zustand'
import { currentAccount } from './api.ts'
import { brushName, withBrushColor, type SharedBrush } from './brushHints.ts'
import { brushPresets } from './brushPresets.ts'
import type { ImageComposer } from './imageComposer.ts'
import './sharedBrushCard.css'

type Props = {
  account: string
  documentID: string
  composer: ImageComposer
  brushes: SharedBrush[]
}

// One specimen per deliberate share, independent of how many strokes or
// paint calls produced the picture. Only a click changes local tool state.
export function SharedBrushCard({ account, documentID, composer, brushes }: Props) {
  const [index, select] = useState(0)
  const [message, status] = useState('')
  const Preview = useStore(composer, s => s.editor?.selected.documentID === documentID ? s.editor.BrushPreview : undefined)
  const item = brushes[index]!
  const { brush, name, approximate } = item
  const { settings: s, dynamics: d } = brush
  const Icon = brush.tool === 'erase' ? Eraser : Brush
  function move(delta: number) {
    select((index + delta + brushes.length) % brushes.length)
    status('')
  }
  function take(color = false) {
    const editor = composer.getState().editor
    if (currentAccount() !== account || editor?.selected.documentID !== documentID || !editor.takeBrush) {
      status('请先打开分享时的图像文档')
      return
    }
    const ok = editor.takeBrush(color ? brush : withBrushColor(brush))
    status(ok ? '已取用' + (color ? '画笔和颜色' : '，保留当前颜色') : '请先结束当前操作')
  }
  function save() {
    if (currentAccount() !== account) return
    try {
      const added = brushPresets(account).save(item)
      status(added ? '已保存在本机，可从「笔尖设置」取用' : '已在本机预设中')
    } catch {
      status('本机无法保存预设，仍可直接取用')
    }
  }
  return <section className="cc-brush-share" aria-label="助手分享的画笔">
    <div className="cc-share-top">
      <Icon size={14} />
      <span title={approximate ? '只近似手绘效果，不含程序笔路或色带' : undefined}>{approximate ? '手绘近似' : '手绘建议'}</span>
      {brushes.length > 1 && <div className="cc-share-pages">
        <button type="button" className="btn is-icon" aria-label="上一支画笔" onClick={() => move(-1)}><ChevronLeft size={14}/></button>
        <span>{index + 1} / {brushes.length}</span>
        <button type="button" className="btn is-icon" aria-label="下一支画笔" onClick={() => move(1)}><ChevronRight size={14}/></button>
      </div>}
    </div>
    <strong aria-live="polite">{name}</strong>
    {Preview ? <Preview key={'tip-' + index} hint={brush} /> : <p>编辑器就绪后可预览和取用</p>}
    <details key={index}>
      <summary>{brushName(brush, false)}</summary>
      <div className="cc-share-values">
        <span>硬度 {s.hardness}%</span><span>流量 {s.flow}%</span><span>不透明度 {s.opacity}%</span>
        <span>间距 {s.spacing}%</span><span>平滑 {s.smoothing}%</span>{s.pressureOpacity && <span>浓淡压感</span>}
      </div>
      {(s.aspect ?? 1) < 1 && <p>短轴 {+((s.aspect ?? 1) * 100).toFixed(1)}% · {s.angle_deg ?? 0}°{s.follow && ' · 随笔转向'}</p>}
      {d && <div className="cc-share-values">
        <span>起笔 {d.start_px ?? 0} px</span><span>收笔 {d.end_px ?? 0} px</span>
        <span>最细 {d.min_width_px ?? 0} px</span>
      </div>}
      {brush.color && <p>可选前景色 {brush.color}</p>}
    </details>
    <div className="cc-share-actions">
      <button type="button" className="btn is-compact btn-primary" disabled={!Preview} onClick={() => take()}>取用</button>
      {brush.color && <button type="button" className="btn is-compact" disabled={!Preview} onClick={() => take(true)}>
        <i style={{ backgroundColor: brush.color }} />连颜色取用</button>}
      <button type="button" className="btn is-compact" onClick={save} title="保存到当前账号的本机画笔预设">
        <Bookmark size={13}/>保存为预设</button>
    </div>
    {message && <p role="status">{message}</p>}
  </section>
}
