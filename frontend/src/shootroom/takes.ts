import type { Detail } from '../creative-canvas/editor/agentScene.ts'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'

export type BasePose = {
  object: string
  asset: string
  label: string
  mirror: boolean
  support?: boolean
  reason?: string
}
export type Take = {
  capability?: import('../creative-scene/render/capability.ts').RenderCapability
  headwear?: number
  retreat?: number
  bases?: BasePose[]
  kind?: 'light' | 'pose' | 'camera'
  document: string
  revision: string
  marker: string
  mode: 'clay' | 'lit'
  image?: string
  name?: string
  frame?: number
  camera?: string
  beat?: string
  adjustment?: string
  warnings?: string[]
  source?: string
}
export type Stack = { key: string; takes: Take[] }
export type RecordDetail = { tool: string; detail: Pick<Detail, 'arguments' | 'result'> }
export type TakeAction =
  'adjust' | 'camera' | 'lighting' | 'test' | 'open' | 'pick' | 'render' | 'inspect' | 'adopt'
export const actionName: Record<TakeAction, string> = {
  adjust: '改动作',
  camera: '试机位',
  lighting: '讨论光影',
  test: '做两版试灯',
  open: '定位到 3D',
  pick: '选片台',
  render: 'AI 渲染',
  inspect: '请助手审镜',
  adopt: '收录到策划',
}

type Row = Record<string, unknown>
const obj = (v: unknown): Row => (typeof v === 'object' && !!v && !Array.isArray(v) ? (v as Row) : {})
const text = (x: unknown) => (typeof x === 'string' ? x : '')
const number = (x: unknown) => (Number.isSafeInteger(x) && Number(x) >= 0 ? Number(x) : undefined)
export function result(detail: RecordDetail['detail']): Row {
  try {
    return obj(JSON.parse(detail.result ?? ''))
  } catch {
    return {}
  }
}
export function completed(blocks: AgentBlock[], tools: string[]) {
  return blocks.filter(
    (b) => b.type === 'tool' && b.state === 'succeeded' && tools.includes(text(b.payload.tool_key)),
  )
}

export function frameWarning(input: string) {
  return input.replace(/\b(prop_high|prop_low|headwear|crown)(\d*)\b/g, (_, key: string, n: string) => {
    const word: Record<string, string> = {
      prop_high: '道具尖端',
      prop_low: '道具尾端',
      headwear: '头饰',
      crown: '头顶',
    }
    return word[key] + n
  })
}

export const frameTools = ['render_view', 'direct_frame', 'compose_shots']
function decode({ tool, detail }: RecordDetail): Take[] {
  const data = result(detail)
  const args = obj(detail.arguments)
  const document = text(args.document_id) || text(data.document_id)
  const revision = String(data.scene_revision ?? data.revision ?? '')
  if (!document || !/^[1-9]\d*$/.test(revision)) return []
  if (tool === 'render_view') {
    // A side view, viewport or arbitrary camera is not necessarily the shot.
    const marker = text(args.shot)
    const image = text(data.content_revision_id)
    if (!marker || !image) return []
    return [
      {
        document,
        revision,
        marker,
        image,
        ...(data.render_capability ? { capability: data.render_capability as Take['capability'] } : {}),
        mode: args.mode === 'lit' ? 'lit' : 'clay',
      },
    ]
  }
  const shots = tool === 'compose_shots' && Array.isArray(data.shots) ? data.shots : [data]
  let design: Row = {}
  try {
    design = obj(args.design ?? JSON.parse(text(args.design_json)))
  } catch {
    /* historical calls can lack the original design */
  }
  return shots.flatMap((item, shotIndex) => {
    const row = obj(item),
      m = obj(row.marker)
    const marker = text(m.id)
    if (!marker) return []
    const mode = row.mode === 'lit' || Number(row.lights) > 0 ? 'lit' : 'clay'
    const limits = obj(row.limits ?? design.limits)
    const headwear = typeof limits.headwear_m === 'number' ? limits.headwear_m : undefined
    const retreat = typeof limits.retreat_m === 'number' ? limits.retreat_m : undefined
    const layer = obj(Array.isArray(design.shots) ? design.shots[shotIndex] : undefined)
    const bases = Array.isArray(row.actors)
      ? row.actors.flatMap((entry, i) => {
          const actor = obj(entry),
            study = obj(actor.study)
          if (!text(actor.object_id) || (!text(actor.pose_id) && !actor.performance)) return []
          return [
            {
              object: text(actor.object_id),
              asset: text(actor.pose_id) || 'natural_stand@1',
              label: text(actor.pose_id) ? text(study.base) : '自然站姿（对照）',
              mirror:
                actor.mirror === true ||
                (Array.isArray(layer.actors) && obj(layer.actors[i]).mirror === true),
              support: typeof study.support_changed === 'boolean' ? study.support_changed : undefined,
              reason: text(study.keep_reason) || undefined,
            },
          ]
        })
      : []
    const kind =
      m.variant_kind === 'light' || m.variant_kind === 'camera' || m.variant_kind === 'pose'
        ? m.variant_kind
        : undefined
    return [
      {
        document,
        revision,
        marker,
        mode,
        name: text(m.name),
        frame: number(m.frame),
        bases,
        kind,
        headwear,
        retreat,
        camera: text(m.camera_object_id),
        beat: text(row.intent),
        adjustment: text(row.adaptation),
        warnings: Array.isArray(row.warnings)
          ? row.warnings.map(text).filter(Boolean).map(frameWarning)
          : [],
        source: text(m.variant_of) || undefined,
      },
    ]
  })
}

export const identity = (t: Take) => t.document + '/' + t.marker
export const takeKey = (t: Take) => [identity(t), t.revision, t.mode].join('/')
// Preserve creation order. History is keyed by the actual marker and revision,
// never a rendered title, ordinal, current selection or timestamp.
export function contactSheet(rows: RecordDetail[]): Stack[] {
  const stacks = new Map<string, Map<string, Take>>()
  for (const row of rows)
    for (const take of decode(row)) {
      const key = identity(take)
      const history = stacks.get(key) ?? new Map<string, Take>()
      const prior = history.get(takeKey(take))
      const base = prior ?? Array.from(history.values()).at(-1)
      history.set(takeKey(take), {
        ...(base && {
          name: base.name,
          source: base.source,
          beat: base.beat,
          adjustment: base.adjustment,
          bases: base.bases,
          kind: base.kind,
          headwear: base.headwear,
          retreat: base.retreat,
        }),
        ...prior,
        ...take,
        image: take.image || prior?.image,
      })
      stacks.set(key, history)
    }
  return Array.from(stacks, ([key, history]) => ({
    key,
    takes: Array.from(history.values()).sort((a, b) => Number(a.revision) - Number(b.revision)),
  }))
}

export function numberLabel(i: number) {
  return String(i + 1).padStart(2, '0')
}
export function shortName(name: string) {
  return (
    name
      .replace(/^\s*\d{1,3}\s*[.·、-]?\s*/, '')
      .split(/[｜|]/)[0]
      ?.trim() ||
    name ||
    '未命名分镜'
  )
}

// Only use the user's frozen scene reference. A similarly named camera,
// another selection or a marker mentioned by the model is never sufficient.
export function requestedTake(
  request?: import('../creative-canvas/editor/documentExtension.ts').ResultProps['request'],
): Take | undefined {
  const scenes = request?.filter((b) => b.type === 'scene_ref' && b.scene)
  if (scenes?.length !== 1) return
  const ref = scenes[0].scene!
  if (ref.objects.length !== 1 || ref.objects[0].missing) return
  const query = request!
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
  const match = query.match(
    /「([^」]+)」(?: · |第)(\d+) 帧 · v([1-9]\d*)（(?:标记 |场景 ([\w-]+)，分镜 )(smk_[\w-]+)(?:，相机 (sobj_[\w-]+)，(光影|结构))?）/,
  )
  if (
    !match ||
    Number(match[3]) > Number(ref.revision ?? 0) ||
    (match[4] && match[4] !== ref.document_id) ||
    (match[6] && match[6] !== ref.objects[0].id)
  )
    return
  return {
    document: ref.document_id,
    revision: match[3],
    marker: match[5],
    camera: ref.objects[0].id,
    frame: Number(match[2]),
    name: match[1],
    mode: match[7] === '光影' ? 'lit' : 'clay',
  }
}

export const latest = (s: Stack) => s.takes[s.takes.length - 1]
export const labelOf = (t: Take) => (t.mode === 'lit' ? '光影' : '结构') + ' v' + t.revision
