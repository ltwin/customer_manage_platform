import { useEffect, useRef, useState } from 'react'
import { Box, ChevronDown, SlidersHorizontal } from 'lucide-react'
import {
  activeGenerationMode,
  optionLabel,
  selectedOption,
  visibleParameters,
  type GenerationParameter,
  type Prompt,
} from '../creative-canvas/editor/generation.ts'
import GenerationParameters from '../creative-canvas/editor/GenerationParameters.tsx'
import { changeModel, updateParameter, type Model } from './parameters.ts'
import './options.css'

type Props = {
  prompt: Prompt
  models: Model[]
  model?: Model
  change: (p: Prompt) => void
  locked: boolean
  fixedAspect?: string
  revealPrompt?: boolean
}
function Field({
  field,
  prompt,
  set,
  disabled,
}: {
  field: GenerationParameter
  prompt: Prompt
  set: (f: GenerationParameter, v: string) => void
  disabled: boolean
}) {
  const val = selectedOption(field, prompt.parameters)
  const empty = !val || !field.options.includes(val)
  const label = field.key === 'resolution' ? '分辨率' : field.key === 'aspect_ratio' ? '画幅' : field.label
  return (
    <label className="sg-field">
      <span>{label}</span>
      {field.options.length ? (
        <span className="sg-select">
          <select
            aria-label={label}
            value={val}
            disabled={disabled || field.options.length === 1}
            onChange={(e) => set(field, e.target.value)}
          >
            {empty && <option value={val}>{val || '按模型默认值'}</option>}
            {field.options.map((v) => (
              <option key={v} value={v}>
                {optionLabel(field.key, v)}
              </option>
            ))}
          </select>
          {field.options.length > 1 && <ChevronDown size={14} />}
        </span>
      ) : (
        <input
          className="input"
          value={val}
          disabled={disabled}
          onChange={(e) => set(field, e.target.value)}
        />
      )}
    </label>
  )
}
export function ModelOptions({ prompt, models, model, change, locked, fixedAspect, revealPrompt }: Props) {
  const more = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (revealPrompt && more.current) more.current.open = true
  }, [revealPrompt])
  const [notice, note] = useState('')
  const active = visibleParameters(model?.parameters ?? [], prompt.parameters)
  const mode = activeGenerationMode(model?.parameters ?? [], prompt.parameters)
  const tabs = active.filter((f) => f.key === 'generation_mode' || f.key === 'duration')
  const basic = ['aspect_ratio', 'resolution', 'quality'].flatMap((k) => active.filter((v) => v.key === k))
  const other = active.filter((v) => !tabs.includes(v) && !basic.includes(v))
  const adjust = (field: GenerationParameter, v: string) => {
    if (!model) return
    try {
      change(updateParameter(prompt, model, field, v))
      note('')
    } catch (e) {
      note((e as Error).message)
    }
  }
  const choose = (key: string) => {
    const m = models.find((v) => v.key === key)
    if (!m) return
    const next = changeModel(prompt, m)
    change(next.prompt)
    note(next.notice)
  }
  const auto = prompt.parameters.aspect_ratio === 'auto'
  return (
    <div className="sg-parameters">
      <label className="sg-field">
        <span>生成模型</span>
        <span className="sg-select sg-model">
          <Box size={15} />
          <select
            aria-label="生成模型"
            value={prompt.model_key}
            onChange={(e) => choose(e.target.value)}
            disabled={locked}
          >
            {!model && (
              <option value={prompt.model_key}>{models.length ? '请选择模型' : '暂无可用模型'}</option>
            )}
            {models.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </span>
      </label>
      {tabs.length > 0 && (
        <div className="sg-modes">
          <GenerationParameters
            fields={model!.parameters.filter((f) => f.key === 'generation_mode' || f.key === 'duration')}
            values={prompt.parameters}
            disabled={locked}
            onChange={(key, v) => {
              const field = tabs.find((t) => t.key === key)
              if (field) adjust(field, String(v))
            }}
            onError={note}
          />
        </div>
      )}
      {mode === 'frames' && <small>画幅跟随首帧。请按首帧、尾帧顺序核对图片。</small>}
      <div className="sg-values">
        {basic.map((field) => (
          <Field
            key={field.key}
            field={field}
            prompt={prompt}
            set={adjust}
            disabled={
              locked ||
              (field.key === 'resolution' && auto) ||
              (field.key === 'aspect_ratio' && !!fixedAspect)
            }
          />
        ))}
      </div>
      {notice && (
        <p className="sg-notice" role="status">
          {notice}
        </p>
      )}
      <details className="sg-more" ref={more}>
        <summary>
          <SlidersHorizontal size={14} />
          提示词与更多参数
          <ChevronDown size={14} />
        </summary>
        <div className="sg-advanced">
          {other.length > 0 && (
            <div className="sg-values">
              {other.map((field) => (
                <Field key={field.key} field={field} prompt={prompt} set={adjust} disabled={locked} />
              ))}
            </div>
          )}
          <label className="sg-field">
            <span>生成提示词</span>
            <textarea
              aria-label="生成提示词"
              rows={6}
              maxLength={32000}
              className="input"
              disabled={locked}
              value={prompt.text}
              onChange={(e) => change({ ...prompt, text: e.target.value })}
            />
          </label>
          {model?.description && <small>{model.description}</small>}
        </div>
      </details>
    </div>
  )
}
