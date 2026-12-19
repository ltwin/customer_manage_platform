import { useRef, useState } from 'react'
import { Expand, Grid2X2, X } from 'lucide-react'

export function ViewSheet({ images }: { images: { src: string; label: string }[] }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [focus, setFocus] = useState<number>()
  const many = images.length > 1
  return (
    <>
      <button
        className="px-open"
        onClick={() => {
          setFocus(undefined)
          modal.current?.showModal()
        }}
      >
        <Expand />
        {many ? '对照视图' : '放大检查'}
      </button>
      <dialog
        ref={modal}
        role="dialog"
        aria-label="检查建模素材"
        className="px-dialog"
        onKeyDown={(ev) => {
          ev.stopPropagation()
          if (!many || (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft')) return
          ev.preventDefault()
          setFocus(
            (k) =>
              ((k ?? (ev.key === 'ArrowRight' ? -1 : 0)) +
                images.length +
                (ev.key === 'ArrowRight' ? 1 : -1)) %
              images.length,
          )
        }}
      >
        <div className="px-hd">
          <strong>检查建模素材</strong>
          {many && (
            <div className="cx-segment">
              <button onClick={() => setFocus(undefined)} aria-pressed={focus === undefined}>
                <Grid2X2 />
                对照
              </button>
              {images.map(({ label }, i) => (
                <button key={label} aria-pressed={focus === i} onClick={() => setFocus(i)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          <button onClick={() => modal.current?.close()} aria-label="关闭素材对照">
            <X />
          </button>
        </div>
        <div className="px-contact" data-many={many && focus === undefined}>
          {images.map(({ src, label }, i) =>
            focus !== undefined && i !== focus ? null : (
              <button
                aria-label={'检查' + label}
                key={label}
                onClick={() => setFocus(focus === undefined ? i : undefined)}
              >
                <img alt={label} src={src} />
                <span>{label}</span>
              </button>
            ),
          )}
        </div>
        <small>
          {many ? '点击图片放大，再次点击返回对照。左右方向键切换。' : '核对裁片范围，尤其是边缘和背景。'} Esc
          关闭
        </small>
      </dialog>
    </>
  )
}
