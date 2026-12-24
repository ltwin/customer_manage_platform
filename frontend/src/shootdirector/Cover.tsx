import { useContext, useState } from 'react'
import { Tools } from './studioTools.ts'
import { Plus, Pencil, ClipboardList } from 'lucide-react'
import type { SceneDocument } from '../creative-scene/api.ts'
import { type Plan, atMarker } from '../shootdemo/data.ts'
import { Adopted } from '../shootdemo/Sequence.tsx'
import { Preview } from '../shootdemo/Preview.tsx'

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
  const [mode, show] = useState(
    shot.still ? 'still' : tools && scene?.scene.render.mode !== 'lit' ? 'clay' : 'lit',
  )
  const lens = scene && atMarker(scene, shot.marker)?.camera.camera
  return (
    <div className="v8-scroll sp-page">
      <article className="sp-paper v10-cover">
        <section>
          <div className="v10-cover-photo">
            {shot.still && (mode === 'still' || !shot.marker) ? (
              <Adopted shot={shot} />
            ) : shot.marker ? (
              <Preview doc={scene} id={shot.marker} lit={mode !== 'clay'} />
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
                image={mode === 'still' || !shot.marker ? shot.still : undefined}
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
            ['现场准备', shot.need],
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
