import type { Canvas, CanvasNode } from '../creative-canvas/editor/api.ts'

// The output might have been moved since the assistant made its proposal.
// Resolve against the live roots, leaving the user's nodes and groups alone.
export function shotPlacement(c: Pick<Canvas, 'nodes'>, scene: CanvasNode, output?: CanvasNode) {
  const gap = 72
  const width = 300
  const step = width + gap
  const roots = c.nodes.filter((n) => !n.parent_id)
  const fixed = output && roots.find((n) => n.id === output.id)
  const anchor = (fixed || roots.find((n) => n.id === scene.id))?.metadata
  const span = (output ? 2 : 3) * step - gap
  // Tallest supported image ratio is 1:3. Reserve room for the media to
  // resize after upload instead of checking the square placeholder alone.
  const fits = (x: number, y: number) =>
    roots.every(
      ({ metadata: b }) =>
        b.x + b.width + gap <= x ||
        x + span + gap <= b.x ||
        b.y + b.height + gap <= y ||
        y + 3 * width + gap <= b.y,
    )
  if (anchor) {
    const { x, y, width: w } = anchor
    if (fixed && fits(x - 2 * step, y)) return { x: x - 2 * step, y, step }
    if (fits(x + w + gap, y)) return { x: x + w + gap, y, step }
    if (fits(x, y + anchor.height + gap)) return { x, y: y + anchor.height + gap, step }
  }
  return {
    x: anchor?.x ?? 160,
    y: Math.max(40, ...roots.map((n) => n.metadata.y + n.metadata.height)) + gap,
    step,
  }
}
