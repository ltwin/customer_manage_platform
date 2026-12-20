import type { SceneObject } from '../api.ts'
import type { SceneModel } from '../models/cache.ts'

// The editor's modes and Tab's wheel (scene-pose-mode design「模式轮盘」):
// object mode, edit mode (face edit) and pose mode, as Blender's. Which
// modes the active object has, and the wheel's gesture as a pure state
// machine; modes/ModeWheel.tsx draws it, SceneEditor.tsx switches.

export type Mode = 'object' | 'edit' | 'pose' | 'proxy'

export const modeLabels: Readonly<Record<Mode, string>> = { object: '物体模式', edit: '编辑模式', pose: '姿态模式', proxy: '代理模式' }

/** Each mode's fixed direction on the wheel, a quarter turn each; down edits the active object's proxy component. */
export type Direction = 'left' | 'right' | 'up' | 'down'
export const modeDirections: Readonly<Record<Mode, Direction>> = { object: 'left', edit: 'right', pose: 'up', proxy: 'down' }

/** Whether a model instance's model has a skeleton: a built-in body always does. */
export const hasSkeleton = (o: SceneObject, model: SceneModel | undefined) =>
  o.kind === 'model_instance' && (!!o.model?.builtin || !!model?.manifest?.skeleton)

/**
 * The modes the active object has, in wheel order (design table): object
 * mode always; edit mode on a primitive or a model without a skeleton;
 * pose mode on a model with one. A locked object (self or ancestor) has object mode only.
 */
export function modesFor(o: SceneObject | undefined, model: SceneModel | undefined, locked = o?.locked ?? false): Mode[] {
  if (!o || locked) return ['object']
  if (o.kind === 'primitive') return ['object', 'edit']
  if (o.kind === 'model_instance') return hasSkeleton(o, model) ? ['object', 'pose'] : ['object', 'edit']
  return ['object']
}

type Point = { x: number; y: number }

/** Below this distance from the centre, px, the pointer points at nothing. */
export const deadZone = 24
/** A Tab let go within this, ms, is a tap: the wheel stays lit. */
export const tapMs = 250

/** The shown mode the pointer points at from centre, or null in the dead zone or a free direction. */
export function pointedMode(center: Point, pointer: Point, modes: readonly Mode[]): Mode | null {
  const dx = pointer.x - center.x
  const dy = pointer.y - center.y
  if (Math.hypot(dx, dy) < deadZone) return null
  // Screen y grows downward: up is −y.
  const direction: Direction = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down'
  return modes.find((m) => modeDirections[m] === direction) ?? null
}

/**
 * The wheel: closed; pressed, Tab held from at (ms) and not yet a tap; or
 * lit, after a tap, waiting for a click. hover is the mode the pointer
 * points at, shown highlighted.
 */
export type Wheel =
  | { phase: 'closed' }
  | { phase: 'pressed' | 'lit'; center: Point; at: number; modes: readonly Mode[]; hover: Mode | null }

export const closedWheel: Wheel = { phase: 'closed' }

export type WheelEvent =
  | { kind: 'tab-down'; pointer: Point; modes: readonly Mode[]; now: number }
  | { kind: 'tab-up'; now: number }
  | { kind: 'move'; pointer: Point }
  | { kind: 'click'; pointer: Point }
  | { kind: 'escape' }
  | { kind: 'blur' }

/**
 * One event on the wheel (design's state diagram): the wheel after it, and
 * the mode to enter, if any. Held Tab let go pointing at a mode enters it,
 * pointing at nothing leaves the mode as it is; a tap keeps the wheel lit
 * till a click (a mode, or nothing to close), Tab again or Esc. Losing
 * focus while held is letting go without a switch; a lit wheel stays.
 */
export function wheelStep(w: Wheel, e: WheelEvent): { wheel: Wheel; enter: Mode | null } {
  const stay = { wheel: w, enter: null }
  switch (e.kind) {
    case 'tab-down':
      if (w.phase === 'closed') return { wheel: { phase: 'pressed', center: e.pointer, at: e.now, modes: e.modes, hover: null }, enter: null }
      return w.phase === 'lit' ? { wheel: closedWheel, enter: null } : stay
    case 'tab-up':
      if (w.phase !== 'pressed') return stay
      if (e.now - w.at < tapMs) return { wheel: { ...w, phase: 'lit' }, enter: null }
      return { wheel: closedWheel, enter: w.hover }
    case 'move':
      if (w.phase === 'closed') return stay
      return { wheel: { ...w, hover: pointedMode(w.center, e.pointer, w.modes) }, enter: null }
    case 'click':
      if (w.phase !== 'lit') return stay
      return { wheel: closedWheel, enter: pointedMode(w.center, e.pointer, w.modes) }
    case 'escape':
      return w.phase === 'closed' ? stay : { wheel: closedWheel, enter: null }
    case 'blur':
      return w.phase === 'pressed' ? { wheel: closedWheel, enter: null } : stay
  }
}
