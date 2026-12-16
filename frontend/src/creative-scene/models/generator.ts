import type { components } from '../../api/schema'

// A model's generator comes in two forms (data: 模型内容): a code model's,
// with its code and parameters, and an imported GLB's, with neither.

export type CodeGenerator = components['schemas']['CreativeModelCodeGenerator']
export type ModelImport = components['schemas']['CreativeModelImport']
export type ModelMerge = components['schemas']['CreativeModelMerge']

/** Whether g is an imported GLB's: no code, no parameters to change. */
export const isImported = (g: { language: string } | null | undefined): boolean => g?.language === 'imported'

/** Whether g is a scene-merged static GLB's: no code, no parameters to change. */
export const isMerged = (g: { language: string } | null | undefined): boolean => g?.language === 'merged'

/** Whether g is any static model (imported or merged): no code, no parameters. */
export const isStaticModel = (g: { language: string } | null | undefined): boolean => isImported(g) || isMerged(g)

/** g when it is a code model's, else null. */
export function codeGenerator<G extends { language: string }>(g: G | null | undefined): Extract<G, { language: 'three-module' }> | null {
  return g?.language === 'three-module' ? (g as Extract<G, { language: 'three-module' }>) : null
}

/** Where an imported model came from, as the panels show it: the source page only when it is a web address. */
export function importSource(m: ModelImport): { fileName: string; attribution?: string; sourceURL?: string } {
  const url = m.source_url && /^https?:\/\//i.test(m.source_url) ? m.source_url : undefined
  return { fileName: m.file_name, ...(m.attribution ? { attribution: m.attribution } : {}), ...(url ? { sourceURL: url } : {}) }
}
