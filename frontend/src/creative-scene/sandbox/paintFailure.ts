// Only these short diagnostics can cross the sandbox. Never forward exception
// text, object keys, layer names or a stack from a program into a model prompt.
const legacy = {
  syntax: '绘画指令中有不支持的写法',
  runtime: '这次绘画没有正常完成',
  invalid: '绘画参数或指令无效，请检查画幅、坐标、蒙版和笔尖',
  limit: '绘画指令超过上限，请减少笔触或缩小绘制范围',
  layers: '绘画一次最多新增 16 层，已超过上限',
  operations: '绘画指令总数超过 4096 条上限',
  points: '笔迹点数超过 65536 个上限',
  stamps: '笔印超过 131072 枚上限，请缩短或拆分笔迹',
  fills: '填充与渐变合计超过 8 次上限',
  area: '笔印与填充的预计覆盖面积超过 16 倍画幅上限',
  bytes: '绘画输出超过 1 MiB 上限',
  radius: '画笔太大或太小，请调整笔尖大小',
  coordinates: '绘画位置超出了画幅',
  opacity: '不透明度超出范围',
  pressure: '笔压超出范围',
  color: '颜色或蒙版灰度不符合要求',
  blend: '图层混合模式不可用',
  brush: '请选择支持的笔尖',
  gradient: '渐变的起点与终点不能重合',
  timeout: '绘画用时太长，请简化后重试',
  empty: '这次绘画没有改变可编辑范围内的像素',
  target: '在已有图层上只能绘制一个面',
} as const

const explanations = {
  ...legacy,
  nonfinite: '笔路坐标出现 NaN 或无穷大，请检查重合点、端点切线和除数',
  parse: '绘画程序有语法错误，请检查括号、引号与分隔符',
  restricted: '绘画程序使用了沙箱外的接口',
  reference: '绘画程序引用了未定义或尚未初始化的变量',
  type: '绘画程序调用或读取了不匹配的值',
  range: '绘画程序的数值、数组长度或递归深度超出范围',
  output: '请返回笔触数组或含 layers 的对象',
  layer_key: '图层键须有效且在本次输出中唯一',
  layer_name: '图层名称须为 1 至 200 个字符',
  operation: '请检查绘画指令的类型和必填字段',
  document_layers: '文档图层总数超过 512 层',
  sample_empty: '取样范围内没有可见像素，整批操作未写入',
  work: '本次长笔迹覆盖的计算区域过大，请按独立笔组分次提交',
  module: 'code 需要默认导出绘画函数。请用 export default ({width,height}) => [...]',
  erase_locked: '图层已锁定透明像素，无法擦除',
  soften: '柔化半径须为 1–16 整数像素',
  shape: '扁平度要大于 0 且不超过 1，角度为有限数，随笔转向为布尔值',
  path_points: '曲线控制点须为四个有限二元点，取样和取段请提供非空二元点列',
  path_segments: '曲线段数须为正整数，最多 65535 段',
  path_range: '取样比例须在 0 至 1 之间，取段起点不得晚于终点，偏移须为有限像素数',
  width_px: '请设置大于 0 且不超过 5000 像素的笔径',
  flow: '流量必须在 0 至 1 之间',
  dynamics: '请检查收锋长度、压感开关和沿程轨迹',
  segments: '线段与笔印合计超过 131072，请从此笔拆分',
  length: '精细路径总长超过 262144 像素，请缩短或从此笔拆分',
  tiles: '累计绘制块数超过 16384，请缩小范围或从此笔拆分',
  memory: '暂存和绘制工作内存超过 512 MiB，请拆分绘制',
} as const

export type PaintError = keyof typeof explanations
export type PaintUsage = { used: number; limit: number }
export type PaintDiagnostic = { error: PaintError; field?: string; usage?: PaintUsage }

function validUsage(v: unknown): v is PaintUsage {
  return !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype &&
    Object.keys(v).length === 2 && 'used' in v && 'limit' in v &&
    typeof v.used === 'number' && typeof v.limit === 'number' &&
    Number.isSafeInteger(v.used) && Number.isSafeInteger(v.limit) && v.used > v.limit && v.limit > 0
}

const legacyPath = /^(?:layers\[\d{1,2}\](?:\.mask)?\.)?ops\[\d{1,4}\](?:\.(?:radius|brush|color|opacity|points\[\d{1,5}\]|from|to|colors\[[01]\]))?$|^layers\[\d{1,2}\](?:\.(?:opacity|blend|mask))?$/
const studioPath = /^(?:layers\[\d{1,2}\](?:\.mask)?\.)?ops\[\d{1,4}\]\.(?:aspect|angle_deg|follow|hardness|blur_px|dynamics\.(?:hardness|aspect|angle_deg|interpolation)|dynamics\.colors(?:\[\d{1,5}\])?)$/
const finePath = /^(?:layers\[\d{1,2}\](?:\.mask)?\.)?ops\[\d{1,4}\]\.(?:points|width_px|flow|dynamics(?:\.(?:pressure_size|pressure_opacity|min_width_px|start_px|end_px|width|opacity))?)$/

export function isPaintDiagnostic(v: unknown, version: 1 | 2 = 1, studio = false): v is PaintDiagnostic {
  if (!v || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return false
  if (!('error' in v) || typeof v.error !== 'string' || !Object.hasOwn(version === 1 ? legacy : explanations, v.error)) return false
  const keys = Object.keys(v).filter(k => k !== 'usage')
  if ('usage' in v && (!validUsage(v.usage) ||
    !/^(?:stamps|length|segments|work|area|tiles|points|fills|bytes|layers|operations|memory)$/.test(v.error))) return false
  if (v.error === 'module' || v.error.startsWith('path_')) return studio && keys.length === 1
  if (!studio && /^(?:nonfinite|shape|soften|erase_locked|work|parse|restricted|reference|type|range|output|layer_key|layer_name|operation)$/.test(v.error)) return false
  if (v.error === 'document_layers' || v.error === 'sample_empty') return false // Host-only observations.
  if (!('field' in v)) return keys.length === 1
  if (keys.length !== 2 || typeof v.field !== 'string' || v.field.length > 96) return false
  if (studio && (v.error === 'parse' || v.error === 'restricted'))
    return /^code:[1-9]\d{0,4}:[1-9]\d{0,4}$/.test(v.field)
  return legacyPath.test(v.field) || (version === 2 && (finePath.test(v.field) || (studio && studioPath.test(v.field))))
}

const usageTitle: Partial<Record<PaintError, string>> = {
  length: '本次笔迹累计长度超限（像素）', area: '累计覆盖面积超限（平方像素）',
  segments: '累计线段与笔印超限', stamps: '笔印数量超限', bytes: '输出大小超限（字节）',
}

export function overBudget(reason: PaintError, path: string | undefined, used: number, limit: number) {
  const usage = { used: Math.ceil(used), limit }
  return new PaintFailure(reason, path, validUsage(usage) ? usage : undefined)
}

export class PaintFailure extends Error {
  readonly reason: PaintError
  readonly field?: string
  readonly usage?: PaintUsage
  constructor(reason: PaintError, field?: string, usage?: PaintUsage) {
    super(usage ? (usageTitle[reason] ?? explanations[reason]) +
      '（已达 ' + usage.used + '，上限 ' + usage.limit + '）' : explanations[reason])
    this.usage = usage
    this.reason = reason
    this.field = field
  }
  diagnostic(): PaintDiagnostic {
    return { error: this.reason, ...(this.field && { field: this.field }), ...(this.usage && { usage: this.usage }) }
  }
}
