import type { Selection, SelectPoint, SelectShape } from '../state/selection.ts'
export type SelectionPreview = { shape: SelectShape } | { shift: SelectPoint }
function pathFor(shape: SelectShape) {
  const [a, b] = shape.points
  if (!a || !b) return ''
  if (shape.kind === 'lasso') return 'M' + shape.points.map((p) => p.x + ' ' + p.y).join('L') + 'Z'
  if (shape.kind === 'rect') return `M${a.x} ${a.y}H${b.x}V${b.y}H${a.x}Z`
  const rx = Math.abs(b.x - a.x) / 2,
    ry = Math.abs(b.y - a.y) / 2,
    y = (a.y + b.y) / 2
  return `M${a.x} ${y}a${rx} ${ry} 0 1 0 ${b.x - a.x} 0a${rx} ${ry} 0 1 0 ${a.x - b.x} 0Z`
}
function Ants({ d }: { d: string }) {
  return d ? (
    <>
      <path d={d} stroke="black" vectorEffect="non-scaling-stroke" />
      <path d={d} stroke="white" vectorEffect="non-scaling-stroke" className="cc-image-ants-dash" />
    </>
  ) : null
}
export function SelectionOverlay({
  origin,
  zoom,
  value,
  preview,
}: {
  origin: SelectPoint
  zoom: number
  value: Selection | null
  preview: SelectionPreview | null
}) {
  if (!value && !preview) return null
  const shift = preview && 'shift' in preview ? preview.shift : null
  return (
    <svg className="cc-image-ants" aria-hidden="true" data-max-coverage={value?.max}>
      <g transform={`translate(${origin.x} ${origin.y}) scale(${zoom})`}>
        {value && (
          <g transform={shift ? `translate(${shift.x} ${shift.y})` : undefined}>
            <Ants d={value.outline} />
          </g>
        )}
        {preview && 'shape' in preview && <Ants d={pathFor(preview.shape)} />}
      </g>
    </svg>
  )
}
