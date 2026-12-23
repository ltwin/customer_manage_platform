// Only these short diagnostics can cross the sandbox. Never forward exception
// text, object keys, layer names or a stack from a program into a model prompt.
const explanations = {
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

export type PaintError = keyof typeof explanations
export type PaintDiagnostic = { error: PaintError; field?: string }

export function isPaintDiagnostic(v: unknown): v is PaintDiagnostic {
  if (!v || typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype) return false
  if (!('error' in v) || typeof v.error !== 'string' || !Object.hasOwn(explanations, v.error)) return false
  const keys = Object.keys(v)
  if (!('field' in v)) return keys.length === 1
  return keys.length === 2 && typeof v.field === 'string' && v.field.length <= 96 &&
    /^(?:layers\[\d{1,2}\](?:\.mask)?\.)?ops\[\d{1,4}\](?:\.(?:radius|brush|color|opacity|points\[\d{1,5}\]|from|to|colors\[[01]\]))?$|^layers\[\d{1,2}\](?:\.(?:opacity|blend|mask))?$/.test(v.field)
}

export class PaintFailure extends Error {
  readonly reason: PaintError
  readonly field?: string
  constructor(reason: PaintError, field?: string) {
    super(explanations[reason])
    this.reason = reason
    this.field = field
  }
  diagnostic(): PaintDiagnostic {
    return { error: this.reason, ...(this.field && { field: this.field }) }
  }
}
