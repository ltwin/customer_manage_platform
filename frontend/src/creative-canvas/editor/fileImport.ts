import {
  classifyFile,
  classifyUpload,
  type UploadKind,
  readableFileName,
  type MediaCapabilities,
  type MediaKind,
} from './media.ts'
import { defaultNodeSize } from './outbox.ts'

// 拖入画布或资产库的一批文件：可导入的按顺序建节点或资产，其余逐项说明原因。
// GLB 模型（VRM 也是 GLB）要先换算（导入模型对话框），只有资产库收：models 为 true 时单列出来。
export type ImportPlan<K extends UploadKind = MediaKind> = {
  accepted: { file: File; kind: K }[]
  rejected: { file: File; message: string }[]
  models: File[]
}

export const isModelFile = (file: File) => /\.(glb|vrm)$/i.test(file.name)

export function importPlan(files: File[], capabilities: MediaCapabilities): ImportPlan
export function importPlan(files: File[], capabilities: MediaCapabilities, options: { models?: boolean }): ImportPlan<UploadKind>
export function importPlan(
  files: File[],
  capabilities: MediaCapabilities,
  { models = false }: { models?: boolean } = {},
): ImportPlan<UploadKind> {
  const plan: ImportPlan<UploadKind> = { accepted: [], rejected: [], models: [] }
  for (const file of files) {
    const classified = models ? classifyUpload(file, capabilities) : classifyFile(file, capabilities)
    if (isModelFile(file)) {
      if (models) plan.models.push(file)
      else plan.rejected.push({ file, message: '模型只能导入到资产库' })
    } else if ('error' in classified)
      plan.rejected.push({ file, message: classified.error })
    else if (plan.accepted.length >= capabilities.batch_limit)
      plan.rejected.push({
        file,
        message: `一次最多导入 ${capabilities.batch_limit} 个文件`,
      })
    else plan.accepted.push({ file, kind: classified.kind })
  }
  return plan
}

// 节点间距 330（默认宽 300 + 30）：第一个以落点为中心，其余向右排开。
export const importSpacing = 330

export function importSlot(
  index: number,
  drop: { x: number; y: number },
  typeKey: string,
): { x: number; y: number } {
  const size = defaultNodeSize(typeKey)
  return {
    x: drop.x + index * importSpacing - size.width / 2,
    y: drop.y - size.height / 2,
  }
}

// 节点标题：去掉扩展名的文件名，最多 200 字。
export function fileTitle(name: string): string {
  const readable = readableFileName(name)
  const title = readable.replace(/\.[^.]+$/, '') || readable
  return [...title].slice(0, 200).join('')
}
