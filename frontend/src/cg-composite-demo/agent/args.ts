export type Args = Record<string, unknown>
export function keys(a: Args, ...valid: string[]) {
  const invalid = Object.keys(a).find((k) => k !== 'version' && !valid.includes(k))
  if (invalid) throw Error('不支持的参数 ' + invalid)
}
export function string(a: Args, k: string, max = 120) {
  const v = a[k]
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw Error('请检查 ' + k + ' 的文字或对象编号')
  return v.trim()
}
export function choice<T extends string>(a: Args, k: string, values: readonly T[]): T {
  const value = values.find((v) => v === a[k])
  if (!value) throw Error('请检查 ' + k + ' 的取值')
  return value
}
export function number(a: Args, k: string, min: number, max: number) {
  const n = a[k]
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
    throw Error(k + ' 应在 ' + min + ' 到 ' + max + ' 之间')
  return n
}
export function bool(a: Args, k: string) {
  const v = a[k]
  if (typeof v !== 'boolean') throw Error('请检查 ' + k + ' 开关')
  return v
}
export function vector(a: Args, key: string, min = -10000, max = 10000): [number, number, number] {
  const v = a[key]
  if (!Array.isArray(v) || v.length !== 3) throw Error(key + ' 需要三个数值')
  const values: Args = { ...v }
  return [number(values, '0', min, max), number(values, '1', min, max), number(values, '2', min, max)]
}
export function point(value: unknown) {
  if (!Array.isArray(value) || value.length !== 2) throw Error('请按 [x,y] 指定相对位置')
  const [x, y] = value
  return { x: number({ x }, 'x', 0, 1), y: number({ y }, 'y', 0, 1) }
}
export const reason = (e: unknown) => (e instanceof Error ? e.message : '未能执行工具，请重新读取工作台')
