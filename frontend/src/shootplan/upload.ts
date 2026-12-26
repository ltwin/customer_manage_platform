import { read, type Asset } from '../creative-canvas/editor/api.ts'
import { uploadFile, type MediaCapabilities } from '../creative-canvas/editor/media.ts'
import type { Reference } from '../shootdemo/data.ts'

/** Import images as library assets and return board references (same path as V16 brief). */
export async function uploadReferences(files: File[], progress?: (text: string) => void): Promise<Reference[]> {
  const uploaded: Reference[] = []
  const failures: string[] = []
  if (!files.length) return uploaded
  const cap = await read<MediaCapabilities>('/media-capabilities')
  for (const [i, file] of files.entries()) {
    progress?.(`正在导入 ${i + 1} / ${files.length}`)
    try {
      if (!file.type.startsWith('image/')) throw Error('请选择图片文件')
      const name = file.name.replace(/\.[^.]*$/, '').slice(0, 60) || '构图参考'
      const r = await uploadFile(file, { kind: 'asset', asset: { title: name } }, cap, () => {})
      const published =
        r.publication?.kind === 'asset'
          ? await read<Asset>('/assets/' + encodeURIComponent(r.publication.id))
          : null
      const source = r.content_revision_id ?? published?.content_revision_id
      if (!source) throw Error('没有可用的图片版本')
      uploaded.push({ id: crypto.randomUUID(), label: '其他', note: '', source })
    } catch (e) {
      failures.push(file.name + ' · ' + (e as Error).message)
    }
  }
  if (failures.length) throw Object.assign(new Error(failures.join('；')), { uploaded })
  return uploaded
}
