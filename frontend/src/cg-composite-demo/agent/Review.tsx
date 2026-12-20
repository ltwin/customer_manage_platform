import { ChevronLeft, ChevronRight, CircleCheck, Expand, Sparkles, X } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import type { EditorHost, Permit } from './host.ts'

export function LocalReceipt({ host, step }: { host: EditorHost; step: string }) {
  const note = useSyncExternalStore(host.subscribe, () => host.getNote(step))
  if (!note) return null
  return (
    <p className={'ca-receipt is-' + note.kind}>
      {note.kind === 'done' && <CircleCheck size={12} aria-hidden />}
      {note.text}
    </p>
  )
}

export function Review({ value }: { value: Permit }) {
  const [index, show] = useState(0)
  const gallery = useRef<HTMLDialogElement>(null)
  const p = value.prompt
  const frames = p.images ?? []
  const move = (delta: number) => show((current) => (current + delta + frames.length) % frames.length)
  return (
    <section className={p.sharingNotice ? 'ca-review is-preview' : 'ca-review'} aria-label="助手等待确认">
      <strong>
        <Sparkles size={14} />
        {p.title}
      </strong>
      {p.detail && <p>{p.detail}</p>}
      {frames.length > 0 && (
        <>
          <div className="ca-strip">
            {frames.map(({ label, src }, i) => (
              <figure key={i}>
                <button
                  aria-label={'放大查看' + label}
                  type="button"
                  onClick={() => {
                    show(i)
                    gallery.current?.showModal()
                  }}
                >
                  <img src={src} alt={label} />
                  <Expand size={14} aria-hidden />
                </button>
                <figcaption>{label}</figcaption>
              </figure>
            ))}
          </div>
          <dialog
            ref={gallery}
            className="ca-gallery"
            aria-label="核对图片"
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'ArrowLeft') move(-1)
              if (e.key === 'ArrowRight') move(1)
            }}
          >
            <header>
              <strong>{frames[index].label}</strong>
              {frames.length > 1 && (
                <>
                  <button type="button" aria-label="上一张预览" onClick={() => move(-1)}>
                    <ChevronLeft size={16} />
                  </button>
                  <span>
                    {index + 1} / {frames.length}
                  </span>
                  <button type="button" aria-label="下一张预览" onClick={() => move(1)}>
                    <ChevronRight size={16} />
                  </button>
                </>
              )}
              <button type="button" aria-label="关闭图片预览" onClick={() => gallery.current?.close()}>
                <X size={16} />
              </button>
            </header>
            <img alt={frames[index].label} src={frames[index].src} />
          </dialog>
        </>
      )}
      {p.localEdit && (
        <details>
          <summary>查看改动参数</summary>
          <pre>{JSON.stringify(value.call.args, null, 2)}</pre>
        </details>
      )}
      {p.sharingNotice && <p className="ca-notice">{p.sharingNotice}</p>}
      <div className="ca-actions">
        {p.options.map((option, i) => (
          <button key={i} type="button" onClick={() => value.answer(option)}>
            {option}
          </button>
        ))}
        <button type="button" onClick={() => value.answer()}>
          跳过
        </button>
      </div>
    </section>
  )
}
