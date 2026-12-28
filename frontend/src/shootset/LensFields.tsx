import { useId } from 'react'
import { ratios, framings, viewpoints, tilts, validFocal, type Composition } from './optics.ts'

type Props = {
  shot: Composition
  change: (patch: Composition) => void
  auto: string
  lensOnly?: boolean
}
const frameFields = [
  ['framing', '景别', framings],
  ['aspect', '长宽比', ratios],
] as const

export function FrameFields({ shot, change, auto, hint }: Omit<Props, 'lensOnly'> & { hint?: string }) {
  const id = useId()
  return (
    <div className="rs-optics rs-frame">
      <div>
        {frameFields.map(([key, title, options]) => (
          <div key={key}>
            <div className="rs-frame-label">
              <label htmlFor={id + key}>{title}</label>
              {key === 'framing' && !shot.framing && hint && framings.includes(hint) ? (
                <button
                  type="button"
                  aria-label={'采用建议景别 ' + hint}
                  onClick={() => change({ framing: hint })}
                >
                  建议 · {hint}
                </button>
              ) : (
                <small>可选</small>
              )}
            </div>
            <select
              id={id + key}
              value={shot[key] ?? ''}
              data-set={!!shot[key]}
              onChange={(e) => change({ [key]: e.target.value || undefined })}
            >
              <option value="">{auto}</option>
              {options.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </div>
  )
}

export function LensFields({ shot, change, auto, lensOnly }: Props) {
  const list = useId()
  function select(key: 'aspect' | 'framing' | 'viewpoint' | 'tilt', label: string, options: string[]) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={shot[key] ?? ''}
          data-set={!!shot[key]}
          onChange={(e) => change({ [key]: e.target.value || undefined })}
        >
          <option value="">{auto}</option>
          {options.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
      </label>
    )
  }
  const invalid = !validFocal(shot.focal_mm)
  const focal = (
    <label title="全画幅等效焦距，单位毫米">
      焦距 <span>mm</span>
      <input
        aria-label="焦距"
        aria-invalid={invalid}
        type="text"
        inputMode="numeric"
        maxLength={4}
        autoComplete="off"
        list={list}
        placeholder={auto}
        value={shot.focal_mm ?? ''}
        onChange={(e) => {
          const text = e.target.value.trim()
          if (/^\d*$/.test(text)) change({ focal_mm: text ? Number(text) : undefined })
        }}
      />
      <datalist id={list}>
        {[14, 16, 20, 24, 28, 35, 50, 65, 70, 85, 105, 135, 200].map((mm) => (
          <option key={mm} value={mm} />
        ))}
      </datalist>
    </label>
  )
  return (
    <div className="rs-optics">
      {!lensOnly && (
        <div>
          {focal}
          {select('aspect', '长宽比', ratios)}
        </div>
      )}
      <div>
        {lensOnly ? focal : select('framing', '景别', framings)}
        {select('viewpoint', '机位高度', viewpoints)}
        {select('tilt', '荷兰角', tilts)}
      </div>
      {invalid && <small role="alert">焦距请填 8–800 mm 的整数，或留空。</small>}
    </div>
  )
}
