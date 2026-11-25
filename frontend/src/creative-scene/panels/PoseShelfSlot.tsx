import type { SceneObject } from '../api.ts'
import type { Selection } from '../input/selection.ts'
import { summaryOf } from '../models/catalog.ts'
import type { SceneModel } from '../models/cache.ts'
import { hasSkeleton } from '../modes/modes.ts'

export type PoseShelfSlotProps = {
  objects: readonly SceneObject[]
  selection: Selection
  models: Readonly<Record<string, SceneModel>>
  readOnly: boolean
  /** Future application must explicitly target a character. */
  onSelectObject?: (objectID: string) => void
}

export function PoseShelfSlot({ objects, selection, models, readOnly, onSelectObject }: PoseShelfSlotProps) {
  const characters = objects.filter((o) => hasSkeleton(o, summaryOf(models, o.model)))
  return (
    <section className="cc-scene-pose-shelf" aria-label="姿态架">
      <h3>带骨骼的角色 · {characters.length}</h3>
      {characters.length ? (
        <div className="cc-scene-pose-characters" role="group" aria-label="带骨骼的角色">
          {characters.map((o) => (
            <button key={o.id} type="button" className="btn" disabled={!onSelectObject} aria-pressed={selection.selected.includes(o.id)} onClick={() => onSelectObject?.(o.id)}>
              {o.name || '未命名角色'}
            </button>
          ))}
        </div>
      ) : <p>场景中还没有带骨骼的角色。</p>}
      {readOnly && <small>当前场景只读。</small>}
      <p>姿态架预留给姿态库。套用时可将姿态拖到具体角色上并检查骨骼兼容性，或搜索并确认目标角色。每次套用都需要指定目标。</p>
    </section>
  )
}
