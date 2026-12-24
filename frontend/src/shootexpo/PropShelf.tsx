import { useState } from 'react'
import type { ModelPickerProps } from '../creative-scene/SceneEditor.tsx'
import { Modal } from './Modal.tsx'
import code from './propModel.mjs?raw'

const props = [
  ['武士刀', '104 cm · 双握点', 'M30 91V66H24V63H30Q31 28 40 6L41 17Q34 38 34 63H40V66H34V91Z'],
  ['大剑', '168 cm · 双握点', 'M30 94V73H17V69L23 67V19L32 5L41 19V67L47 69V73H34V94Z'],
  [
    '中世纪双手剑',
    '152 cm · 双握点',
    'M29 94V91H30V73L17 76V73L29 69L30 18L32 5L34 18L35 69L47 73V76L34 73V91H35V94Z',
  ],
  ['西洋刺剑', '113 cm · 单握点', 'M30 94V81H21V79H31L32 5L33 79H43V81H34V94ZM34 80C46 76 45 93 34 93Z'],
  ['大锤', '140 cm · 双握点', 'M30 94V31H19V32H16V12H19V13H45V12H48V32H45V31H34V94Z'],
  ['单手斧', '54 cm · 单握点', 'M30 81V32H26V26H30V22H34V26L41 26L51 21Q56 33 47 45Q40 33 34 32V81Z'],
  ['双手斧', '140 cm · 双握点', 'M30 94V22H27V15H30V8H34V15H39L49 9Q55 22 46 33Q40 22 34 22V94Z'],
  ['长棍', '180 cm · 双握点', 'M30 5H34V95H30Z'],
  ['双截棍', '并持示意 · 双握点', 'M17 28H22V81H17ZM42 28H47V81H42ZM19 28Q32 7 45 28Q32 11 19 28Z'],
]

export function PropShelf({ close, add }: ModelPickerProps) {
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  async function place(name: string) {
    if (busy) return
    fail('')
    setBusy(name)
    try {
      await add({ name, code, params: { kind: name } })
    } catch (e) {
      fail(e instanceof Error ? e.message : '未能放置道具')
    } finally {
      setBusy('')
    }
  }
  return (
    <Modal title="拍摄道具" close={close} busy={!!busy}>
      <p>选一件放入整个场景。可在属性中调整比例、改造轮廓，再按帧对齐手部。道具不会自动跟随手掌。</p>
      <div className="ex-props">
        {props.map(([name, detail, path]) => (
          <button key={name} disabled={!!busy} onClick={() => void place(name)} aria-label={name}>
            <svg aria-hidden="true" className="ex-art" viewBox="0 0 80 100">
              <g transform="rotate(27 40 50) translate(8)">
                <path
                  d={path}
                  fill="currentColor"
                  fillRule="evenodd"
                  stroke="currentColor"
                  strokeWidth="0.8"
                  strokeLinejoin="round"
                />
                {name !== '双截棍' && (
                  <path
                    d={name === '单手斧' ? 'M32 65V79' : 'M32 82V92'}
                    stroke="#d79542"
                    strokeWidth="3"
                  />
                )}
              </g>
            </svg>
            <span>
              <strong>{name}</strong>
              <small>{busy === name ? '生成模型中…' : detail}</small>
            </span>
          </button>
        ))}
      </div>
      {error && (
        <p className="ex-status" role="alert">
          {error}
        </p>
      )}
      <footer>
        <small>自定义造型可以从「添加」新建代码模型或导入 GLB，也可以委托助手建模。</small>
      </footer>
    </Modal>
  )
}
