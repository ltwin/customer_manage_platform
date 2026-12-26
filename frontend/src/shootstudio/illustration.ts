// Locally drawn costume study offered only with the opt-in sample brief.
export const illustration = new URL('./sample.svg', import.meta.url).href
export async function exampleFile() {
  const src = new Image()
  src.src = illustration
  await src.decode()
  const c = document.createElement('canvas')
  c.width = src.naturalWidth
  c.height = src.naturalHeight
  const ctx = c.getContext('2d')
  if (!ctx) throw Error('示意图暂不可用')
  ctx.drawImage(src, 0, 0)
  const blob = await new Promise<Blob>((ok, fail) =>
    c.toBlob((x) => (x ? ok(x) : fail(Error('无法载入本地示意图')))),
  )
  return new File([blob], '服装示意 · 创作改编.png', { type: 'image/png' })
}
