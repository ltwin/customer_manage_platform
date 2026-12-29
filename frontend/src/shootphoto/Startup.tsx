import { useLayoutEffect, useRef, useState } from 'react'
import { X, Moon } from 'lucide-react'
import type { PhotographyProps } from '../creative-scene/SceneEditor.tsx'
import { studioSetup } from './scene.ts'
import './startup.css'

export function Startup({
  doc,
  capture,
  blocked,
  cancel,
  finish,
}: Pick<PhotographyProps, 'doc' | 'capture' | 'blocked'> & { cancel: () => void; finish: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [equipment, include] = useState(true)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  const install = async () => {
    if (busy || blocked) return
    wait(true)
    fail('')
    try {
      const ops = await studioSetup(doc, equipment)
      await capture(doc.revision, ops, null, '放置中型无影棚')
      finish()
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <dialog
      className="ph-startup"
      aria-labelledby="ph-start-title"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) cancel()
      }}
    >
      <header>
        <h2 id="ph-start-title">放置默认摄影棚？</h2>
        <button aria-label="返回通用模式" onClick={cancel} disabled={busy}>
          <X size={17} />
        </button>
      </header>
      <section>
        <svg aria-hidden="true" viewBox="0 0 132 94" fill="none">
          <path d="M7 62V20L43 5L125 27V70L89 88Z" fill="#4f555e" />
          <path d="M43 5L125 27V60Q125 70 114 75L89 88L7 62L34 51Q43 47 43 38Z" fill="#cdd1d7" />
          <path d="M7 62L34 51Q43 47 43 38L125 60Q125 70 114 75L89 88Z" fill="#a5acb7" />
          <path d="M89 45L125 27V70L89 88Z" fill="#858d99" opacity=".55" />
          <path
            d="M7 20L43 5L125 27L89 45V88L7 62Z"
            stroke="#f3f4f8"
            strokeOpacity=".6"
            strokeLinejoin="round"
          />
          {equipment && (
            <g stroke="#272930" strokeLinecap="round">
              <path
                d="M30 40V61M23 64L30 59L36 65M30 59V67M95 32V56M89 59L95 54L99 58M95 54V61"
                strokeWidth="1.7"
              />
              <path d="M19 29L22 21L31 18L39 23L42 31L39 39L30 42L22 38Z" fill="#343842" />
              <path d="M92 23L99 21V42L92 44Z" fill="#f7bb70" />
              <path d="M64 42V54M59 66L64 54L69 66M50 44H78" strokeWidth="3.5" />
              <circle cx="64" cy="37" r="3.2" fill="#272930" />
            </g>
          )}
        </svg>
        <div>
          <strong>中型无影棚</strong>
          <p>6 × 5 × 4 m</p>
          <span>
            <Moon size={13} /> 世界环境无光照
          </span>
        </div>
      </section>
      <label>
        <input
          type="checkbox"
          checked={equipment}
          disabled={busy}
          onChange={(e) => include(e.target.checked)}
        />
        同时放置人物、柔光主灯和轮廓灯
      </label>
      <p>
        {equipment ? '仅由棚灯照亮场景。' : '关闭了环境光，添加灯具后才能在取景器中看到画面。'}放置后可撤销。
      </p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button onClick={finish} disabled={busy}>
          保留当前场景
        </button>
        <button className="ph-install" onClick={install} disabled={busy || blocked}>
          {busy ? '正在放置…' : '放置摄影棚'}
        </button>
      </footer>
    </dialog>
  )
}
