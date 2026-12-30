import { apertureInput } from '../creative-scene/fixtures/flash.ts'
import { useState, useRef, useLayoutEffect } from 'react'
import {
  ambientLevel,
  apertureAt,
  fLabel,
  readingAt,
  stops,
  type Meter,
} from '../creative-scene/fixtures/incident.ts'
import { shutterLabel, shutterThirds } from '../creative-scene/world/exposure.ts'
import { useAssets } from './audition.ts'
import { useStudio } from './session.ts'
import { ChevronDown } from 'lucide-react'

export function RoomReading({ m }: { m: Meter }) {
  const s = useStudio()
  const { showing } = useAssets()
  const [expanded, toggle] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (expanded) box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [expanded])
  const [ref, change] = useState({ iso: '400', seconds: 1 / 100, f: '2.8' })
  const match = ambientLevel(m, {
    iso: Number(ref.iso),
    seconds: ref.seconds,
    f: apertureInput(ref.f) ?? NaN,
  })
  const black = s.scene.environment.ambient.color.toLowerCase() === '#000000'
  const error = black ? '请先在通用模式使用非黑色的环境填充' : match.error
  return (
    <>
      <button
        type="button"
        aria-label="匹配场馆环境"
        aria-expanded={expanded}
        className="ex-room"
        onClick={() => toggle(!expanded)}
      >
        <span>匹配环境</span>
        <span>{m.continuous > 0 ? stops(Math.log2(m.continuous / readingAt(m.f, m.iso))) : '无常亮'}</span>
        <span>{Math.round(m.continuous / m.seconds)} lx</span>
        <b>{fLabel(apertureAt(m.continuous, m.iso))}</b>
        <ChevronDown size={12} />
      </button>
      {expanded && (
        <div ref={box} className="ex-ambient">
          <small>填入关闪后的现场读数。下方初始值为示例。</small>
          <div>
            <label>
              ISO
              <input
                type="number"
                aria-label="环境测光 ISO"
                value={ref.iso}
                min={25}
                max={102400}
                onChange={(e) => change({ ...ref, iso: e.target.value })}
              />
            </label>
            <label>
              快门
              <select
                aria-label="环境测光快门"
                value={ref.seconds}
                onChange={(e) => change({ ...ref, seconds: Number(e.target.value) })}
              >
                {shutterThirds.map((t) => (
                  <option key={t} value={t}>
                    {shutterLabel(t).replace(/ s$/, '')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              光圈 f/
              <input
                type="text"
                aria-label="环境测光光圈"
                maxLength={24}
                title="可输入 5.6+3，表示 f/5.6 加 3 个十分之一档"
                value={ref.f}
                onChange={(e) => change({ ...ref, f: e.target.value })}
              />
            </label>
          </div>
          {error ? (
            <span className="ex-bound">{error}</span>
          ) : (
            <small>
              总照度 {Math.round(match.requested!)} lx · 本机位 {stops(match.offset!)}
              <br />
              保留闪灯与常亮灯，只替换本镜环境填充。
            </small>
          )}
          <button
            type="button"
            className="ex-fit"
            disabled={!!error || showing || !!s.solo}
            onClick={() => {
              if (error || match.level === undefined) return
              s.set({ ...s.edit, ambient: match.level })
              toggle(false)
            }}
          >
            应用环境读数
          </button>
        </div>
      )}
    </>
  )
}
