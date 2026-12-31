import type { Upload } from '../../creative-canvas/editor/media.ts'
import {
  renderShots,
  uploadShots,
  shotsOf,
  submitExport,
  type ExportPass,
  type ManualExportDeps,
  type ExportShots,
} from '../host/exportShots.ts'
import { refOf, type Shot } from './address.ts'
import { shotVersion } from './api.ts'
import { prepareAttached } from '../rig/attachmentRuntime.ts'

type Group = {
  documentID: string
  canvasID: string
  nodeID: string
  shots: readonly Shot[]
  pass: ExportPass
}

// Snapshot the whole list before creating any render targets. Each render
// closes before the next is opened. No canvas writes until all rows are ready.
export async function exportAlbum(
  group: Group,
  deps: Omit<ManualExportDeps, 'read'> & { snapshot?: typeof shotVersion },
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const { documentID, canvasID, nodeID, pass } = group
  const batch = group.shots.map((s) => ({ ...s }))
  if (!batch.length || batch.length > 32) throw Error('每次请选择 1 至 32 镜导出')
  if (batch.some((s) => s.missing || s.archived)) throw Error('请先指定缺失的取景相机')
  const staged: Upload[] = []
  const shots: ExportShots = []
  let release = true
  try {
    for (const [index, item] of batch.entries()) {
      signal.throwIfAborted()
      const mark = '导出 ' + (index + 1) + ' / ' + batch.length + ' · ' + item.title
      progress(mark)
      const doc = await prepareAttached(
        await (deps.snapshot ?? shotVersion)(documentID, item, item.revision, signal),
      )
      if (
        doc.shot_id !== item.id ||
        doc.revision !== item.revision ||
        doc.generation !== item.generation ||
        doc.shot_frame?.camera_object_id !== item.camera_object_id ||
        doc.shot_frame.frame !== item.frame
      )
        throw Error(item.title + ' 的来源已变化，请重新核对')
      const rendered = await renderShots(
        { ...deps, read: async () => doc },
        documentID,
        {
          cameraObjectIDs: [item.camera_object_id],
          frame: item.frame,
          passes: [pass],
        },
        undefined,
        signal,
      )
      if (!rendered.ok) throw Error(rendered.message)
      signal.throwIfAborted()
      const sent = await uploadShots(deps.upload, rendered.images, signal)
      staged.push(...sent.uploads)
      if (!sent.ok) throw sent.cause
      const [row] = shotsOf(rendered.images, sent.uploads)
      shots.push({
        ...row,
        shot: refOf(item),
        shot_transparent_background: rendered.effectiveTransparentBackground,
      })
    }
    signal.throwIfAborted()
    progress('正在放入画布')
    const reply = await submitExport(deps, {
      canvas_id: canvasID,
      scene_node_id: nodeID,
      scene_revision: batch[0].revision,
      shots,
    })
    if (!reply.ok) {
      release = reply.refused
      throw Error(reply.message)
    }
    release = false
    return reply.result
  } finally {
    if (release) for (const upload of staged) await deps.discard(upload).catch(() => {})
  }
}
