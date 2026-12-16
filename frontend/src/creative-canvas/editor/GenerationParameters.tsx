import type { CSSProperties } from 'react'
import {
  activeGenerationMode,
  consecutiveIntegerOptions,
  generationParameterKeys,
  optionLabel,
  parameterValue,
  selectedOption,
  visibleParameters,
  type GenerationParameter,
} from './generation.ts'

export function RatioGlyph({
  ratio,
  size = 16,
}: {
  ratio: string
  size?: number
}) {
  const dynamic = ratio === 'auto' || ratio === 'adaptive'
  const [w = 1, h = 1] = ratio.split(':').map(Number)
  const r = w > 0 && h > 0 ? w / h : 1
  const width = dynamic ? 10 : r >= 1 ? 14 : Math.max(5, 14 * r)
  const height = dynamic ? 10 : r >= 1 ? Math.max(5, 14 / r) : 14
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x={(16 - width) / 2 + 0.5}
        y={(16 - height) / 2 + 0.5}
        width={width - 1}
        height={height - 1}
        rx="1.5"
        fill="none"
        stroke="currentColor"
        strokeDasharray={dynamic ? '2 1.5' : undefined}
      />
    </svg>
  )
}

type Props = {
  fields: GenerationParameter[]
  values: Record<string, unknown>
  disabled: boolean
  onChange: (key: string, value: string | number | boolean) => void
  onModeChange?: (mode: string) => void
  onError: (message: string) => void
}

/** 图像与视频生成模型的分节参数面板：生成方式 Tab、比例、画质、清晰度、时长滑块、背景、数量。 */
export default function GenerationParameters({
  fields,
  values,
  disabled,
  onChange,
  onModeChange,
  onError,
}: Props) {
  const active = visibleParameters(fields, values)
  const mode = activeGenerationMode(fields, values)
  const hasRatioInModel = fields.some((f) => f.key === 'aspect_ratio')
  const ratio = active.find((f) => f.key === 'aspect_ratio')
  const autoRatio = !!ratio && selectedOption(ratio, values) === 'auto'
  return (
    <div className="cc-image-params">
      {generationParameterKeys.map((key) => {
        const field = active.find((f) => f.key === key)
        if (!field) return null
        if (key === 'generation_mode' && field.options.length <= 1) return null
        const current = selectedOption(field, values)
        if (key === 'generation_mode') {
          const ratioHidden = mode === 'frames' && hasRatioInModel && !ratio
          return (
            <fieldset key={key} disabled={disabled}>
              <legend>{field.label}</legend>
              <div
                className="cc-mode-tabs"
                role="tablist"
                aria-label={field.label}
              >
                {field.options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    role="tab"
                    aria-selected={current === option}
                    className={current === option ? 'is-active' : ''}
                    onClick={() => {
                      if (option === current) return
                      if (onModeChange) onModeChange(option)
                      else onChange(key, option)
                    }}
                  >
                    {optionLabel(key, option)}
                  </button>
                ))}
              </div>
              {ratioHidden && (
                <p className="cc-mode-hint">
                  画幅跟随首帧，按参考顺序取第 1 张作首帧、第 2 张作尾帧
                </p>
              )}
            </fieldset>
          )
        }
        const sliderRange =
          key === 'duration' ? consecutiveIntegerOptions(field.options) : null
        if (sliderRange) {
          const currentNum = Number(current) || sliderRange.min
          const span = Math.max(1, sliderRange.max - sliderRange.min)
          const pct = Math.max(
            0,
            Math.min(100, ((currentNum - sliderRange.min) / span) * 100),
          )
          return (
            <fieldset key={key} disabled={disabled}>
              <legend className="cc-slider-legend">
                <span>{field.label}</span>
                <output className="cc-slider-value">
                  {optionLabel(key, String(currentNum))}
                </output>
              </legend>
              <div className="cc-duration-slider">
                <span className="cc-slider-bound">{sliderRange.min}s</span>
                <input
                  type="range"
                  className="cc-range-input"
                  min={sliderRange.min}
                  max={sliderRange.max}
                  step={1}
                  value={currentNum}
                  disabled={disabled}
                  aria-label={field.label}
                  aria-valuetext={optionLabel(key, String(currentNum))}
                  style={{ '--slider-pct': `${pct}%` } as CSSProperties}
                  onChange={(e) => {
                    try {
                      const v = parameterValue(field, e.target.value)
                      if (v !== undefined) onChange(key, v)
                    } catch (err) {
                      onError(err instanceof Error ? err.message : String(err))
                    }
                  }}
                />
                <span className="cc-slider-bound">{sliderRange.max}s</span>
              </div>
            </fieldset>
          )
        }
        const muted = key === 'resolution' && autoRatio
        const gridClass =
          key === 'aspect_ratio'
            ? 'cc-ratio-grid'
            : field.options.length === 2
              ? 'cc-segment is-two'
              : 'cc-segment'
        return (
          <fieldset key={key} disabled={disabled || muted}>
            <legend>
              {field.label}
              {muted && <small>自动比例由模型决定尺寸</small>}
            </legend>
            <div
              className={gridClass}
              role="radiogroup"
              aria-label={field.label}
            >
              {field.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={current === option}
                  className={current === option ? 'is-active' : ''}
                  onClick={() => {
                    try {
                      const v = parameterValue(field, option)
                      if (v !== undefined) onChange(key, v)
                    } catch (e) {
                      onError(e instanceof Error ? e.message : String(e))
                    }
                  }}
                >
                  {key === 'aspect_ratio' && (
                    <RatioGlyph ratio={option} size={20} />
                  )}
                  <span>{optionLabel(key, option)}</span>
                </button>
              ))}
            </div>
          </fieldset>
        )
      })}
    </div>
  )
}
