// Display is a property of a view. Never change object.visible: that would
// switch the emitter off, hide its children and create a document edit.
export type EquipmentView = 'hidden' | 'wire' | 'physical'

export function equipmentView(helpers: boolean, through: string | null, studio: boolean): EquipmentView {
  if (!helpers || through) return 'hidden'
  return studio ? 'physical' : 'wire'
}
