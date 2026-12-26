import { useState } from 'react'
import { Check } from 'lucide-react'
import { CharacterImage } from '../creative-canvas/assets/CharacterFields.tsx'
import {
  characterViewLabel,
  characterOf,
  type CharacterStyle,
  styleNames,
  sourceNames,
} from '../creative-canvas/assets/character.ts'
import type { Choice } from './looks.ts'

export function LookPicker({
  choices,
  current,
  attach,
  project,
  required = false,
}: {
  choices: Choice[]
  current?: Choice
  attach: (key: string) => void
  required?: boolean
  project: string
}) {
  const settings = 'room.default-style.' + project
  const [node, choose] = useState(current?.node.id ?? '')
  const [style, tab] = useState<CharacterStyle>(() => {
    if (current) return current.pin.style
    try {
      const selected = localStorage.getItem(settings)
      if (selected && Object.hasOwn(styleNames, selected)) return selected as CharacterStyle
    } catch {
      /* the preference is optional */
    }
    return required ? ((choices.find((x) => x.pin.style === 'cg') ?? choices[0])?.pin.style ?? 'cg') : 'cg'
  })
  const [hint, inform] = useState('')
  const cards = Array.from(new Map(choices.map((x) => [x.node.id, x.node])).values())
  const selected = cards.find((n) => n.id === node) ?? cards[0]
  if (!selected) return null
  const possible = choices.filter((x) => x.node.id === selected.id)
  const images = possible.filter((x) => x.pin.style === style)
  const names = (Object.keys(styleNames) as CharacterStyle[]).filter(
    (s) => s !== 'unclassified' || possible.some((x) => x.pin.style === s),
  )
  function setStyle(s: CharacterStyle) {
    tab(s)
    inform('')
    if (current && current.pin.style !== s) attach('')
  }
  return (
    <div className="sr-looks">
      <div className="sr-look-title">
        <strong>角色卡造型</strong>
        <select
          aria-label="选择角色造型"
          value={selected.id}
          onChange={(e) => {
            choose(e.target.value)
            attach('')
          }}
        >
          {cards.map((n) => (
            <option value={n.id} key={n.id}>
              {n.metadata.title || characterOf(n.content)?.name}
            </option>
          ))}
        </select>
        <button
          onClick={() => {
            try {
              localStorage.setItem(settings, style)
              inform('本项目下次优先显示' + styleNames[style])
            } catch {
              inform('浏览器无法保存偏好')
            }
          }}
        >
          设为项目偏好
        </button>
      </div>
      <div className="al-styles" role="group" aria-label="渲染画风">
        {names.map((s) => (
          <button type="button" key={s} aria-pressed={style === s} onClick={() => setStyle(s)}>
            {styleNames[s]} · {possible.filter((a) => a.pin.style === s).length}
          </button>
        ))}
      </div>
      {images.length ? (
        <div className="sr-look-grid">
          {images.map((x) => (
            <button
              key={x.key}
              type="button"
              aria-pressed={x.key === current?.key}
              aria-label={'取用' + x.title}
              onClick={() => attach(current?.key === x.key ? '' : x.key)}
            >
              <CharacterImage id={x.image} label={x.title} />
              <span>
                {characterViewLabel(x.view.view)}
                <small>{sourceNames[x.view.provenance ?? 'unknown']}</small>
              </span>
              {x.key === current?.key && <Check size={16} />}
            </button>
          ))}
        </div>
      ) : (
        <p>
          这张卡暂无{styleNames[style]}视图。
          {required ? '请选择有参考的画风或先补图。' : '可换画风、补图或仅使用结构和光影。'}
        </p>
      )}
      <small>{hint || '选中一张作为图三，优先选符合机位的视角或整合三视图。切换画风不会修改原卡。'}</small>
    </div>
  )
}
