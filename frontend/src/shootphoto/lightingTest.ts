// Built-in mannequin, single frontal wall and one real scene light. The same
// shot is used for the contact sheets and for the editable V36 example.
import { builtinPose } from '../creative-scene/pose/builtin.ts'
import { readBuiltin } from '../shootpose/builtin.ts'
import { tryPose, whole, blankTake } from '../shootpose/frame.ts'
import { newObjectID } from '../creative-scene/ids.ts'
import { cameraDefaults } from '../creative-scene/state/cameraDefaults.ts'
import type { SceneObject } from '../creative-scene/api.ts'
import { female, loadBody, v, angles } from '../shootpose/body.ts'
import { aimed } from './spatial.ts'
import { studioFloor } from './grounds.ts'
import { kitFor, type Kit } from '../creative-scene/fixtures/catalog.ts'

export const plates: [string, Kit][] = [
  ['bare', kitFor('bare')],
  ['reflector', kitFor('reflector')],
  ['octa', kitFor('octa')],
  ['octa40', { ...kitFor('octa'), grid: 40 }],
  ['dish', kitFor('dish')],
  ['dish25', { ...kitFor('dish'), grid: 25 }],
  ['nova', kitFor('nova_box')],
  ['novaGrid', { ...kitFor('nova_box'), grid: 1 }],
]
export const matte = (color: string, roughness = 0.62, metalness = 0) =>
  ({ preset: 'principled@1', params: { color, roughness, metalness } }) as const
export async function lightingTest() {
  const rig = await loadBody(female)
  const stance = tryPose(rig, blankTake(), readBuiltin(builtinPose('natural_stand@1')!), whole)
  const actor = rig.actor(stance.pose, newObjectID())
  actor.transform.rotation = angles([-12, 0, 0]).toArray()
  actor.material_slots = {
    body: matte('#d9cdc3', 0.46),
    eyes: matte('#363437', 0.16),
    brows: matte('#655955', 0.55),
  }
  const background = studioFloor()
  background.name = '灰色背景'
  background.primitive = { builtin: 'box@1', params: { width: 6, height: 4, depth: 0.04 } }
  background.transform.position = [0, 0, -1.42]
  background.material_slots = { main: matte('#acb0b8', 0.88) }
  const item = (kind: 'camera' | 'light', name: string, position: number[]): SceneObject => ({
    id: newObjectID(),
    kind,
    name,
    parent_id: null,
    visible: true,
    locked: false,
    order: 0,
    transform: { position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
  })
  const camera = aimed(
    {
      ...item('camera', '人像机位', [0, 1.615, 1.07]),
      camera: { ...cameraDefaults, focal_mm: 85, aspect: '4:5' },
    },
    v([0, 1.6, 0]),
  )
  const lamp = aimed(
    {
      ...item('light', '主灯', [-0.99, 2.19, 1.16]),
      light: {
        type: 'area',
        shape: 'rectangle',
        color: '#ffffff',
        intensity: 9,
        width: 1,
        height: 1,
        cast_shadow: true,
        fixture: kitFor('bare'),
      },
    },
    v([0, 1.625, 0.055]),
  )
  const rim = aimed(
    {
      ...item('light', '轮廓光', [0.73, 1.88, -0.64]),
      light: { ...lamp.light!, fixture: kitFor('strip'), intensity: 6 },
    },
    v([0.015, 1.59, 0]),
  )
  return { actor, background, camera, lamp, rim, ev: -0.68 }
}

// Same lens, white balance and output when testing an alternative attachment.
// Each pair changes one variable. The last colour pair swaps the two gels.
export const modifiers: [string, Kit][] = [
  ['clothNone', { ...kitFor('octa'), cloth: 0 }],
  ['clothTwo', { ...kitFor('octa'), cloth: 2 }],
  ['grid50', { ...kitFor('octa'), grid: 50 }],
  ['grid30', { ...kitFor('octa'), grid: 30 }],
  ['rectangular', kitFor('box')],
  ['narrowStrip', kitFor('strip')],
  ['standard', kitFor('reflector')],
  ['snoot', kitFor('snoot')],
]
export const measured: [string, Kit][] = [
  ['bareCOB', kitFor('storm_bare')],
  ['coneCOB', kitFor('storm_reflector')],
  ['wideF4', kitFor('storm_wide')],
  ['spotF4', kitFor('storm_spot')],
  ['barePanel', kitFor('nova_bare')],
  ['diffuser', kitFor('nova_diffuser')],
  ['softOne', { ...kitFor('nova_box'), cloth: 1 }],
  ['softTwo', { ...kitFor('nova_box'), cloth: 2 }],
]
const keyWith = (gel: Kit['gel'] = 'clear'): Kit => ({ ...kitFor('octa'), grid: 40, gel })
const edgeWith = (gel: Kit['gel'] = 'clear'): Kit => ({ ...kitFor('strip'), grid: 40, gel })
export const duet: [string, Kit, Kit][] = [
  ['edgeOpen', keyWith(), kitFor('strip')],
  ['edgeGrid', keyWith(), edgeWith()],
  ['edgeAmber', keyWith(), edgeWith('amber')],
  ['edgeCyan', keyWith(), edgeWith('cyan')],
  ['edgeRed', keyWith(), edgeWith('red')],
  ['edgeBlue', keyWith(), edgeWith('blue')],
  ['coolKey', keyWith('cyan'), edgeWith('amber')],
  ['warmKey', keyWith('amber'), edgeWith('cyan')],
]
