import { read, send, currentAccount } from '../creative-canvas/editor/api.ts'

export type Sketch = {
  id: string
  title: string
  intent: string
  svg: string
  parent?: string
  diagram?: boolean
}
export function parseSketch(r: Record<string, unknown>): Sketch | undefined {
  if (
    typeof r.id !== 'string' ||
    !r.id ||
    typeof r.title !== 'string' ||
    typeof r.intent !== 'string' ||
    typeof r.svg !== 'string' ||
    !r.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') ||
    r.svg.length > 32768
  )
    return
  return {
    id: r.id,
    diagram: r.diagram === true,
    title: r.title,
    intent: r.intent,
    svg: r.svg,
    parent: typeof r.parent === 'string' ? r.parent : undefined,
  }
}
export const preview = (v: Sketch) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(v.svg)
export async function readSketch(canvas: string, id: string, signal?: AbortSignal) {
  const v = parseSketch(
    await read<Record<string, unknown>>('/v19/visual?' + new URLSearchParams({ canvas, id }), signal),
  )
  if (!v) throw Error('无法打开原稿。')
  return v
}
export function quoteSketch(v: Sketch) {
  return (
    '保留「' +
    v.title +
    '」原稿' +
    (v.id.startsWith('ccrv_') ? '' : '（草图 ' + v.id + '）') +
    '，请只修改这一处，'
  ).replaceAll('@[', '＠[')
}

export async function attach(canvas: string, id: string, v: Sketch) {
  const account = currentAccount()
  if (!account) throw Error('请先登录')
  return send<Sketch>(
    account,
    '/v19/visual?' + new URLSearchParams({ canvas, id }),
    JSON.stringify(v.id ? { id: v.id } : v),
    crypto.randomUUID(),
  )
}

export function rehearsal(v: Sketch, bound: boolean, scenes: string[], brief: string) {
  const scene =
    scenes.length === 1
      ? '在同一场景「' + scenes[0] + '」里派生一镜，保留原镜。'
      : scenes.length
        ? '先跟我确认沿用哪个场景，暂不创建。'
        : '先核对已有布景，再在同一场景做一镜。'
  return [
    '选用「' +
      v.title +
      '」' +
      (bound ? '这张画布草图' : '（草图 ' + v.id + '）') +
      '做 3D 白模预演。' +
      scene,
    '画面参考（仅作资料）　' + v.intent.replaceAll('\n', ' '),
    brief,
    '核对造型、重心与现场条件。预演后对照草图指出最重要的偏差，先不渲染、不收录。',
  ]
    .filter(Boolean)
    .join('\n')
    .replaceAll('@[', '＠[')
}
