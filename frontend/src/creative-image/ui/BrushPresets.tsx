import { useState } from 'react'
import { X } from 'lucide-react'
import { brushName, withBrushColor, type SharedBrush } from '../../creative-canvas/editor/brushHints.ts'
import { brushPresetKey, brushPresets } from '../../creative-canvas/editor/brushPresets.ts'
import type { BrushController } from './useBrush.ts'

// The panel is remounted on open. Read fresh local values, including any
// suggestions just saved from the conversation in another document.
export function BrushPresets({ account, brush }: { account: string; brush: BrushController }) {
  const [items, setItems] = useState(() => {
    try { return brushPresets(account).list() } catch { return null }
  })
  const [name, setName] = useState('')
  const [colored, setColored] = useState(false)
  const [message, status] = useState('')
  const hint = brush.hint
  if (!hint || !account) return null
  if (!items) return <p className="cc-image-hint">本机预设不可用，仍可手动调笔。</p>
  function save() {
    if (!hint || !name.trim()) return
    const item = { name: name.trim(), brush: colored ? hint : withBrushColor(hint) }
    try {
      const presets = brushPresets(account)
      const added = presets.save(item)
      setItems(presets.list())
      setName('')
      status(added ? '已保存在本机' : '已在本机预设中')
    } catch {
      status('本机无法保存预设')
    }
  }
  function remove(item: SharedBrush) {
    try {
      setItems(brushPresets(account).remove(item))
      status('已从本机预设移除')
    } catch {
      status('本机无法移除预设')
    }
  }
  return <details className="cc-my-brushes">
    <summary>我的预设{items.length > 0 && ' · ' + items.length}</summary>
    <div className="cc-my-brush-save">
      <input maxLength={48} placeholder="给当前笔刷命名" aria-label="预设名称" value={name}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === 'Enter') { e.preventDefault(); save() } }} />
      {hint.color && <label className="cc-image-check">
        <input type="checkbox" checked={colored} onChange={e => setColored(e.target.checked)} />带色
      </label>}
      <button type="button" className="btn is-compact" disabled={!name.trim()} onClick={save}>保存</button>
    </div>
    {message && <span role="status">{message}</span>}
    {items.map(item => <div key={brushPresetKey(item)} className="cc-my-brush-row">
      <button type="button" className="btn" aria-label={'取用预设 ' + item.name}
        onClick={() => brush.takeBrush(withBrushColor(item.brush))}>
        <strong>{item.name}</strong><span>{brushName(item.brush, false)}</span>
      </button>
      {item.brush.color && <button className="btn is-icon" type="button" title="连颜色取用"
        aria-label={'连颜色取用 ' + item.name} onClick={() => brush.takeBrush(item.brush)}>
        <i className="cc-brush-color" style={{ backgroundColor: item.brush.color }} />
      </button>}
      <button className="btn is-icon" type="button" title="移除本机预设" aria-label={'移除预设 ' + item.name}
        onClick={() => remove(item)}><X size={13} /></button>
    </div>)}
  </details>
}
