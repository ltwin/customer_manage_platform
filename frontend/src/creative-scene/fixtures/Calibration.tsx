import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { useState, useRef, useLayoutEffect } from 'react'
import { Bookmark, ChevronDown } from 'lucide-react'
import { apertureInput, stepOf, godox, powerLabel, setupKey, type Strobe } from './flash.ts'

type Props = {
  kit: Strobe
  disabled?: boolean
  apply: (kit: Strobe) => void
  save?: () => void
}

export function Calibration({ kit, disabled, apply, save }: Props) {
  const c = kit.calibration
  const [open, expand] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (open) box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [open])
  return (
    <div ref={box} className="fx-calibration">
      <button
        type="button"
        className="fx-more"
        aria-label="实测校准"
        aria-expanded={open}
        onClick={() => expand(!open)}
      >
        <ChevronDown size={13} />
        {c ? '已校准 · f/' + Number(c.f_stop.toFixed(2)) : '录入实测'}
        <span>{c ? c.distance_m + ' m' : '测光表'}</span>
      </button>
      {open && (
        <Recording
          key={JSON.stringify(c) ?? 'blank'}
          kit={kit}
          disabled={disabled}
          apply={(next) => {
            apply(next)
            expand(false)
          }}
        />
      )}
      {c && save && (
        <button className="fx-convert" type="button" disabled={disabled} onClick={save}>
          <Bookmark size={13} />
          收藏这盏灯与校准
        </button>
      )}
    </div>
  )
}
function Recording({ kit, disabled, apply }: Props) {
  const c = kit.calibration
  const [values, edit] = useState({
    distance: String(c?.distance_m ?? 2),
    stop: String(c?.flash_thirds ?? stepOf(kit)),
    iso: String(c?.iso ?? 100),
    f: c ? String(c.f_stop) : '',
  })
  const valid = (s: string, a: number, b: number) =>
    Number.isFinite(Number(s)) && Number(s) >= a && Number(s) <= b
  const reading = apertureInput(values.f)
  const ok = valid(values.distance, 0.2, 30) && reading != null && valid(values.iso, 25, 102400)
  const field = (key: 'distance' | 'iso', label: string, min: number, max: number) => (
    <label>
      {label}
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step="any"
        value={values[key]}
        disabled={disabled}
        onChange={(e) => edit({ ...values, [key]: e.target.value })}
      />
    </label>
  )
  return (
    <fieldset className="fx-record" disabled={disabled}>
      <small>关环境光，灯色白。平面表朝向灯心，从发光面量距。</small>
      <div>
        {field('distance', '实测距离 m', 0.2, 30)}
        <div className="fx-reading-power">
          实测功率
          <DarkroomSelect
            ariaLabel="实测功率"
            disabled={disabled}
            value={values.stop}
            options={Array.from({ length: 1 - godox[kit.head].min }, (_, i) => ({
              value: String(-i),
              label: powerLabel(-i),
            }))}
            onChange={(stop) => edit({ ...values, stop })}
          />
        </div>
        {field('iso', '实测 ISO', 25, 102400)}
        <label>
          纯闪读数 f/
          <input
            aria-label="纯闪读数 f/"
            type="text"
            maxLength={26}
            value={values.f}
            disabled={disabled}
            placeholder="必填"
            aria-invalid={!!values.f && !reading}
            onChange={(e) => edit({ ...values, f: e.target.value })}
          />
        </label>
      </div>
      <small>
        {values.f && !reading
          ? '请输入 0.5～128 的光圈数或带十分之一档的读数。'
          : values.f.includes('+') && reading
            ? '换算为 f/' + reading.toFixed(2)
            : '如 5.6 加 3 个十分之一档，填 5.6+3。'}
      </small>
      <small>只适用于这套装配。换罩、布、格或色片时解除。</small>
      <button
        className="fx-primary"
        type="button"
        disabled={!ok}
        onClick={() =>
          reading &&
          apply({
            ...kit,
            calibration: {
              setup: setupKey(kit),
              distance_m: Number(values.distance),
              flash_thirds: Number(values.stop),
              iso: Number(values.iso),
              f_stop: reading,
            },
          })
        }
      >
        应用校准
      </button>
      {c && (
        <button
          type="button"
          onClick={() => {
            const { calibration: _, ...rest } = kit
            apply(rest)
          }}
        >
          移除校准
        </button>
      )}
    </fieldset>
  )
}
