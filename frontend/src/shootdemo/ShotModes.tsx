import type { Shot } from './data.ts'
import type { SceneDocument } from '../creative-scene/api.ts'
import { Adopted } from './Sequence.tsx'
import { Preview } from './Preview.tsx'

const labels = { clay: '结构', lit: '光影', still: '成图' }
export type TakeView = keyof typeof labels
export function Modes({
  mode,
  change,
  final = false,
}: {
  mode: TakeView
  change: (v: TakeView) => void
  final?: boolean
}) {
  return (
    <div className="sd-view-switch" role="group" aria-label="查看分镜">
      {(['clay', 'lit', 'still'] as const).map((k) =>
        k === 'still' && !final ? null : (
          <button type="button" key={k} aria-pressed={mode === k} onClick={() => change(k)}>
            {labels[k]}
          </button>
        ),
      )}
    </div>
  )
}
export function ModeImage({ shot, scene, mode }: { shot: Shot; scene?: SceneDocument; mode: TakeView }) {
  const id = shot[mode]
  if (id) return <Adopted shot={{ ...shot, still: id }} />
  return <Preview doc={scene} id={shot.marker} lit={mode === 'lit'} />
}
