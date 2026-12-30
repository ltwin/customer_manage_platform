import { useStore } from 'zustand'
import { DarkroomSelect } from '../creative-canvas/components/DarkroomSelect.tsx'
import type { EditorStore } from './state/sceneStore.ts'
import type { Engine } from './render/engines.ts'
import { looks, lookOf, chooseLook } from './lookOptions.ts'

export function ViewLooks({ ui, compact, engine }: { ui: EditorStore; compact: boolean; engine: Engine }) {
  const display = useStore(ui, (s) => s.display)
  const preference = useStore(ui, (s) => s.viewEngine)
  const current = lookOf(display ?? 'solid', preference ?? engine)
  if (compact)
    return (
      <DarkroomSelect
        size="sm"
        className="cc-view-looks"
        ariaLabel="显示模式"
        title="主视口显示 · 不改拍摄参数"
        value={current}
        options={looks}
        onChange={(v) => chooseLook(ui, v)}
      />
    )
  return (
    <div className="cc-scene-shading" role="group" aria-label="显示模式">
      {looks.map(({ value, label, subtitle }) => (
        <button
          type="button"
          key={value}
          className="btn"
          aria-pressed={current === value}
          title={subtitle}
          onClick={() => chooseLook(ui, value)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
