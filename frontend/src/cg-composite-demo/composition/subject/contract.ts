export type Pin = {
  x: number
  y: number
  radius: number // fraction of the longest edge of the cutout
  depth: number // local thickness multiplier
  shift: number // signed fraction of the full proxy depth, toward the lens
}

export type Tool =
  | {
      name: 'fit_volume'
      args: { subject: string; depth?: number; shift?: number; roundness?: number; pins?: Pin[] }
    }
  | { name: 'set_shadow'; args: { subject: string; mode: 'off' | 'card' | 'volume' | 'linked' | 'mesh' } }
  | {
      name: 'set_normals'
      args: {
        subject: string
        source: 'flat' | 'silhouette' | 'map'
        relief?: number
        flipX?: boolean
        flipY?: boolean
        occlusion?: number
      }
    }
  | {
      name: 'set_light'
      args: { subject: string; light: string; lit?: boolean; cast?: boolean; weight?: number }
    }
  | { name: 'set_receiver'; args: { subject: string; receiver: string; cast: boolean } }
  | { name: 'set_gain'; args: { subject: string; gain: number } }
  | { name: 'prepare_nb3_normal'; args: { subject: string } }
export type Plan = { note: string; tools: Tool[] }

type Property =
  | { type: 'number'; minimum: number; maximum: number }
  | { type: 'string'; enum?: string[] }
  | { type: 'boolean' }
  | { type: 'array'; items: Schema; maxItems: number }
type Schema = {
  type: 'object'
  properties: Record<string, Property>
  required: string[]
  additionalProperties: false
}
const bound = (minimum: number, maximum: number): Property => ({ type: 'number', minimum, maximum })
const oneOf = (...values: string[]): Property => ({ type: 'string', enum: values })
const bool: Property = { type: 'boolean' }
const schema = (properties: Record<string, Property>, required: string[]): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const pin = schema(
  { x: bound(0, 1), y: bound(0, 1), radius: bound(0.02, 1), depth: bound(0.05, 3), shift: bound(-1, 1) },
  ['x', 'y', 'radius', 'depth', 'shift'],
)

// One schema describes both the provider's function tools and the local
// interpreter's allowed input. No raw object edits, network or scripts.
export function toolCatalog(subjects: string[], lights: string[], receivers: string[] = []) {
  function action(
    name: Tool['name'],
    description: string,
    properties: Record<string, Property> = {},
    required: string[] = [],
  ) {
    return {
      type: 'function',
      name,
      description,
      strict: false,
      parameters: schema({ subject: oneOf(...subjects), ...properties }, ['subject', ...required]),
    }
  }
  return [
    action(
      'fit_volume',
      '按实际蒙版拟合封闭体积代理。depth 为厚度与裁片短边之比，shift 为前后偏移与厚度之比（正向镜头），roundness 0 方直 1 圆润。可追加局部 pins，x,y 从裁片左上角归一，radius 按长边，depth 是厚度倍数，shift 是局部前后偏移。只修改形状，保留投影开关。',
      {
        depth: bound(0.02, 2),
        shift: bound(-1, 1),
        roundness: bound(0, 1),
        pins: { type: 'array', items: pin, maxItems: 16 },
      },
    ),
    action(
      'set_shadow',
      'off 只关闭外投影。其他方式开启外投影，分别使用透明平面、拟合体积、联动物件或已采用模型。',
      { mode: oneOf('off', 'card', 'volume', 'linked', 'mesh') },
      ['mode'],
    ),
    action(
      'set_normals',
      '选择平面、轮廓估算法线或已存在的贴图。relief 调整法线起伏。不自动关联灯。',
      {
        source: oneOf('flat', 'silhouette', 'map'),
        relief: bound(0, 3),
        flipX: bool,
        flipY: bool,
        occlusion: bound(0, 1),
      },
      ['source'],
    ),
    ...(lights.length
      ? [
          action(
            'set_light',
            '设置已有灯是否照亮指定主体、产生投影和附加光强度倍数。只给出需要修改的字段。',
            { light: oneOf(...lights), lit: bool, cast: bool, weight: bound(0, 4) },
            ['light'],
          ),
        ]
      : []),
    ...(receivers.length
      ? [
          action(
            'set_receiver',
            '控制所选主体是否向指定表面投影，不改变接影面本身或其他投影者。半合成可保留已有地面影，仅投向新物件。',
            { receiver: oneOf(...receivers), cast: bool },
            ['receiver', 'cast'],
          ),
        ]
      : []),
    action('set_gain', '主体的全部附加光强度倍数，0 恢复原光。', { gain: bound(0, 4) }, ['gain']),
    action('prepare_nb3_normal', '用户明确需要 NB3 或云端法线时准备一个待确认的法线请求，不会提交。'),
  ]
}

function valid(s: Schema, raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  if (!s.required.every((k) => Object.hasOwn(raw, k))) return false
  return Object.entries(raw).every(([k, v]) => {
    if (!Object.hasOwn(s.properties, k)) return false
    const p = s.properties[k]
    switch (p.type) {
      case 'array':
        return Array.isArray(v) && v.length <= p.maxItems && v.every((i) => valid(p.items, i))
      case 'boolean':
        return typeof v === 'boolean'
      case 'number':
        return Number.isFinite(v) && v >= p.minimum && v <= p.maximum
      case 'string':
        return typeof v === 'string' && (!p.enum || p.enum.includes(v))
    }
  })
}

export function verifyTools(
  raw: unknown,
  subjects: string[],
  lights: string[],
  receivers: string[] = [],
): Tool[] {
  const catalog = toolCatalog(subjects, lights, receivers)
  if (!Array.isArray(raw) || raw.length > 64) throw Error('工具清单无效')
  return raw.map((item) => {
    const t = catalog.find((c) => c.name === item?.name)
    if (
      !t ||
      !valid(t.parameters, item.args) ||
      (item.name === 'set_light' &&
        item.args.cast === undefined &&
        item.args.lit === undefined &&
        item.args.weight === undefined)
    )
      throw Error('助手返回了越界或不完整的操作，原设置未改')
    return { name: t.name, args: item.args } as Tool
  })
}
