// Discrete photographic takes use the same native channels as the scene
// editor. Only add keys after the last existing channel / marker / relation.
import { atFrame } from '../creative-scene/rig/relations.ts'
import {
  baseValue,
  objectPaths,
  sceneBaseValue,
  sceneChannelUnit,
  sceneChannelPaths,
} from '../creative-scene/timeline/channels.ts'

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const key = (frame, value) => ({ frame, value, interp: 'constant' })
export function lastUsed(scene) {
  let last = scene.timeline?.range?.end ?? 0
  const scan = (o) => {
    for (const channel of Object.values(o.animation ?? {})) last = Math.max(last, channel.keys.at(-1).frame)
  }
  scan(scene)
  for (const m of scene.timeline?.markers ?? []) last = Math.max(last, m.frame)
  for (const obj of scene.objects) {
    scan(obj)
    last = Math.max(last, obj.bone_links?.at(-1)?.frame ?? 0)
  }
  return last
}

function additions(path, base, existing, through, samples, anchorAll) {
  const final = existing?.keys.at(-1)
  const initial = final ? final.value : base
  const changed = samples.some((s) => !same(s.value, initial))
  if (!changed && !anchorAll) return []
  const result = []
  // Do not interpolate back into a hand-edited segment. At the existing
  // right edge the sample equals the last key, even after extrapolation.
  if (through >= 0 && final?.frame !== through) result.push(key(through, initial))
  return [...result, ...samples.map((s) => key(s.frame, s.value))].map((item) => ({ path, ...item }))
}

function properties(objects) {
  const paths = new Set()
  for (const o of objects) if (o) for (const p of objectPaths(o)) paths.add(p)
  return paths
}
function relationAt(object, frame) {
  const { frame: _, ...link } = atFrame(object?.bone_links, frame) ?? { mode: 'free' }
  return link
}

// Each sample holds the complete value of the source frame BEFORE bindings.
// A bone-driven prop must never receive the already resolved hand offset twice.
export function writeTakes(target, samples, markers, fixed, environment, protect = false) {
  const additionsByID = new Map(fixed.map((o) => [o.id, o]))
  const existing = new Map(target.objects.map((o) => [o.id, o]))
  const animate = new Set()
  for (const s of samples)
    for (const [id, o] of s.values) {
      if (!existing.has(id) && !additionsByID.has(id)) additionsByID.set(id, o)
      if (s.frame !== null) animate.add(id)
    }
  const cuts = samples.filter((s) => s.frame !== null)
  const through = protect || target.timeline?.markers?.length ? lastUsed(target) : -1
  const updates = []
  for (const id of animate) {
    const prev = existing.get(id)
    const base = prev ?? additionsByID.get(id)
    const values = cuts.map((s) => s.values.get(id))
    const sets = []
    for (const path of properties([base, ...values])) {
      // A missing performer or lamp is absent at this cut. Do not move
      // invisible objects or reset the image of a shared object by mistake.
      const fallback = baseValue(base, path)
      if (fallback === undefined) continue
      const steps = cuts.map((s, i) => ({
        frame: s.frame,
        value: values[i] ? baseValue(values[i], path) : path === 'visible' ? false : fallback,
      }))
      if (steps.some((step) => step.value === undefined)) throw Error('无法在原物件写入 ' + path)
      const before = !prev && path === 'visible' && through >= 0 ? false : fallback
      const track = additions(
        path,
        before,
        prev?.animation?.[path],
        through,
        steps,
        !prev && path.startsWith('pose.') && cuts.length > 1,
      )
      sets.push(...track)
    }
    let links
    if (base.bone_links?.length || values.some((o) => o?.bone_links?.length)) {
      const old = prev?.bone_links ?? []
      const next = values.map((o, i) => ({ ...relationAt(o, cuts[i].sampleAt), frame: cuts[i].frame }))
      if (
        !prev ||
        next.some((link, i) => !same(relationAt(values[i], cuts[i].sampleAt), relationAt(prev, through)))
      ) {
        links = [...old, ...next]
      }
    }
    if (prev) {
      if (!sets.length && !links) continue
      if (prev.locked) throw Error('「' + prev.name + '」已锁定，不能改它的通道')
      updates.push({
        object_id: id,
        ...(sets.length ? { animation: { set: sets } } : {}),
        ...(links ? { bone_links: links } : {}),
      })
      continue
    }
    const obj = { ...base }
    if (through >= 0) obj.visible = false
    if (links) obj.bone_links = links
    const animation = {}
    for (const { path, ...k } of sets) (animation[path] ??= { keys: [] }).keys.push(k)
    if (sets.length) obj.animation = animation
    additionsByID.set(id, obj)
  }
  const output = []
  if (additionsByID.size) {
    let order = Math.max(-1, ...target.objects.map((o) => o.order))
    const objects = Array.from(additionsByID.values(), (o) => ({ ...o, order: ++order }))
    output.push({ op: 'add_objects', objects })
  }
  if (updates.length) output.push({ op: 'update_objects', updates })
  const base = environment ? { ...target, environment } : target
  const env = [],
    render = []
  if (cuts.length)
    for (const path of sceneChannelPaths(base)) {
      const prev = sceneBaseValue(base, path)
      if (prev === undefined) continue
      const values = cuts.map((s) => ({ frame: s.frame, value: sceneBaseValue(s.state, path) ?? prev }))
      const keys = additions(path, prev, target.animation?.[path], through, values, false)
      if (keys.length) (sceneChannelUnit(path) === 'render' ? render : env).push(...keys)
    }
  if (environment || env.length)
    output.push({
      op: 'set_environment',
      ...(environment ? { environment } : {}),
      ...(env.length ? { animation: { set: env } } : {}),
    })
  if (render.length) output.push({ op: 'set_render', animation: { set: render } })
  if (markers.length)
    output.push({
      op: 'set_timeline',
      timeline: {
        markers: [...(target.timeline?.markers ?? []), ...markers].sort((a, b) => a.frame - b.frame),
      },
    })
  return output
}
