// Offline regression inputs. Never bundled with the editor or a Skill.
export const slate = () => ({
  environment: {
    sky: { kind: 'procedural', sun_elevation_deg: 35, sun_azimuth_deg: 135, turbidity: 3 },
    ambient: { color: '#ffffff', intensity: 0.4 },
    fog: null,
  },
  render: {
    mode: 'clay',
    exposure_ev: 0,
    engine: 'workbench',
    resolution: '2k',
    transparent_background: false,
    exposure_ev100: 15,
    exposure_mode: 'ambient',
    exposure_compensation: 0,
  },
  objects: [],
  timeline: { fps: 24, markers: [] },
})
export const lens = (mm) => ({ mm, aspect: '3:2', at: [0, 1, 4], to: [0, 1, 0] })
export const scoutLayout = () => ({
  place: 'hall',
  layout_only: true,
  cast: [],
  shots: [{ name: '勘察走廊', actors: [], camera: lens(28) }],
})
export const actors = () => [
  {
    id: 'a',
    at: [-0.38, 0, 0],
    pose_id: 'pose_cosplay_protect@1',
    joints: { chest: { yaw: 7 }, leftUpperArm: { abduct: 13 } },
    gaze: [1, 1.6, 3],
    grip: { hand: 'right' },
  },
  {
    id: 'b',
    at: [0.62, 0, -0.8],
    pose_id: 'pose_cosplay_guard@1',
    joints: { spine: { pitch: 9 } },
    gaze: [-1, 1.3, 1],
  },
]
export const fixture = () => ({
  place: 'hall',
  limits: { lights: 1, retreat_m: 5, props: 'available' },
  cast: [
    { id: 'a', name: '测试甲', model: 'female', prop: { kind: '直剑', hand: 'right', size: 1.14 } },
    { id: 'b', name: '测试乙', model: 'female' },
  ],
  shots: [
    { name: '甲', intent: '挡住', adaptation: '左臂伸出', camera: lens(36), actors: actors() },
    {
      name: '乙',
      intent: '回身',
      adaptation: '双人换位，武器换手',
      camera: lens(42),
      actors: [
        { ...actors()[1], at: [-0.8, 0, 0] },
        { ...actors()[0], at: [0.5, 0, 0], grip: { hand: 'left' }, mirror: true },
      ],
    },
    {
      name: '丙',
      intent: '退场',
      adaptation: '收拢左臂',
      camera: lens(50),
      actors: [
        {
          ...actors()[0],
          joints: { chest: { yaw: -12 } },
          layers: [{ parts: ['head'], pose_id: 'pose_cosplay_guard@1' }],
        },
      ],
    },
  ],
})
export const trial = (name, power) => ({
  name,
  light: {
    sky: power > 20 ? '#efeee8' : '#182533',
    ambient: power / 90,
    ev: power > 20 ? 0 : -0.5,
    lamps: [
      {
        name: '测试主光',
        at: [-1, 2, 1],
        to: [0.1, 1.5, 0],
        width: 0.6,
        height: 0.6,
        power,
        tint: '#ffeadd',
      },
    ],
  },
})
