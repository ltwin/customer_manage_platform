import { useId, useState } from 'react'
import {
  cameraLabel,
  describeLamp,
  distance,
  stageAxes,
  strengthLabel,
  typeLabel,
  type ShotFacts,
} from './facts.ts'
import './lightPlan.css'

type XY = { x: number; z: number }
const spaced = (pos: XY) => Math.max(Math.abs(pos.x), Math.abs(pos.z))
const code = (n: number) => String(n + 1).padStart(2, '0')
const deg = (v: XY) => (Math.atan2(v.x, v.z) * 180) / Math.PI

/** Looking along the shooting axis: top of diagram is the far side.
 * A directional light uses an arrow at the edge, not a fake lamp position. */
export function LightPlan({ facts: f, compact = false }: { facts: ShotFacts; compact?: boolean }) {
  const id = useId().replaceAll(':', '')
  const [hover, focus] = useState(-1)
  const { project, look, overhead } = stageAxes(f)
  const eye = project(f.camera)
  const people = f.people.map((p) => project(p.at))
  const lamps = f.lamps.map((l) => (l.at ? project(l.at) : undefined))
  const horizontalMax = Math.max(
    1,
    spaced(eye),
    ...people.map(spaced),
    ...lamps.map((p) => (p ? spaced(p) : 0)),
  )
  const metres = Math.ceil(horizontalMax * 2) / 2,
    scale = 79 / metres
  const point = (p: XY) => [166 + p.x * scale, 105 - p.z * scale] as const
  const [cx, cy] = point(eye)
  const tick = metres > 10 ? 5 : metres > 4 ? 2 : metres < 2 ? 0.5 : 1
  const lightName = (n: number) => code(n) + ' · ' + f.lamps[n].name
  return (
    <section className={'sd-light' + (compact ? ' compact' : '')} aria-label="灯位与机位">
      <div className="sd-diagram">
        <svg viewBox="0 0 332 219" aria-label="灯位俯视图" role="img">
          <defs>
            <pattern
              id={id + 'grid'}
              width={scale * tick}
              height={scale * tick}
              patternUnits="userSpaceOnUse"
              x={166}
              y={105}
            >
              <path
                d={'M0 0H' + scale * tick + 'M0 0V' + scale * tick}
                fill="none"
                stroke="#829993"
                opacity=".4"
                strokeWidth="1"
              />
            </pattern>
            <marker
              id={id + 'tip'}
              viewBox="0 0 10 10"
              refX={9}
              refY={5}
              markerWidth="5"
              markerHeight="5"
              orient="auto"
            >
              <path d="M0 0L10 5L0 10L3 5Z" fill="#e0a354" />
            </marker>
          </defs>
          <rect width="332" height="219" rx="10" fill="#192825" />
          <rect width="332" height="219" rx="10" fill={'url(#' + id + 'grid)'} />
          <text x="13" y="19">
            俯视 · {overhead ? '世界 −Z 朝上' : '画面远侧 ↑'}
          </text>
          <text x="319" y="19" textAnchor="end">
            每格 {distance(tick)}
          </text>
          {!overhead && (
            <path
              d={`M${cx},${cy}v${-Math.max(0, cy - 30)}`}
              stroke="#80cebd"
              strokeWidth="1.2"
              strokeDasharray="3 4"
            />
          )}
          {!people.length && <circle cx="166" cy="105" r="4" fill="none" stroke="#c6d4cf" />}
          {f.lamps.map((l, i) => {
            const dir = l.axis ? look(l.axis) : undefined
            const len = dir ? Math.hypot(dir.x, dir.z) : 0
            const from =
              lamps[i] ??
              (dir && len > 0.01
                ? { x: (-dir.x * metres) / len, z: (-dir.z * metres) / len }
                : { x: 0, z: metres })
            const [x, y] = point(from)
            const span =
              l.kind === 'directional' ? 55 : Math.min(56, Math.max(17, spaced(from) * scale * 0.72))
            const tx = x + (dir && len > 0.01 ? (dir.x / len) * span : 0),
              ty = y - (dir && len > 0.01 ? (dir.z / len) * span : 0)
            const active = hover < 0 || hover === i
            return (
              <g
                key={i}
                opacity={active ? 1 : 0.38}
                onMouseEnter={() => focus(i)}
                onMouseLeave={() => focus(-1)}
              >
                <title>
                  {lightName(i)} · {describeLamp(l, f)}
                </title>
                {dir && len > 0.01 && (
                  <path
                    d={`M${x} ${y}L${tx} ${ty}`}
                    stroke="#e0a354"
                    strokeWidth="1.8"
                    strokeDasharray={l.kind === 'directional' ? '4 3' : undefined}
                    markerEnd={'url(#' + id + 'tip)'}
                  />
                )}
                <g transform={`translate(${x} ${y}) rotate(${dir ? deg(dir) : 0})`}>
                  {l.kind === 'area' ? (
                    <rect
                      x="-11"
                      y="-3"
                      width="22"
                      height="6"
                      rx="2"
                      fill={l.color}
                      stroke="#edb574"
                      strokeWidth="2"
                    />
                  ) : (
                    <circle
                      r="5"
                      fill={l.kind === 'directional' ? '#192825' : l.color}
                      stroke="#edb574"
                      strokeWidth="2"
                    />
                  )}
                </g>
                <text
                  x={x + (x < 166 ? -15 : 15)}
                  y={y + 4}
                  textAnchor={x < 166 ? 'end' : 'start'}
                  className="sd-warm"
                >
                  {code(i)}
                </text>
              </g>
            )
          })}
          {people.map((p, i) => {
            const [x, y] = point(p)
            return (
              <g key={i} transform={`translate(${x} ${y})`}>
                <title>{f.people[i].name}</title>
                <circle r="9" stroke="#f2f7f1" strokeWidth="1.3" fill="#3f5852" />
                <text y="4" textAnchor="middle">
                  {String.fromCharCode(65 + i)}
                </text>
              </g>
            )
          })}
          <g transform={`translate(${cx} ${cy})`}>
            <title>拍摄机位</title>
            <path d="M-9 -4H-4L-6 -10H6L4 -4H9V5H-9Z" fill="#8ce2c3" />
            <text x="13" y="4" className="sd-mint">
              机位
            </text>
          </g>
          <text x="13" y="207">
            {f.people.length ? '主体中心' : '无人物 · 以机位前 2 m 为示意中心'}
          </text>
          <text x="319" y="207" textAnchor="end">
            Y=0 基准
          </text>
        </svg>
      </div>
      <div className="sd-spec">
        <b>{cameraLabel(f)}</b>
        {f.people.length > 0 && (
          <div>{f.people.map((p, i) => String.fromCharCode(65 + i) + ' ' + p.name).join('　')}</div>
        )}
        {f.lamps.map((l, i) => (
          <div
            className="sd-lamp"
            key={i}
            data-current={hover === i}
            onMouseEnter={() => focus(i)}
            onMouseLeave={() => focus(-1)}
          >
            <strong>
              <i style={{ backgroundColor: l.color }} />
              {lightName(i)} · {typeLabel[l.kind]}
            </strong>
            <div>
              {describeLamp(l, f)}
              {compact && l.size && ' · ' + l.size.map((v) => Math.round(v * 100)).join(' × ') + ' cm'}
            </div>
            {!compact && (
              <small>
                {l.size && l.size.map((v) => Math.round(v * 100)).join(' × ') + ' cm · '}
                {strengthLabel(l)} · {l.color}{' '}
                {l.at && ' · XYZ ' + l.at.map((v) => +v.toFixed(2)).join(' / ') + ' m'}
              </small>
            )}
          </div>
        ))}
        {!f.lamps.length && <div>无开启的场景灯，请核对环境光。</div>}
        {!compact && (
          <small>
            环境强度 {+f.ambient.toFixed(2)} · 曝光 {f.exposure}{' '}
            EV。箭头为照向，平行光只示意方向。现场请用试拍确定闪光档位。
          </small>
        )}
      </div>
    </section>
  )
}
