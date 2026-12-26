import { useEffect, useMemo, useState } from 'react'
import { aspectOf } from '../creative-scene/cameraOptics.ts'
import { cameraDefaults } from '../creative-scene/state/cameraDefaults.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import { Preview } from '../shootdemo/Preview.tsx'
import { atMarker } from '../shootdemo/data.ts'
import { Modes } from '../shootdemo/ShotModes.tsx'
import { isLit, sameSequence, type Frame } from '../shootdirector/data.ts'
import { useExposure } from '../shootdirector/useExposure.ts'
import { loadBody, male, female } from '../shootpose/body.ts'
import { ReviewDialog } from '../shootroom/Proof.tsx'
import { projection } from '../shootroom/geometry.ts'
import { performance } from './performance.ts'

function framing(frame: Frame) {
  const view = atMarker(frame.doc, frame.marker.id)
  if (!view || view.problem) return
  const optics = { ...cameraDefaults, ...view.camera.camera }
  const world = view.world(view.camera.id)
  return {
    optics,
    key: [optics.focal_mm, optics.sensor_mm, optics.aspect, ...world.elements.map((n) => n.toFixed(5))].join(
      '/',
    ),
  }
}

// Interpret only the visible built-in actors. Missing measurement data must
// never prevent a photographer from choosing an alternate.
async function movement(f: Frame) {
  const view = atMarker(f.doc, f.marker.id)
  if (!view || view.problem || !view.camera.camera) return []
  const project = projection(view.frame, view.camera.id, view.m.frame)
  const visible = shownIn(view.frame.objects)
  const aspect = aspectOf(view.camera.camera.aspect ?? '3:2')
  return Promise.all(
    view.frame.objects.flatMap((actor) => {
      const id = actor.model?.builtin
      if (!visible(actor.id) || (id !== male && id !== female)) return []
      return [
        loadBody(id).then((rig) => {
          const { metrics: m } = performance(project, rig, actor, aspect)
          return {
            id: actor.id,
            name: actor.name,
            summary:
              '肩胯夹角 ' +
              m.axis_gap_deg +
              '°　·　屈膝 左 ' +
              m.knees_deg[0] +
              '° / 右 ' +
              m.knees_deg[1] +
              '°',
            hint: m.near_neutral
              ? '轮廓接近自然站姿'
              : m.full_body
                ? '髋位偏移约 ' + m.hip_shift_pct + '% 身高'
                : '局部取景',
          }
        }),
      ]
    }),
  )
}

type SideProps = {
  options: Frame[]
  selected: Frame
  side: string
  lit: boolean
  choose: (id: string) => void
  focus: (f: Frame) => void
}
function Side({ options, selected, side, lit, choose, focus }: SideProps) {
  const { marker, doc } = selected
  const view = framing(selected)
  const reading = useExposure(lit ? selected : undefined)
  const [metrics, report] = useState<Awaited<ReturnType<typeof movement>>>()
  useEffect(() => {
    if (lit) return
    let live = true
    void movement(selected)
      .then((value) => {
        if (live) report(value)
      })
      .catch(() => {
        if (live) report([])
      })
    return () => {
      live = false
    }
  }, [selected, lit])
  return (
    <figure>
      <label>
        <span>{side}</span>
        <select aria-label={side + ' 版'} value={marker.id} onChange={(e) => choose(e.target.value)}>
          {options.map((t) => (
            <option key={t.marker.id} value={t.marker.id}>
              {t.marker.name} · {t.marker.frame} 帧
            </option>
          ))}
        </select>
      </label>
      <Preview doc={doc} id={marker.id} lit={lit} />
      <figcaption>
        <b>{view ? view.optics.focal_mm + ' mm　' + view.optics.aspect : '机位不可用'}</b>
        <button disabled={!view} onClick={() => focus(selected)}>
          在选片台查看
        </button>
      </figcaption>
      {lit ? (
        <small>
          {reading
            ? ['亮度中位 ' + reading.middle, reading.regions].filter(Boolean).join(' · ')
            : '正在核对光影…'}
        </small>
      ) : (
        metrics?.map((m) => (
          <small key={m.id}>
            {metrics.length > 1 ? m.name + '　' : ''}
            {m.summary}
            <br />
            {m.hint}
          </small>
        ))
      )}
    </figure>
  )
}

type Props = { frame: Frame; close: () => void; focus: (f: Frame, lit: boolean) => void }
export function VariantReview({ frame, close, focus }: Props) {
  const options = useMemo(() => sameSequence(frame).filter((f) => !!atMarker(f.doc, f.marker.id)), [frame])
  const second = frame.marker.variant_of ? frame : options.find((f) => f.marker.id !== frame.marker.id)
  const other = options.filter((f) => f.marker.id !== second?.marker.id)
  const first = (second && isLit(second) && other.find(isLit)) || other[0]
  const [a, left] = useState(first?.marker.id ?? '')
  const [b, right] = useState(second?.marker.id ?? '')
  const [lit, light] = useState(!!first && !!second && isLit(first) && isLit(second))
  const A = options.find((f) => f.marker.id === a)
  const B = options.find((f) => f.marker.id === b)
  const same = !!A && !!B && !!framing(A) && framing(A)?.key === framing(B)?.key
  const select = (f: Frame) => focus(f, lit)
  return (
    <ReviewDialog label="分镜对照" close={close}>
      {A && B && a !== b ? (
        <div className="ss-ev ss-versions">
          <div className="ss-pair-bar">
            <span>
              {same ? '同一机位' : '机位或焦段有变化'}　·　场景 v{frame.doc.revision}
            </span>
            <Modes mode={lit ? 'lit' : 'clay'} change={(m) => light(m === 'lit')} />
          </div>
          <section>
            <Side
              side="A"
              options={options}
              selected={A}
              lit={lit}
              focus={select}
              choose={(id) => {
                if (id === b) right(a)
                left(id)
              }}
            />
            <Side
              side="B"
              options={options}
              selected={B}
              lit={lit}
              focus={select}
              choose={(id) => {
                if (id === a) left(b)
                right(id)
              }}
            />
          </section>
        </div>
      ) : (
        <p role="status">这一镜还没有可对照的备选。</p>
      )}
    </ReviewDialog>
  )
}
