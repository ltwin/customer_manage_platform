import { useState, useRef, type ReactNode, type CSSProperties, type PointerEvent as Pointer } from 'react'
import { meterStudio } from '../shootbinding/version.ts'
import { X, GripHorizontal } from 'lucide-react'

function Reference({ src, clear }: { src: string; clear: () => void }) {
  const [offset, move] = useState<{ x: number; y: number }>()
  const grab = useRef<{ x: number; y: number } | undefined>(undefined)
  return (
    <div className="ph-pin" style={offset ? { left: offset.x, top: offset.y } : undefined}>
      <div
        onPointerDown={(e) => {
          const rect = e.currentTarget.parentElement!.getBoundingClientRect()
          grab.current = { x: e.clientX - rect.left, y: e.clientY - rect.top }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!grab.current) return
          const rect = e.currentTarget.parentElement!.getBoundingClientRect()
          move({
            x: Math.max(0, Math.min(innerWidth - rect.width, e.clientX - grab.current.x)),
            y: Math.max(0, Math.min(innerHeight - rect.height, e.clientY - grab.current.y)),
          })
        }}
        onLostPointerCapture={() => {
          grab.current = undefined
        }}
      >
        <GripHorizontal />
        参考图
        <button aria-label="移除参考图" onPointerDown={(e) => e.stopPropagation()} onClick={clear}>
          <X />
        </button>
      </div>
      <img alt="动作参考" draggable={false} src={src} />
    </div>
  )
}

type Dims = Partial<Record<'left' | 'right' | 'height', number>>
const key = 'v33.layout'
function defaults(): Dims {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}
  } catch {
    return {}
  }
}
type Props = {
  inspector: ReactNode
  monitor: ReactNode
  stage: ReactNode
  plan: ReactNode
  side: boolean
  compactPanel?: (next: boolean) => void
  right: boolean
  swapped: boolean
  reference?: string
  clear: () => void
}
export function WorkLayout({
  inspector,
  monitor,
  stage,
  plan,
  side,
  right,
  compactPanel,
  swapped,
  reference,
  clear,
}: Props) {
  const [dims, layout] = useState<Dims>(defaults)
  const [floor, switchSmall] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const active = useRef<keyof Dims | null>(null)
  const adjust = (id: keyof Dims, value?: number) => {
    const next = { ...dims, [id]: value }
    layout(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      /* geometry is optional */
    }
  }
  const grip = (id: keyof Dims, label: string) => {
    const drag = (e: Pointer) => {
      if (active.current !== id || !area.current) return
      const box = area.current.getBoundingClientRect()
      if (id === 'height')
        adjust(id, Math.floor(Math.max(32, Math.min(80, (100 * (e.clientY - box.y)) / box.height))))
      else
        adjust(
          id,
          Math.round(
            id === 'right'
              ? Math.max(256, Math.min(box.width * 0.4, box.right - e.clientX))
              : Math.max(250, Math.min(386, e.clientX - box.x)),
          ),
        )
    }
    return (
      <div
        className={'ph-grip ph-grip-' + id}
        role="separator"
        aria-label={label}
        aria-orientation={id === 'height' ? 'horizontal' : 'vertical'}
        title="拖动调整 · 双击复位"
        onPointerDown={(e) => {
          e.preventDefault()
          active.current = id
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={drag}
        onLostPointerCapture={() => {
          active.current = null
        }}
        onDoubleClick={() => adjust(id)}
      />
    )
  }
  return (
    <div
      className="ph-area"
      data-swap={right && swapped}
      data-panel={side}
      data-right={right}
      data-map={floor}
      ref={area}
      style={
        {
          '--ph-left': dims.left ? dims.left + 'px' : undefined,
          '--ph-right': dims.right ? dims.right + 'px' : undefined,
          '--ph-height': dims.height ? dims.height + '%' : undefined,
        } as CSSProperties
      }
    >
      {compactPanel && right && (
        <div className="ph-narrow-switch" role="group" aria-label="取景下方显示">
          <button aria-pressed={side} onClick={() => compactPanel(true)}>
            物件属性
          </button>
          <button aria-pressed={!side} onClick={() => compactPanel(false)}>
            {meterStudio ? '顶视与测光' : '顶视与清单'}
          </button>
        </div>
      )}
      {side && inspector}
      {stage}
      {monitor}
      {plan}
      {side && grip('left', '调整属性栏宽度')}
      {right && grip('right', '调整取景栏宽度')}
      {right && grip('height', '调整取景与顶视高度')}
      <button className="ph-mini-toggle" onClick={() => switchSmall(!floor)}>
        {floor ? '取景' : meterStudio ? '顶视 / 测光' : '顶视'}
      </button>
      {reference && <Reference src={reference} clear={clear} />}
    </div>
  )
}
