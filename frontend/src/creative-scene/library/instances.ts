import type { SceneObject } from '../api.ts'
import type { LibraryAsset } from '../saveModel.ts'
import type { DragModel } from '../Viewport.tsx'

/** What the viewport needs of an asset to drag and place it; null when it is no usable model. */
export function dragModel(asset: LibraryAsset): DragModel | null {
  const payload = asset.content?.payload
  const model = payload && 'model' in payload ? payload.model : null
  if (asset.kind !== 'model' || asset.unavailable || !model?.generator) return null
  return {
    assetID: asset.id,
    revision: asset.content_revision_id,
    summary: {
      content_id: asset.content_id,
      usable: true,
      manifest: model.manifest,
      generator: model.generator,
      name_hint: model.name_hint ?? null,
      faces: model.faces ?? null,
      ...(model.import ? { import: model.import } : {}),
      ...(model.merge ? { merge: model.merge } : {}),
      ...(model.rig ? { rig: model.rig } : {}),
    },
    mount: model.generator.mount,
    bounds: model.manifest.bounds,
  }
}

/** The materials an asset was saved with; one saved before they were kept has none. */
export function assetMaterials(asset: LibraryAsset): NonNullable<SceneObject['material_slots']> {
  const payload = asset.content?.payload
  return (payload && 'model' in payload ? payload.model.materials : undefined) ?? {}
}
