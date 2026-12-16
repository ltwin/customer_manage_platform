import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ImageRunTarget } from './agentBlocks.ts'
import type { RegionPreview, SharedSelection } from '../../creative-image/state/editRegion.ts'

type SelectionProps = {
  draft: SharedSelection
  thumbnail?: HTMLCanvasElement
  disabled?: boolean
  onRemove: () => void
  onUsageChange?: (usage: SharedSelection['usage']) => void
}

// 只读取本地附件。显示缩略图、切换红膜或移除时都不触发上传。
export function ImageSelectionAttachment({ draft, thumbnail, disabled, onRemove, onUsageChange }: SelectionProps) {
  const [mode, setMode] = useState<RegionPreview>('red')
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const target = canvas.current
    if (!target || draft.signal.aborted) return
    const { width, height, pixels } = draft.preview(mode, 240)
    target.width = width
    target.height = height
    const context = target.getContext('2d')
    if (!context) return
    context.putImageData(new ImageData(pixels, width, height), 0, 0)
    if (mode === 'red') {
      context.globalCompositeOperation = 'destination-over'
      if (thumbnail) context.drawImage(thumbnail, 0, 0, width, height)
      context.fillStyle = '#888'
      context.fillRect(0, 0, width, height)
    }
  }, [draft, thumbnail, mode])

  const limited = useSyncExternalStore(notify => {
    const signal = draft.signal
    signal.addEventListener('abort', notify)
    return () => signal.removeEventListener('abort', notify)
  }, () => draft.usage) === 'limited'
  return (
    <fieldset style={{ margin: 0, minWidth: 0, padding: 8, border: 0 }}>
      <legend>共享选区</legend>
      <canvas ref={canvas} aria-label={mode === 'red' ? '红色表示选区外' : '白色表示选区内'}
        style={{ display: 'block', width: '100%', maxHeight: 136, objectFit: 'contain' }} />
      <div role="group" aria-label="选区预览" style={{ display: 'flex', gap: 4, marginBlock: 6 }}>
        <button type="button" className="btn is-compact" aria-pressed={mode === 'red'}
          onClick={() => setMode('red')}>红膜</button>
        <button type="button" className="btn is-compact" aria-pressed={mode === 'gray'}
          onClick={() => setMode('gray')}>灰度</button>
        <button type="button" className="btn is-ghost" style={{ marginLeft: 'auto' }} disabled={disabled}
          onClick={() => { draft.remove(); onRemove() }}>移除</button>
      </div>
      <label>
        <input type="checkbox" checked={limited} disabled={disabled} onChange={e => {
          const usage = e.target.checked ? 'limited' : 'reference'
          draft.changeUsage(usage)
          onUsageChange?.(usage)
        }} />
        仅限选区
      </label>
      <div role="status">
        {limited ? '助手只能修改选区内的内容。' : '此选区仅供参考，助手可以修改选区外的内容。'}
      </div>
    </fieldset>
  )
}

export type ImageRunNotice = { documentID: string; runID: string; open: boolean }
export type ImageRunControl = ImageRunTarget & { onRun: (runID: string, open: boolean) => void }

// An activity notification may decorate a layer but never opens a panel.
// Read the real document projection only for an active or explicitly opened run.
export function ImageRunLink({ runID, active, onRun }: {
  runID: string; active: boolean; onRun: ImageRunControl['onRun']
}) {
  return <button type="button" className="btn is-compact" onClick={() => onRun(runID, true)}>
    {active ? '查看图像处理进度' : '查看本轮图像改动'}
  </button>
}
