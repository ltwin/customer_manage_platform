import { handleProblem } from './handle.ts'
import { move, put, type Handle } from '../shootpose/adjust.ts'
import { Quaternion, Vector3 } from 'three'
import type { SceneTransform } from '../creative-scene/api.ts'
import {
  hand,
  measure,
  palmSocket,
  quat,
  report,
  contactMiss,
  contactNote,
  resolveLink,
  sideOf,
  space,
  withHand,
  turnPole,
  type Link,
  type Report,
  gripPose,
} from '../creative-scene/rig/attachments.ts'
import { type HandSide } from '../creative-scene/pose/semantic.ts'
import { type BodyRig, up, rad } from '../shootpose/body.ts'
import { type Take } from '../shootpose/frame.ts'
import {
  gear,
  gripRange,
  implementsList,
  mount,
  swap,
  canShare,
  type Gear,
  type Item,
} from '../shootpose/props.ts'

export function sockets(g: Gear) {
  return [...(g.link?.driver ? [g.link.driver] : []), ...(g.link?.targets ?? [])]
}
const shape = (g: Gear): SceneTransform => ({
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [g.size * g.width, g.size, g.size],
})
export function currentPose(rig: BodyRig, t: Take, g: Gear) {
  rig.set(t.pose)
  return mount(rig, g).objects[0].transform
}
export function gripStats(rig: BodyRig, t: Take, g: Gear): Report[] {
  const object = currentPose(rig, t, g)
  return sockets(g).map((k) => report(space(rig.rig), k, object))
}
export function hasHand(g: Gear, side: HandSide) {
  return g.link ? sockets(g).some((k) => k.bone === hand(side)) : g.two || g.side === side
}
export function gripBounds(g: Gear) {
  const [lo, hi] = gripRange(g.kind)
  return [lo + 0.026 / g.size, hi - 0.026 / g.size]
}

// Capture the authored pose, including the angle of the blade. Do not
// recompute this offset from changing finger positions in subsequent edits.
export function calibrate(rig: BodyRig, g: Gear): Gear {
  const initial = mount(rig, { ...g, link: undefined }),
    t = initial.objects[0].transform
  const point = [0, -g.slide / g.size, 0]
  const s = space(rig.rig)
  const driver = measure(s, t, hand(g.side), point)
  const link: Link = { frame: 0, mode: 'follow', driver }
  if (g.two && canShare(g.kind)) {
    const other = [0, point[1] + (initial.gap * (g.reverse ? 1 : -1)) / g.size, 0]
    link.targets = [measure(s, t, hand(swap(g.side)), other)]
  }
  return { ...g, link }
}

export function syncGrip(rig: BodyRig, t: Take, reset = false): Take {
  if (!t.gear.length) return t
  rig.set(t.pose)
  let pose = t.pose
  let changed = false
  const items = t.gear.map((g) => {
    let item = g
    if (!g.link || (reset && g.link.mode === 'follow' && g.link.driver?.bone === hand(g.side))) {
      item = calibrate(rig, g)
      changed = true
    }
    const k = item.link!
    if (k.targets?.length) pose = resolveLink(space(rig.rig), pose, k, shape(item)).pose
    return item
  })
  return changed || pose !== t.pose ? { ...t, pose, gear: changed ? items : t.gear } : t
}

function changeItem(t: Take, g: Gear, next: Gear, pose = t.pose): Take {
  return { ...t, pose, gear: t.gear.map((item) => (item === g ? next : item)) }
}
export function lockItem(rig: BodyRig, t: Take, g: Gear): Take {
  const placement = currentPose(rig, t, g)
  const targets = sockets(g).filter((s) => ['rightHand', 'leftHand'].includes(s.bone))
  if (!targets.length) return releaseItem(rig, t, g)
  return changeItem(t, g, { ...g, link: { mode: 'fixed', frame: 0, targets, placement } })
}
export function releaseItem(rig: BodyRig, t: Take, g: Gear): Take {
  return changeItem(t, g, {
    ...g,
    two: false,
    link: { mode: 'free', frame: 0, placement: currentPose(rig, t, g) },
  })
}
export function freeSupport(t: Take, g: Gear): Take {
  const k = g.link!
  return changeItem(t, g, {
    ...g,
    two: false,
    link: { ...k, targets: k.targets?.filter((s) => s.bone === hand(g.side)) },
  })
}
export function attachKept(rig: BodyRig, t: Take, g: Gear, bone: string, snap: boolean): Take {
  const s = space(rig.rig),
    placement = currentPose(rig, t, g)
  const side = bone === 'rightHand' || bone === 'leftHand' ? sideOf(bone) : undefined
  const prev = side && sockets(g).find((k) => k.bone === bone)
  const point = prev?.point ?? [0, -g.slide / g.size, 0]
  const pose = snap && side ? gripPose(t.pose, side) : t.pose
  rig.set(pose)
  const driver = snap
    ? side
      ? palmSocket(s.rig, side, point)
      : { bone, point, position: [0, 0, 0], rotation: [0, 0, 0, 1] }
    : measure(s, placement, bone, point)
  if (snap && side) {
    const m = rig.palm(side)
    const axis = m.across
    const roll = new Quaternion().setFromAxisAngle(up, rad(g.roll))
    const rotation = new Quaternion()
      .setFromUnitVectors(up, axis.y < -0.2 ? axis.negate() : axis)
      .multiply(roll)
    driver.rotation = rig.rotation(bone).invert().multiply(rotation).normalize().toArray()
  }
  const targets = !snap && prev ? sockets(g).filter((k) => k.bone !== bone) : []
  return changeItem(
    t,
    g,
    {
      ...g,
      side: side ?? g.side,
      two: !!targets.length,
      link: { frame: 0, mode: 'follow', driver, targets },
    },
    pose,
  )
}
export function addSupport(rig: BodyRig, t: Take, g: Gear, metres?: number) {
  const transform = currentPose(rig, t, g),
    s = space(rig.rig)
  const first = sockets(g)[0]
  if (!first) throw Error('请先用一只手握住道具')
  const [lo, hi] = gripBounds(g)
  const where = first.point[1]
  const distance =
    metres ??
    (g.kind === '大剑' ? 0.19 : ['长枪', '长棍', '双手斧', '大锤', '法杖'].includes(g.kind) ? 0.27 : 0.135)
  // Prefer the pommel side. When that would exceed reach, compare the
  // opposite side of a long shaft and shorter, still distinct hand spans.
  const dir = g.reverse ? 1 : -1
  const candidates = []
  for (const sign of [dir, -dir]) {
    for (const span of [distance, distance * 0.75, 0.11, 0.085]) {
      const y = Math.max(lo, Math.min(hi, where + (sign * span) / g.size))
      if (Math.abs(y - where) * g.size < 0.08499) continue
      const next = withHand(s, t.pose, transform, swap(g.side), [0, y, 0], sign > 0)
      candidates.push({
        next,
        score:
          next.report.error +
          Math.abs(Math.abs(y - where) * g.size - distance) * 0.02 +
          (dir === sign ? 0 : 0.006),
      })
      if (next.report.error < 0.001) break
    }
    if (candidates.some((c) => c.next.report.error < 0.001)) break
  }
  candidates.sort((a, b) => a.score - b.score)
  const result = candidates[0]?.next
  if (!result) throw Error('两只手在握柄上放不下，请移开主握点或加长道具')
  return changeItem(
    t,
    g,
    {
      ...g,
      two: true,
      link: { ...g.link!, targets: g.link?.mode === 'fixed' ? [first, result.socket] : [result.socket] },
    },
    result.pose,
  )
}
export function transfer(rig: BodyRig, t: Take, g: Gear, keepBoth = true) {
  const issue = handleProblem(g.kind, g.size, sockets(g))
  if (issue) throw Error(issue)
  const to = swap(g.side),
    s = space(rig.rig)
  const next = t,
    item = g
  if (!g.two) {
    const transform = currentPose(rig, t, g)
    const point = sockets(g)[0]?.point ?? [0, -g.slide / g.size, 0]
    const grab = withHand(s, t.pose, transform, to, point)
    if (contactMiss(grab.report) > 0.003) throw Error(contactNote(grab.report) + '，移近后再换手')
    const link: Link = { frame: 0, mode: 'follow', driver: measure(s, transform, hand(to), point) }
    return changeItem(t, g, { ...g, link, side: to }, grab.pose)
  }
  const transform = currentPose(rig, t, item)
  const contacts = sockets(item)
  const grip = contacts.find((k) => k.bone === hand(to))!
  const check = report(s, grip, transform)
  if (contactMiss(check) > 0.003) throw Error('副手尚未握稳。' + contactNote(check) + '，请先让手掌贴合握点')
  const driver = measure(s, transform, hand(to), grip.point)
  const targets = keepBoth ? contacts.filter((k) => k.bone !== hand(to)) : []
  return changeItem(next, item, {
    ...item,
    side: to,
    two: !!targets.length,
    reverse: !item.reverse,
    slide: -driver.point[1] * g.size,
    link: { mode: 'follow', frame: 0, driver, targets },
  })
}
export function poleTurn(rig: BodyRig, t: Take, g: Gear, side: HandSide, degrees: number) {
  rig.set(t.pose)
  const k = g.link!
  const targets = k.targets?.map((h) =>
    h.bone === hand(side) ? turnPole(space(rig.rig), h, rad(degrees)) : h,
  )
  return changeItem(t, g, { ...g, link: { ...k, targets } })
}
export function supportSlide(t: Take, g: Gear, y: number) {
  const k = g.link!
  const targets = k.targets?.map((h) => (h.bone === hand(swap(g.side)) ? { ...h, point: [0, y, 0] } : h))
  return changeItem(t, g, { ...g, link: { ...k, targets } })
}
export function adjustItem(t: Take, g: Gear, patch: Partial<Gear>) {
  const m = { ...g, ...patch },
    link = structuredClone(g.link!)
  const turn = rad(m.roll - g.roll)
  const q = new Quaternion().setFromAxisAngle(up, turn)
  if (g.reverse !== m.reverse) q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI))
  if (link.driver) {
    const driver = link.driver
    driver.rotation = quat(driver.rotation).multiply(q).normalize().toArray()
    const dy = -m.slide / m.size - driver.point[1]
    driver.point[1] += dy
    for (const target of link.targets ?? []) target.point[1] += dy
  }
  if (link.placement) {
    link.placement = {
      ...link.placement,
      scale: shape(m).scale,
      rotation: quat(link.placement.rotation).multiply(q).normalize().toArray(),
    }
  }
  return changeItem(t, g, { ...m, link })
}
export function place(t: Take, g: Gear, placement: SceneTransform) {
  return changeItem(t, g, { ...g, link: { ...g.link!, placement } })
}
export function stand(rig: BodyRig, t: Take, g: Gear) {
  const placement = currentPose(rig, t, g)
  const length = implementsList[g.kind],
    [lo] = gripRange(g.kind)
  const y = (length + lo) * g.size
  const locked = lockItem(rig, t, g),
    item = locked.gear[t.gear.indexOf(g)]
  const p = placement.position
  const base = { position: [p[0], y, p[2]], rotation: [1, 0, 0, 0], scale: placement.scale }
  // Preserve the angle of each forearm as far as the new vertical shaft
  // allows. A vertical sword must not flip the performer's wrists backwards.
  const s = space(rig.rig)
  let pose = t.pose
  const targets = sockets(item).map((h) => {
    const grip = withHand(s, pose, base, sideOf(h.bone), h.point, true)
    pose = grip.pose
    return grip.socket
  })
  return changeItem(t, g, { ...item, link: { mode: 'fixed', targets, placement: base, frame: 0 } }, pose)
}
export function changeProp(rig: BodyRig, t: Take, g: Gear, kind: Item) {
  const m = { ...gear(kind, g.side), two: g.two && canShare(kind), roll: g.roll }
  const prev = currentPose(rig, t, g)
  const first = sockets(g)[0]
  if (!first || g.link?.mode === 'free')
    return changeItem(t, g, {
      ...m,
      link: { mode: 'free', frame: 0, placement: { ...prev, scale: shape(m).scale } },
    })
  const [lo, hi] = gripBounds(m)
  const clamp = (y: number) => Math.max(lo, Math.min(hi, y))
  const primary = clamp(first.point[1] * g.size)
  const driver = { ...first, point: [0, primary, 0] }
  const second = sockets(g)[1]
  const at = second && clamp(second.point[1] * g.size)
  const dual = m.two && second && Math.abs(primary - at) >= 0.085
  const targets = dual ? [{ ...second, point: [0, at, 0] }] : []
  const fixed = g.link?.mode === 'fixed'
  const link: Link = fixed
    ? {
        mode: 'fixed',
        frame: 0,
        placement: { ...prev, scale: shape(m).scale },
        targets: [driver, ...targets],
      }
    : { mode: 'follow', frame: 0, driver, targets }
  let next = changeItem(t, g, { ...m, slide: -primary, reverse: g.reverse, two: !!dual, link })
  if (m.two && !dual) next = addSupport(rig, next, next.gear[t.gear.indexOf(g)])
  return next
}

export function selectItem(rig: BodyRig, t: Take, side: HandSide, kind: Item) {
  const own = t.gear.find((item) => item.side === side)
  if (own) return own.kind === kind ? t : changeProp(rig, t, own, kind)
  const shared = t.gear.find((item) => item.two && hasHand(item, side))
  return put(rig, shared ? freeSupport(t, shared) : t, side, kind)
}

export function dragJoint(rig: BodyRig, t: Take, key: Handle, goal: Vector3): Take {
  const g = t.gear.find((a) => a.link?.targets?.some((s) => s.bone === key))
  if (!g) return move(rig, t, key, goal)
  const object = currentPose(rig, t, g)
  const before = rig.point(key)
  const offset = goal.clone().sub(before)
  if (g.link?.mode === 'fixed') {
    const position = object.position.map((v, i) => v + offset.getComponent(i))
    return place(t, g, { ...object, position })
  }
  // A support hand is constrained to the shaft. A drag on that wrist
  // slides the grip along the shaft instead of silently dropping IK.
  const [main, sub] = sockets(g)
  const axis = up.clone().applyQuaternion(quat(object.rotation))
  const [lo, hi] = gripBounds(g)
  const y = sub.point[1] + offset.dot(axis) / g.size
  const start = sub.point[1] < main.point[1] ? lo : main.point[1] + 0.085 / g.size
  const end = sub.point[1] < main.point[1] ? main.point[1] - 0.085 / g.size : hi
  if (start > end) return t
  return supportSlide(t, g, Math.max(start, Math.min(end, y)))
}
