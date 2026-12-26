import { studioDemo } from '../shootbinding/version.ts'
import { aspectOf } from '../creative-scene/cameraOptics.ts'
import { performance as assess } from '../shootstudio/performance.ts'
import { useEffect, useState } from 'react'
import { loadBody, male, female } from '../shootpose/body.ts'
import type { BodyRig } from '../shootpose/body.ts'
import { shownIn } from '../creative-scene/objects/shadowBudget.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import type { atMarker } from '../shootdemo/data.ts'
import { projection, frameEdges } from './geometry.ts'
import type { Take } from './takes.ts'

type Shot = NonNullable<ReturnType<typeof atMarker>>
type Subject = { rig: BodyRig; actor: SceneObject }

type Props = {
  shot: Shot
  take: Take
  heights: Record<string, string>
  measure: (id: string, value: string) => void
  note: string
  record?: (newNote: string) => void
}

function CheckBody({ shot, take, heights, measure, note, record }: Props) {
  const [people, set] = useState<Subject[]>()
  const [invalid, fail] = useState(false)
  useEffect(() => {
    let alive = true
    const shown = shownIn(shot.frame.objects)
    void Promise.all(
      shot.frame.objects.flatMap((actor) => {
        const key = actor.model?.builtin
        if (!shown(actor.id) || (key !== male && key !== female)) return []
        return [loadBody(key).then((rig) => ({ rig, actor }))]
      }),
    )
      .then((value) => {
        if (alive) set(value)
      })
      .catch(() => {
        if (alive) fail(true)
      })
    return () => {
      alive = false
    }
  }, [shot.frame.objects])
  if (invalid || shot.problem) return <p>未能读取绑定和骨骼。</p>
  if (!people) return <p>正在读取骨架…</p>
  if (!people.length) return <p>当前镜头没有可核对的内置素体。</p>
  const check = projection(shot.frame, shot.camera.id, shot.m.frame)
  const rows = people.map(({ actor, rig }) => {
    const key = take.document + '/' + actor.id
    const cm = heights[key] ?? (take.headwear ? String(Math.round(1000 * take.headwear) / 10) : '')
    const extra = Number(cm) / 100
    const { points, distance, projected } = check(rig, actor, extra)
    const crown = projected.headwear ?? projected.crown
    const top =
      frameEdges([projected.crown, crown]) ||
      (crown === 'behind' ? '超出相机取景范围' : '距上沿约 ' + Math.round(crown[1] * 10) / 10 + '%')
    const tips = Object.keys(points).filter((k) => k.startsWith('prop_'))
    const crop = frameEdges(tips.map((k) => projected[k]))
    const below = tips.some((k) => points[k].y < -0.02)
    const prop = tips.length ? (crop || '均在画内') + (below ? ' · 低于地面' : '') : ''
    const retreat =
      distance.toFixed(2) + ' m' + (take.retreat && distance > take.retreat ? ' · 超出限制' : '')
    const label = extra > 0 ? '头饰' : '头顶'
    const evidence = [
      people.length > 1 ? actor.name : '',
      '水平退距 ' + retreat,
      (extra > 0 ? '头饰高出头顶 ' + cm + ' cm，' : '头顶') + top,
      prop ? '道具端点' + prop : '',
    ]
      .filter(Boolean)
      .join('，')
    const motion =
      studioDemo && shot.camera.camera
        ? assess(check, rig, actor, aspectOf(shot.camera.camera.aspect ?? '3:2'))
        : undefined
    return { actor, key, cm, top, prop, crop, below, retreat, label, evidence, motion }
  })
  const evidence = '画面估算　' + rows.map((r) => r.evidence).join('。') + '。'
  const included = note.includes(evidence)
  return (
    <div className="sr-geometry">
      {rows.map(({ actor, key, cm, top, label, prop, crop, below, retreat, motion }) => (
        <div key={key}>
          {people.length > 1 && <b>{actor.name}</b>}
          <label>
            头饰高出头顶{' '}
            <input
              type="number"
              step="1"
              min="0"
              max="200"
              placeholder="0"
              aria-label={people.length > 1 ? actor.name + '头饰高度' : '头饰高度'}
              value={cm}
              onChange={(e) =>
                measure(
                  key,
                  e.target.value === '' ? '' : String(Math.min(200, Math.max(0, e.target.valueAsNumber))),
                )
              }
            />{' '}
            cm
          </label>
          <dl>
            <div>
              <dt>水平退距</dt>
              <dd>{retreat}</dd>
            </div>
            <div>
              <dt>{label}</dt>
              <dd data-alert={!top.startsWith('距')}>{top}</dd>
            </div>
            {prop && (
              <div>
                <dt>道具两端</dt>
                <dd data-alert={!!crop || below}>{prop}</dd>
              </div>
            )}
            {motion && (
              <>
                <div>
                  <dt>脚距</dt>
                  <dd>{motion.metrics.stance_cm} cm</dd>
                </div>
                <div>
                  <dt>肩胯夹角</dt>
                  <dd>{motion.metrics.axis_gap_deg}°</dd>
                </div>
                <div>
                  <dt>左右屈膝</dt>
                  <dd>{motion.metrics.knees_deg.join('° / ')}°</dd>
                </div>
                <div>
                  <dt>躯干倾斜</dt>
                  <dd>{motion.metrics.torso_lean_deg}°</dd>
                </div>
              </>
            )}
          </dl>
          {motion?.cautions.map((m, i) => (
            <small key={i}>{m}</small>
          ))}
        </div>
      ))}
      <small>按当前机位估算。左右按画宽，上下按画高。仅检查端点，遮挡与实物轮廓请看图核对。</small>
      {record && (
        <button
          className="sr-use-readings"
          type="button"
          disabled={included}
          onClick={() => record([note.trimEnd(), evidence].filter(Boolean).join('\n'))}
        >
          {included ? '已带入本版意见' : '把读数带入意见'}
        </button>
      )}
    </div>
  )
}

export function ShotCheck(props: Props) {
  const [open, reveal] = useState(false)
  return (
    <details className="sr-intent" onToggle={(e) => reveal(e.currentTarget.open)}>
      <summary>{studioDemo ? '动作、退距与画面边缘' : '检查退距、头饰与道具裁切'}</summary>
      {open && <CheckBody {...props} />}
    </details>
  )
}
