// Actual scene, camera and WebGPU offscreen path. No inference or fixtures from an account.
import { temporary, studioFloor } from '../src/shootphoto/grounds.ts'
import { cameraDefaults } from '../src/creative-scene/state/cameraDefaults.ts'
import { matte } from '../src/shootphoto/lightingTest.ts'
export function bench(engine) {
  const original = temporary().scene
  const object = (kind, position) => {
    const { primitive: _primitive, ...o } = studioFloor()
    return { ...o, kind, transform: { ...o.transform, position } }
  }
  const cam = {
    ...object('camera', [0, 0, 4]),
    camera: {
      ...cameraDefaults,
      exposure_mode: 'photo',
      iso: 100,
      f_stop: 4,
      shutter_s: 1 / 160,
      aspect: '1:1',
      focal_mm: 35,
    },
  }
  const wall = {
    ...object('primitive', [0, -4, -0.02]),
    primitive: { builtin: 'box@1', params: { width: 8, height: 8, depth: 0.04 } },
    material_slots: { main: matte('#777777', 1) },
  }
  const lamp = {
    ...object('light', [0, 0, 2]),
    light: { type: 'point', intensity: 12000, color: '#ffffff', decay: 2, distance: 0, cast_shadow: false },
  }
  function capture(optics = {}, lights = [lamp], ambient = 0, objects = [wall]) {
    return {
      ...original,
      environment: {
        sky: { kind: 'color', color: '#000000' },
        ambient: { color: '#ffffff', intensity: ambient },
        fog: null,
      },
      render: { ...original.render, engine },
      objects: [...objects, ...lights, { ...cam, camera: { ...cam.camera, ...optics } }],
    }
  }
  return { wall, cam, lamp, capture }
}
export async function trialScenes(mode, engine) {
  const { lamp, capture } = bench(engine)
  const old = [{ ...lamp, light: { ...lamp.light, intensity: 6 } }]
  if (mode === 'camera')
    return [
      ['base', capture()],
      ['gain', capture({ iso: 200 })],
      ['time', capture({ shutter_s: 1 / 80 })],
      ['open', capture({ f_stop: Math.sqrt(8) })],
      ['same', capture({ iso: 200, shutter_s: 1 / 160, f_stop: Math.sqrt(32) })],
      ['oldA', capture({ exposure_mode: 'manual' }, old)],
      ['oldB', capture({ exposure_mode: 'manual', iso: 800 }, old)],
      ['again', capture()],
    ]
  if (mode === 'sync') {
    const pulse = {
      ...lamp,
      light: {
        type: 'area',
        fixture: { head: 'flash', modifier: 'reflector' },
        intensity: 32,
        width: 1,
        height: 1,
        shape: 'rectangle',
        color: '#ffffff',
        cast_shadow: false,
      },
    }
    const slow = { shutter_s: 1 / 80 }
    return [
      ['pure', capture({}, [pulse])],
      ['pureSlow', capture(slow, [pulse])],
      ['ambient', capture({}, [], 3)],
      ['ambientSlow', capture(slow, [], 3)],
      ['mixed', capture({}, [pulse], 3)],
      ['mixedSlow', capture(slow, [pulse], 3)],
      ['equivalent', capture({}, [pulse], 6)],
      ['pureAgain', capture({}, [pulse])],
    ]
  }
  if (mode === 'gear') {
    const flash = (head, modifier, flash_thirds = -15, distance = 2, grid) =>
      capture({ f_stop: 5.6 }, [
        {
          ...lamp,
          transform: { ...lamp.transform, position: [0, 0, distance] },
          light: {
            type: 'area',
            fixture: { head, modifier, grid, flash_thirds },
            intensity: 18,
            width: 1,
            height: 1,
            shape: 'rectangle',
            color: '#ffffff',
            cast_shadow: false,
          },
        },
      ])
    return [
      ['tube52', flash('ad200', 'h200')],
      ['ref60', flash('ad200', 'reflector')],
      ['ref72', flash('ad400pro', 'reflector')],
      ['soft', flash('ad400pro', 'octa')],
      ['grid', flash('ad400pro', 'octa', -15, 2, 40)],
      ['deep', flash('ad400pro', 'deep120')],
      ['far', flash('ad200', 'reflector', -15, 4)],
      ['nearQuarter', flash('ad200', 'reflector', -21)],
      ['full', flash('ad400pro', 'reflector', 0)],
      ['low', flash('ad400pro', 'reflector', -24)],
      ['back', flash('ad200', 'reflector')],
    ]
  }
  if (mode === 'hall') return (await import('./shoot37-set.mjs')).onLocation(engine)
  if (['axis', 'shape', 'mix', 'record'].includes(mode))
    return (await import('./shoot37-set.mjs')).lampBench(mode, engine)
  throw Error('未知试验')
}
