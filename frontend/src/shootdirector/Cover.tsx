import { ModeImage } from '../shootdemo/ShotModes.tsx'
import { useShotMode } from '../shootdemo/useShotMode.ts'
import { useContext } from 'react'
import { Tools } from './studioTools.ts'
import { Plus, Pencil, ClipboardList } from 'lucide-react'
import type { SceneDocument } from '../creative-scene/api.ts'
import { type Plan, atMarker } from '../shootdemo/data.ts'

export function Cover({
  plan,
  scene,
  edit,
  add,
  brief,
}: {
  plan: Plan
  scene?: SceneDocument
  edit: () => void
  add: () => void
  brief: () => void
}) {
  const tools = useContext(Tools)
  const shot = plan.shots[0]
  const [mode, show] = useShotMode(shot)
  const lens = scene && atMarker(scene, shot.marker)?.camera.camera
  return (
    <div className="v8-scroll sp-page">
      <article className="sp-paper v10-cover">
        <section>
          <div className="v10-cover-photo">
            {shot.still || shot.marker ? (
              <ModeImage shot={shot} scene={scene} mode={mode} />
            ) : (
              <button onClick={edit}>选择分镜来源</button>
            )}
          </div>
          <div className="v10-modes">
            {shot.still && (
              <button aria-pressed={mode === 'still'} onClick={() => show('still')}>
                采用图
              </button>
            )}
            {shot.marker && (
              <>
                <button aria-pressed={mode === 'clay'} onClick={() => show('clay')}>
                  白模
                </button>
                <button aria-pressed={mode === 'lit'} onClick={() => show('lit')}>
                  光影
                </button>
              </>
            )}
          </div>
        </section>
        <section className="v10-page">
          <small>
            01　/　{shot.method?.split(/[：:，\n]/)[0] || '封面'}　
            {lens && ' · ' + lens.focal_mm + ' mm　' + lens.aspect}
            {shot.adopted && ' · 场景 v' + shot.adopted}
          </small>
          <h1>{shot.name}</h1>
          {plan.story && <p>{plan.story}</p>}
          <div className="v10-modes">
            <button className="primary" onClick={edit}>
              <Pencil size={15} /> 编辑分镜
            </button>
            {tools && (shot.still || shot.marker) && (
              <tools.Collect
                name={shot.name}
                documentID={scene?.id}
                revision={scene?.revision}
                markerID={shot.marker}
                image={shot[mode] || undefined}
                lit={mode === 'lit'}
              />
            )}
            <button onClick={brief}>
              <ClipboardList size={16} /> 准备清单
            </button>
            <button onClick={add}>
              <Plus size={16} /> 添加镜头
            </button>
          </div>
          {[
            ['动作口令', shot.cue],
            ['机位与构图', shot.framing],
            ['光位与曝光', shot.light],
            ['现场实物', shot.practical],
            ['合成目标', shot.method.includes('合成') ? shot.composite : undefined],
            ['另拍素材', shot.need],
          ].map(
            ([name, body]) =>
              body && (
                <section key={name}>
                  <h3>{name}</h3>
                  <p>{body}</p>
                </section>
              ),
          )}
        </section>
      </article>
    </div>
  )
}
