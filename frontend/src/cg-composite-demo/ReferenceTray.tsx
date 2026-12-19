import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Plus, X, Trash2, Link2, ImagePlus } from 'lucide-react'
import { addReferences } from './shotImages.ts'
import { INTENT_OPTIONS, type Binding, type VfxReferenceItem } from './vfxTypes.ts'

export function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return createPortal(
    <div
      className="vf veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') close()
      }}
    >
      <section role="dialog" aria-label={title} aria-modal="true" className="vf-sheet">
        <div className="vf-row">
          <b>{title}</b>
          <button autoFocus aria-label="关闭" onClick={close}>
            <X size={16} />
          </button>
        </div>
        {children}
      </section>
    </div>,
    document.body,
  )
}

export function ReferenceTray({ target, change }: { target: Binding; change: (next: Binding) => void }) {
  const picker = useRef<HTMLInputElement>(null)
  const slot = useRef<string | undefined>(undefined)
  const [focused, focus] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const item = target.refs.find((r) => r.id === focused)
  function update(patch?: Partial<VfxReferenceItem>) {
    if (!item) return
    change({
      ...target,
      version: target.version + 1,
      refs: target.refs.flatMap((r) => (r.id !== focused ? [r] : patch ? [{ ...r, ...patch }] : [])),
    })
    if (!patch) focus('')
  }
  async function add(files: File[]) {
    if (loading) return
    setLoading(true)
    setError('')
    try {
      change(await addReferences(target, files, slot.current))
    } catch (e) {
      setError(e instanceof Error ? e.message : '参考图导入失败')
    } finally {
      slot.current = undefined
      setLoading(false)
    }
  }
  const pick = (view?: string) => {
    slot.current = view
    picker.current?.click()
  }
  const missing = ['主视图', '侧面', '背面'].filter((v) => !target.refs.some((r) => r.view === v))
  return (
    <div
      className="vf-refs"
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        slot.current = undefined
        void add(Array.from(e.dataTransfer.files))
      }}
    >
      <input
        type="file"
        hidden
        ref={picker}
        accept="image/*"
        multiple
        onChange={(e) => {
          if (e.target.files?.length) void add(Array.from(e.target.files))
          e.target.value = ''
        }}
      />
      <div className="vf-row">
        <strong>
          <Link2 size={13} />
          {target.id === 'free' ? '本次参考' : '物件设定'} <small>v{target.version}</small>
        </strong>
        <button disabled={loading || target.refs.length >= 6} onClick={() => pick()}>
          <ImagePlus size={13} /> 添加
        </button>
      </div>
      <div className="vf-slots">
        {target.refs.map((r) => (
          <button className="filled" key={r.id} onClick={() => focus(r.id)} title={r.name + ' · ' + r.intent}>
            <img src={r.thumb} alt={r.name} />
            <span>{r.egress ? r.view : '仅本地'}</span>
          </button>
        ))}
        {missing.slice(0, Math.max(0, 3 - target.refs.length)).map((v) => (
          <button key={v} disabled={loading} onClick={() => pick(v)}>
            <Plus size={14} />
            {v}
          </button>
        ))}
      </div>
      {error && <small role="alert">{error}</small>}
      {item && (
        <Sheet title={target.name + ' · 参考图'} close={() => focus('')}>
          <img src={item.thumb} className="vf-lightbox" alt={item.name} />
          <div className="vf-row">
            <select aria-label="参考视角" value={item.view} onChange={(e) => update({ view: e.target.value })}>
              {['主视图', '侧面', '背面', '三视图', '细节', '风格'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <select
              aria-label="参考用途"
              value={item.intent}
              onChange={(e) => {
                const intent = INTENT_OPTIONS.find((o) => o.value === e.target.value)?.value
                if (intent) update({ intent })
              }}
            >
              {INTENT_OPTIONS.map((o) => (
                <option key={o.value}>{o.value}</option>
              ))}
            </select>
            <button onClick={() => update()}>
              <Trash2 size={14} />
              移除
            </button>
          </div>
          <label className="vf-row">
            <span>生成时发送这张参考图</span>
            <input type="checkbox" checked={item.egress} onChange={(e) => update({ egress: e.target.checked })} />
          </label>
        </Sheet>
      )}
    </div>
  )
}

export function SceneReferences({ target, change }: { target: Binding; change: (b: Binding) => void }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <button
        ref={trigger}
        className="btn is-compact"
        onClick={() => setOpen(true)}
        title={'为「' + target.name + '」绑定设定图'}
      >
        <Link2 size={13} />
        {target.name.slice(0, 10)} · 设定 {target.refs.length}
      </button>
      {open && (
        <Sheet title={target.name + ' · 绑定设定图'} close={close}>
          <ReferenceTray target={target} change={change} />
          <p>只用于此物件。可拖入三视图或单张素材，点缩略图指定视角、用途和发送范围。</p>
          <button className="vf-primary" onClick={close}>
            完成
          </button>
        </Sheet>
      )}
    </>
  )
}
