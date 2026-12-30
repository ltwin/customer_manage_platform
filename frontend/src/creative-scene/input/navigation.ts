// Viewport navigation, Blender style. The middle button and Alt + left drag
// both orbit (Shift pans, Ctrl dollies). The wheel depends on the device:
// a mouse wheel dollies, two fingers on a trackpad orbit. Browsers do not say
// which device sent a wheel event, so the editor guesses and the photographer
// can choose in the View menu.

export type Device = 'mouse' | 'trackpad'
export type DevicePreference = 'auto' | Device

export type WheelSample = {
  deltaX: number
  deltaY: number
  deltaMode: number
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
  /** Event time in milliseconds. */
  t: number
}

export type WheelAction =
  | { kind: 'dolly'; amount: number }
  | { kind: 'orbit'; dx: number; dy: number }
  | { kind: 'pan'; dx: number; dy: number }

const lineHeight = 16
const pageHeight = 800

/** Wheel deltas in pixels, whatever unit the browser reported. */
export function pixels(e: Pick<WheelSample, 'deltaX' | 'deltaY' | 'deltaMode'>): { dx: number; dy: number } {
  const k = e.deltaMode === 1 ? lineHeight : e.deltaMode === 2 ? pageHeight : 1
  return { dx: e.deltaX * k, dy: e.deltaY * k }
}

/**
 * What one wheel event does. A pinch arrives as a wheel with ctrlKey set, so
 * ctrlKey (and Cmd) always dollies, in either mode.
 */
export function wheelAction(e: WheelSample, device: Device): WheelAction {
  const { dx, dy } = pixels(e)
  if (e.ctrlKey || e.metaKey) return { kind: 'dolly', amount: dy }
  if (device === 'mouse') return e.shiftKey ? { kind: 'pan', dx: 0, dy } : { kind: 'dolly', amount: dy }
  return e.shiftKey ? { kind: 'pan', dx, dy } : { kind: 'orbit', dx, dy }
}

/** Radians of camera turn per pixel of two-finger swipe. */
const orbitSpeed = 0.004

/**
 * The camera-controls rotate() angles for a two-finger swipe. The view
 * follows the fingers, like the Shift pan and like Blender with the system's
 * natural scrolling: fingers moving right (deltaX < 0) turn the scene as a
 * middle-button drag to the right does, which is a negative azimuth.
 */
export function orbitAngles(dx: number, dy: number): [azimuth: number, polar: number] {
  return [dx * orbitSpeed, dy * orbitSpeed]
}

/**
 * Guesses the device from recent wheel events, or null when unsure.
 *
 * Working hypothesis until the recorded device samples are in: a trackpad
 * reports pixel deltas with sideways movement, fractions or runs of small
 * steps; a mouse wheel reports lines, or the same large step every notch.
 * Pinches (ctrlKey) say nothing about the device.
 */
export function classifyWheel(samples: readonly WheelSample[]): Device | null {
  const recent = samples.filter((s) => !s.ctrlKey).slice(-8)
  if (!recent.length) return null
  if (recent.some((s) => s.deltaMode !== 0)) return 'mouse'
  if (recent.some((s) => Math.abs(s.deltaX) > 0.5)) return 'trackpad'
  if (recent.some((s) => !Number.isInteger(s.deltaY))) return 'trackpad'
  const steps = recent.map((s) => Math.abs(s.deltaY)).filter((v) => v > 0)
  if (steps.length >= 3 && steps.every((v) => v < 10)) return 'trackpad'
  if (steps.length >= 2 && steps.every((v) => v >= 50 && v === steps[0])) return 'mouse'
  return null
}

/** The device in use: the photographer's choice wins over the guess. */
export function resolveDevice(preference: DevicePreference, guessed: Device | null): Device {
  if (preference !== 'auto') return preference
  return guessed ?? 'mouse'
}

export type ButtonAction = 'rotate' | 'truck' | 'dolly' | 'none'

/**
 * Which camera action each button drives, given the held modifiers. The
 * right button never drives the camera: it opens menus and cancels.
 */
export function buttonActions(mods: { alt: boolean; shift: boolean; ctrl: boolean }): {
  left: ButtonAction
  middle: ButtonAction
} {
  const drag: ButtonAction = mods.shift ? 'truck' : mods.ctrl ? 'dolly' : 'rotate'
  return { left: mods.alt ? drag : 'none', middle: drag }
}

// Match the editor's controls in units of viewport height and CSS pixels.
// Camera-controls uses 2π per viewport and a 0.95 zoom step per eight pixels.
export const navigationSpeed = { orbit: 1, dolly: 1, truck: 2, orthoTruck: 1 } as const
export function dragOrbit(dx: number, dy: number, height: number) {
  const degrees = (360 * navigationSpeed.orbit) / Math.max(1, height)
  return { yaw: -dx * degrees, elevation: dy * degrees }
}
export function dragZoom(dy: number) {
  return Math.pow(0.95, (dy * navigationSpeed.dolly) / 8)
}

export function pointerAction(e: {
  button: number
  altKey: boolean
  shiftKey: boolean
  ctrlKey: boolean
}): ButtonAction {
  const actions = buttonActions({ alt: e.altKey, shift: e.shiftKey, ctrl: e.ctrlKey })
  return e.button === 1 ? actions.middle : e.button === 0 ? actions.left : 'none'
}

/** A gesture belongs to the device chosen on the first viewport it crosses. */
export function wheelInput(
  e: WheelEvent,
  recent: WheelSample[],
  preference: DevicePreference,
  previous?: Device | null,
) {
  const sample: WheelSample = {
    deltaX: e.deltaX,
    deltaY: e.deltaY,
    deltaMode: e.deltaMode,
    ctrlKey: e.ctrlKey,
    shiftKey: e.shiftKey,
    altKey: e.altKey,
    metaKey: e.metaKey,
    t: e.timeStamp,
  }
  const samples = [...recent.filter((s) => sample.t - s.t < 400), sample].slice(-12)
  const guess = classifyWheel(samples) ?? previous ?? null
  return { samples, guess, action: wheelAction(sample, resolveDevice(preference, guess)) }
}
const preferenceKey = 'creative-scene:navigation-device'

export function readPreference(storage: Pick<Storage, 'getItem'> | undefined): DevicePreference {
  try {
    const v = storage?.getItem(preferenceKey)
    return v === 'mouse' || v === 'trackpad' ? v : 'auto'
  } catch {
    return 'auto'
  }
}

export function writePreference(storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined, p: DevicePreference) {
  try {
    if (p === 'auto') storage?.removeItem(preferenceKey)
    else storage?.setItem(preferenceKey, p)
  } catch {
    // Without storage the choice lasts until the page closes.
  }
}

/**
 * Where the camera stands for the number-row views, in view space (Blender:
 * Z up, the front facing -Y, so the front view looks along +Y).
 */
export const viewDirections = {
  'view-front': [0, -1, 0],
  'view-back': [0, 1, 0],
  'view-right': [1, 0, 0],
  'view-left': [-1, 0, 0],
  'view-top': [0, 0, 1],
  'view-bottom': [0, 0, -1],
} as const

/** The axis widget in the viewport's top-right corner, in CSS pixels. */
export const axisWidget = { margin: 64, radius: 40, hit: 12 }

type V3 = { x: number; y: number; z: number }
const dot = (a: readonly number[], b: V3) => a[0] * b.x + a[1] * b.y + a[2] * b.z

/**
 * Which axis head of the widget a press lands on, as the direction the
 * camera should stand in; null when it misses them all. The widget turns
 * with the camera, so a head sits at its axis projected on the camera's
 * right and up vectors. Overlapping heads go to the one nearer the viewer.
 */
export function axisHeadAt(
  press: { x: number; y: number },
  center: { x: number; y: number },
  camera: { right: V3; up: V3; toViewer: V3 },
): readonly number[] | null {
  let best: { dir: readonly number[]; depth: number } | null = null
  for (const axis of [0, 1, 2])
    for (const sign of [1, -1]) {
      const dir = [0, 0, 0]
      dir[axis] = sign
      const x = center.x + axisWidget.radius * dot(dir, camera.right)
      const y = center.y - axisWidget.radius * dot(dir, camera.up)
      if (Math.hypot(press.x - x, press.y - y) > axisWidget.hit) continue
      const depth = dot(dir, camera.toViewer)
      if (!best || depth > best.depth) best = { dir, depth }
    }
  return best?.dir ?? null
}
