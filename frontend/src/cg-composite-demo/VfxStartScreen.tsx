import { useRef, useState, useEffect } from 'react'
import { ArrowUpRight, ArrowRight, ImagePlus, ChevronsLeftRight, Layers3, Box, Plus, Sparkles } from 'lucide-react'

export function VfxStartScreen({
  start,
  busy,
  error,
}: {
  start: (input: File | 'blank' | 'sample', prompt?: string, assisted?: boolean) => Promise<void>
  busy: boolean
  error: string
}) {
  const picker = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [drag, setDrag] = useState(false)
  const [split, setSplit] = useState(39)
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files[0]
      if (f?.type.startsWith('image/')) {
        e.preventDefault()
        void start(f, draft)
      }
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [start, draft])
  return (
    <div
      className={'vf-start' + (drag ? ' dragging' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        const f = e.dataTransfer.files[0]
        if (f) void start(f, draft)
      }}
    >
      <header>
        <img src="/brand/mark.svg" alt="" />
        Eurika <span>/</span> 合成工作台 <small>原型体验</small>
      </header>
      <main>
        <div className="vf-start-main">
          <div className="vf-kicker">
            <Layers3 size={16} /> 图像合成
          </div>
          <h1>从一张照片开始</h1>
          <p>
            拖入或粘贴底图，写下想改的地方。
            <br />
            框选一处或多处加特效，也可以让助手先用 3D 定构图和光影。
          </p>
          <input
            ref={picker}
            hidden
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void start(f, draft)
            }}
          />
          <div className="vf-entry">
            <textarea
              aria-label="开画指令"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="写下创作想法（可选）"
              rows={2}
            />
            <div className="vf-row">
              <button className="vf-primary" disabled={busy} onClick={() => picker.current?.click()}>
                <ImagePlus size={16} />
                {busy ? '正在打开…' : '选择照片'}
              </button>
              <button disabled={busy} onClick={() => void start('blank', draft)}>
                <Plus size={15} />
                空白画布
              </button>
              <button disabled={busy} onClick={() => void start('blank', draft, true)}>
                <Sparkles size={15} className="vfx-icon-amber" />
                从对话开始
              </button>
            </div>
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <small>JPG / PNG / WebP　·　首次使用助手会说明外发范围，可随时关闭看图</small>
          )}
        </div>
        <section>
          <div className="vf-before">
            <img alt="漫展街灯合成" src="/cg-demo-assets/cand-1-street.jpg" />
            <img
              alt="现场原片"
              style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }}
              src="/cg-demo-assets/base-plate.jpg"
            />
            <span style={{ left: split + '%' }}>
              <ChevronsLeftRight size={16} />
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={split}
              aria-label="拖动对比原片"
              onChange={(e) => setSplit(+e.target.value)}
            />
            <em>原片</em>
            <em>合成</em>
          </div>
          <div className="vf-row vf-sample">
            <div>
              <b>
                漫展夜场 <ArrowUpRight size={14} />
              </b>
              <small>
                <Box size={13} /> 真实 3D 场景与两套物件设定
              </small>
            </div>
            <button disabled={busy} onClick={() => void start('sample', draft)}>
              打开示例 <ArrowRight size={15} />
            </button>
          </div>
        </section>
      </main>
      <footer>会话内编辑 · 离开或刷新前请导出成片</footer>
      {drag && <div className="vf-drop">松开以打开底图</div>}
    </div>
  )
}
