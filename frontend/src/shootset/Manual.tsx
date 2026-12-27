import { useState } from 'react'
import { currentAccount } from '../creative-canvas/editor/api.ts'
import { ChoiceCard } from './ChoiceCard.tsx'
import { numberLabel, keep, saved } from './choices.ts'
import type { Composition } from './optics.ts'
import { methods } from './group.ts'
import { Planner } from './Planner.tsx'
import { sampleURL } from './replay.ts'

export function Manual({ canvas }: { canvas: string }) {
  const key = ['shoot26', currentAccount(), canvas, 'manual'].join('.')
  const [open, show] = useState(false)
  const [count, set] = useState(3)
  const [values, confirm] = useState(() => saved<string[]>(key + '.methods', []))
  const [shots, saveShots] = useState(() => saved<Composition[]>(key + '.shots', []))
  const slot = key + '.' + count
  if (!open)
    return (
      <button type="button" onClick={() => show(true)}>
        {values.length ? '继续手动选片' : '手动规划与选片'}
      </button>
    )
  return (
    <div className="rs-manual">
      <div className="rs-bar">
        <button type="button" onClick={() => show(false)}>
          收起
        </button>
        {values.length === 0 && (
          <label>
            交付{' '}
            <select aria-label="镜数" value={count} onChange={(e) => set(Number(e.target.value))}>
              {Array.from({ length: 8 }, (_, i) => (
                <option key={i}>{i + 1}</option>
              ))}
            </select>{' '}
            张
          </label>
        )}
      </div>
      {values.length ? (
        <Planner
          storage={key}
          value={{
            subject: '自主规划 · 可直接上传参考，也可以选择画布与资产库图片。',
            shots: values.map((method, i) => ({
              id: 'local' + i,
              method,
              title: '分镜 ' + numberLabel(i),
              ...shots[i],
              aspect: shots[i]?.aspect || '2:3',
              framing: shots[i]?.framing || '景别待定',
              beat: '动作待定',
              mood: '',
            })),
          }}
        />
      ) : (
        <ChoiceCard
          key={slot}
          question={{
            title: '制作方式',
            kind: 'production',
            options: methods,
            rows: Array.from({ length: count }, (_, i) => ({ id: 'local' + i, label: numberLabel(i) })),
            examples: ['真人与场地实拍', '保留实景加局部效果', '拍人物换环境'],
          }}
          unit="镜"
          storage={slot}
          images={['demoA3', 'demoB4', 'demoC3'].map(sampleURL)}
          action="开始规划"
          manual
          submit={(v, s) => {
            saveShots(s)
            keep(key + '.shots', s)
            confirm(v)
            keep(key + '.methods', v)
          }}
        />
      )}
    </div>
  )
}
