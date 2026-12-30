import { HdriLighting } from './HdriLighting.tsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useThree } from '@react-three/fiber'
import { Color, Scene, Vector3, type Mesh } from 'three'
import { uniform } from 'three/tsl'
import { PMREMGenerator, type RenderTarget, type WebGPURenderer } from 'three/webgpu'
import type { SceneEnvironment } from '../api.ts'
import type { Engine } from '../render/engines.ts'
import { roomLux } from '../world/exposure.ts'
import { ambientFill, sunLight } from '../render/litLook.ts'
import { gpuOf, gpuTestHooks } from '../render/gpu.ts'
import { disposeSky, litSky, physicalSkyMesh, roomEnvironment, setSky, skyEnvironment, sunDirection } from '../render/sky.ts'
import { STUDIO_AMBIENT, STUDIO_BACKGROUND, STUDIO_FILL, STUDIO_KEY_INTENSITY } from '../render/studio.ts'
import { cascadeSunShadow } from '../render/sunShadow.ts'
import { SceneSunLight } from '../render/lightModel/lights.ts'
import { attachSoftShadow } from '../render/lightModel/shadowFilter.ts'
import { positionToView } from '../space.ts'
import { SKY_LAYER } from '../render/sceneRenderer.ts'
import type { DisplayMode } from '../state/sceneStore.ts'
import { wireBackground } from './wireframe.ts'
import { equatorToScene, galacticToScene, physicalSun, sunVector } from '../world/astro.ts'
import type { SceneAerial } from '../world/atmosphere/aerial.ts'
import { sunAbove } from '../world/atmosphere/constants.ts'
import { CpuAtmosphere } from '../world/atmosphere/cpu.ts'
import { atmosphereLuts } from '../world/atmosphere/luts.ts'
import { discSolidAngle } from '../world/atmosphere/sky.ts'
import { environmentScale, type PhysicalExposure } from '../world/exposure.ts'
import { moonNow, nightNeeds, starsNow } from '../world/nightSky/assets.ts'
import { bakeMilkyWay } from '../world/nightSky/milkyWay.ts'
import { lightOf, lowSunStops, nightOf, noonElevation, sceneLight, sunLeads } from '../world/nightSky/night.ts'
import { disposeStars, starField } from '../world/nightSky/stars.ts'
import { isPhysical, type PhysicalSky } from '../world/physicalSky.ts'

// What lights the scene in each shading (design「显示模式」): wireframe has
// only a background; solid is the clay look, a fixed studio light that turns
// with the view (render/studio.ts); material preview is a fixed room the
// scene cannot change; rendered is the lit look the lit export also draws.
// The sun angles are document data (Y up); the lights sit in view space (Z up).

/** Material preview's backdrop; the asset viewer's 3D preview uses it too. */
export const previewBackground = '#5b5d61'

/** engine: the renderer the picture is drawn with (render/engines.ts effectiveEngine); the lit fill follows it. */
export function Lighting({ environment, display, engine = 'workbench', full = false, onError, hdris }: {
  environment: SceneEnvironment
  display: DisplayMode
  engine?: Engine
  full?: boolean
  onError?: (message: string) => void
  hdris?: Readonly<Record<string, { usable: boolean }>>
}) {
  if (display === 'wireframe') return <color attach="background" args={[wireBackground]} />
  if (display === 'preview') return <RoomLighting />
  if (display === 'rendered' && environment.sky.kind === 'hdri') return (
    <PanoramaLighting unavailable={hdris?.[environment.sky.content_revision_id ?? '']?.usable === false} environment={environment} engine={engine} full={full} onError={onError} />
  )
  if (display === 'rendered') return isPhysical(environment.sky) ? <PhysicalLighting sky={environment.sky} fog={environment.fog} /> : <LitLighting environment={environment} engine={engine} />
  return <StudioLighting />
}

/** A sky is drawn in the picture, not in the AO's normals: it has no surface there. */
function drawnAsSky<T extends Mesh>(sky: T): T {
  sky.layers.set(SKY_LAYER)
  return sky
}

/**
 * Clay lighting: the fixed studio light on a neutral background (render/studio.ts);
 * the scene's sky, sun, ambient, fog and lights do not count.
 */
function StudioLighting() {
  return (
    <>
      <color attach="background" args={[STUDIO_BACKGROUND]} />
      <StudioLights up={[0, 0, 1]} />
    </>
  )
}

/**
 * The studio's lights, without the background: a little ambient, a fill
 * from up (the vertical: Z in the viewport, Y in the asset viewer) and the
 * key light, which aimStudio turns with the camera. None casts shadows.
 */
export function StudioLights({ up }: { up: [number, number, number] }) {
  return (
    <>
      <ambientLight intensity={STUDIO_AMBIENT} />
      <hemisphereLight args={[STUDIO_FILL.sky, STUDIO_FILL.ground, STUDIO_FILL.intensity]} position={up} />
      <directionalLight intensity={STUDIO_KEY_INTENSITY} userData={{ studio: true }} />
    </>
  )
}

/** Material preview's neutral room, kept on the device for as long as it lives. */
export function RoomLighting() {
  const { gl } = useThree()
  return <PreviewLighting room={() => gpuOf(gl).cache('room', () => roomEnvironment(gl as unknown as WebGPURenderer))} />
}

/** A neutral room as the only light: materials read the same whatever the scene's lighting. */
function PreviewLighting({ room }: { room: () => ReturnType<typeof roomEnvironment> }) {
  const { scene, invalidate } = useThree()
  useLayoutEffect(() => {
    const texture = room().texture
    scene.environment = texture
    scene.environmentIntensity = 1
    invalidate()
    return () => {
      if (scene.environment === texture) scene.environment = null
    }
  }, [scene, room, invalidate])
  return <color attach="background" args={[previewBackground]} />
}

/** How often a dragged sun may light the scene anew; the background follows at once. */
const environmentEveryMs = 200

/**
 * The lit looks draw volume objects' media (render/volumes/state.ts
 * prepareVolumes reads the mark); clay, wireframe and material preview only
 * their outlines, so no clay export ever has a volume in it.
 */
function useVolumesDrawn() {
  const scene = useThree((s) => s.scene)
  useLayoutEffect(() => {
    // A count, not a flag: the look switching mounts one lit look as the other goes.
    scene.userData.volumes = ((scene.userData.volumes as number | undefined) ?? 0) + 1
    return () => {
      scene.userData.volumes = (scene.userData.volumes as number) - 1
    }
  }, [scene])
}

/**
 * The lit look: the sky as background and as light (without its sun disc,
 * which the sun light counts), the sun, the ambient as a little fill, and fog.
 */
function RoomFill({ environment, engine }: { environment: SceneEnvironment; engine: Engine }) {
  const { intensity, color } = environment.ambient
  const baseIntensity = intensity * ambientFill(engine)
  const scene=useThree(state=>state.scene)
  const backdrop = environment.sky.kind==='color' ? environment.sky.color??'#8a8f98' : undefined
  useLayoutEffect(()=>{
    if(!backdrop)return
    scene.userData.photoRoom = {backdrop:new Color(backdrop),lux:color==='#000000'?0:roomLux(intensity)}
    return ()=>{ delete scene.userData.photoRoom }
  },[scene,backdrop,intensity,color])
  const rgb = new Color(color)
  const y = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b
  const photoLevel = y > 0 ? roomLux(intensity) / y : 0
  return <ambientLight color={color} intensity={baseIntensity} userData={{ baseIntensity, photoLevel }} />
}

function PanoramaLighting({ environment, engine, full, onError, unavailable }: {
  environment: SceneEnvironment
  engine: Engine
  full: boolean
  onError?: (message: string) => void
  unavailable: boolean
}) {
  useVolumesDrawn()
  return <>
    {unavailable ? <color attach="background" args={['#1a1a1a']} /> : <HdriLighting sky={environment.sky} full={full} onError={onError} />}
    {environment.fog && <fog attach="fog" args={[environment.fog.color, environment.fog.near, environment.fog.far]} />}
    <RoomFill environment={environment} engine={engine} />
  </>
}

function LitLighting({ environment, engine }: { environment: SceneEnvironment; engine: Engine }) {
  const { gl, scene, invalidate } = useThree()
  useVolumesDrawn()
  const procedural = environment.sky.kind === 'procedural'
  const sky = useMemo(() => drawnAsSky(litSky()), [])
  useEffect(() => () => disposeSky(sky), [sky])
  useLayoutEffect(() => {
    setSky(sky, environment, true)
    invalidate()
  }, [sky, environment, invalidate])

  // The sky's light: made before the first frame, then at most every 200 ms.
  const latest = useRef(environment)
  latest.current = environment
  const lighting = useRef<{ pmrem: PMREMGenerator; target: RenderTarget | null; at: number; timer: number | null } | null>(null)
  useLayoutEffect(() => {
    const l = { pmrem: new PMREMGenerator(gl as unknown as WebGPURenderer), target: null as RenderTarget | null, at: -Infinity, timer: null as number | null }
    lighting.current = l
    return () => {
      if (l.timer !== null) window.clearTimeout(l.timer)
      if (l.target && scene.environment === l.target.texture) scene.environment = null
      l.target?.dispose()
      l.pmrem.dispose()
      lighting.current = null
    }
  }, [gl, scene])
  const skyKey = JSON.stringify(environment.sky)
  useLayoutEffect(() => {
    const l = lighting.current
    if (!l) return
    const run = () => {
      l.timer = null
      l.at = performance.now()
      const next = skyEnvironment(l.pmrem, latest.current)
      l.target?.dispose()
      l.target = next
      scene.environment = next.texture
      scene.environmentIntensity = 1
      invalidate()
    }
    if (l.timer !== null) window.clearTimeout(l.timer)
    const wait = l.at + environmentEveryMs - performance.now()
    if (wait <= 0) run()
    else l.timer = window.setTimeout(run, wait)
  }, [skyKey, scene, invalidate])

  return (
    <>
      {procedural ? <primitive object={sky} /> : <color attach="background" args={[environment.sky.color ?? '#8a8f98']} />}
      {procedural && <Sun environment={environment} />}
      {environment.fog && <fog attach="fog" args={[environment.fog.color, environment.fog.near, environment.fog.far]} />}
      <RoomFill environment={environment} engine={engine} />
    </>
  )
}

/** The procedural sky's sun as seen from the ground, degrees across: its shadows soften by it (scene-light-radius). */
const PROCEDURAL_SUN_DEG = 0.545
/** The moon's, for a night sky that does not give it. */
const MOON_DEG = 0.52

/** A sky's sun light, sized, its soft shadow put on before the cascades clone its shadow. */
function skySun(sizeDeg: number): SceneSunLight {
  const sun = new SceneSunLight()
  sun.size = gpuTestHooks.skySunDeg ?? sizeDeg
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  attachSoftShadow(sun)
  return sun
}

/** The lit sun: dimming and warming as it sets; shadows in cascades, soft by its size. */
function Sun({ environment }: { environment: SceneEnvironment }) {
  const sun = useMemo(() => skySun(PROCEDURAL_SUN_DEG), [])
  useLayoutEffect(() => cascadeSunShadow(sun), [sun])
  useEffect(() => () => sun.dispose(), [sun])
  const position = sunDirection(environment).multiplyScalar(60)
  const light = sunLight(environment.sky.sun_elevation_deg ?? 35, environment.sky.turbidity ?? 3)
  return (
    <primitive
      object={sun}
      position={positionToView([position.x, position.y, position.z])}
      intensity={light.intensity}
      color={light.color}
      userData={{ sun: true, baseIntensity: light.intensity }}
    />
  )
}

/**
 * The lit look under a physical sky (W2 design「大气 LUT 与重算」「预曝光的落点」):
 * the atmosphere's LUTs and the CPU's tables, remade when its four fields
 * change; the sky view, the sun light and the fog's light when anything of
 * the sky does; the sky light from the sky view without the disc, at most
 * every 200 ms like the other skies'. Everything is stored in physical
 * units or × s_env; the frame's exposure is written over it just before
 * drawing (world/exposure.ts applyExposure, from scene.userData.physical).
 * No ambient: the sky light is the fill. A new renderer (the device lost)
 * draws the LUTs and the sky light anew.
 */
const down = new Vector3(0, -1, 0)
const north = new Vector3(0, 0, 1)

/** A night asset (world/nightSky/assets.ts) once it is here: asked for when first wanted and kept; already here, it is in the first frame (an offscreen picture waits for it before it mounts). */
function useNightAsset<T>(now: (arrived?: () => void) => T | null, wanted: boolean): T | null {
  const [value, setValue] = useState<T | null>(() => (wanted ? now() : null))
  useEffect(() => {
    if (!wanted || value) return
    const here = now(() => setValue(now()))
    if (here) setValue(here)
  }, [now, wanted, value])
  return value
}

function PhysicalLighting({ sky, fog }: { sky: PhysicalSky; fog: SceneEnvironment['fog'] }) {
  const { gl, scene, invalidate } = useThree()
  useVolumesDrawn()
  const latest = useRef(sky)
  latest.current = sky
  const parts = useMemo(() => {
    const luts = atmosphereLuts()
    const lutScale = uniform(1)
    const background = drawnAsSky(physicalSkyMesh(luts, lutScale, 'background'))
    const source = physicalSkyMesh(luts, lutScale, 'source')
    const sun = skySun(latest.current.sun_size_deg)
    sun.userData = { sun: true, baseIntensity: 0 }
    // Two lights day and night (design「投影」): the shadowing one takes the sun or the moon, the other the other, so nightfall
    // compiles nothing. Each takes its body's size, the shadow softening by it; only the shadowing one filters.
    const aside = new SceneSunLight()
    aside.userData = { baseIntensity: 0 }
    const physical: PhysicalExposure = { skyLightScale: 1, fogColor: null, lux: 0, lowSun: 0 }
    const aerial: SceneAerial = { luts, enabled: false, distanceScale: 1, envScale: 1 }
    return {
      luts,
      aerial,
      lutScale,
      background,
      source,
      sourceScene: new Scene().add(source),
      sun,
      aside,
      physical,
      cpu: null as CpuAtmosphere | null,
      lutEnv: 1,
      milkyWay: null as RenderTarget | null,
    }
  }, [])
  useEffect(
    () => () => {
      parts.luts.dispose()
      disposeSky(parts.background)
      disposeSky(parts.source)
      parts.sun.dispose()
      parts.aside.dispose()
      parts.milkyWay?.dispose()
    },
    [parts],
  )
  useLayoutEffect(() => cascadeSunShadow(parts.sun), [parts])
  useLayoutEffect(() => {
    scene.userData.physical = parts.physical
    scene.userData.aerial = parts.aerial
    return () => {
      if (scene.userData.physical === parts.physical) delete scene.userData.physical
      if (scene.userData.aerial === parts.aerial) delete scene.userData.aerial
      scene.environmentIntensity = 1
    }
  }, [scene, parts])

  const renderer = gl as unknown as WebGPURenderer
  const atmosphereKey = [sky.altitude_m, sky.air_density, sky.dust_density, sky.ozone_density].join()
  useLayoutEffect(() => {
    const s = latest.current
    parts.luts.setAtmosphere(s)
    parts.luts.renderAtmosphere(renderer)
    parts.cpu = new CpuAtmosphere(s)
  }, [parts, renderer, atmosphereKey])

  // The night's assets (world/nightSky/assets.ts): asked for when the sky first needs them, drawn once they come.
  const needs = nightNeeds(sky)
  const catalogue = useNightAsset(starsNow, needs.stars)
  const moonMap = useNightAsset(moonNow, needs.moon)
  // The stars' sprites, made once the catalogue is here and kept after, so nightfall compiles nothing new.
  const stars = useMemo(() => catalogue && drawnAsSky(starField(catalogue, parts.luts, parts.background.sky.night)), [catalogue, parts])
  useEffect(() => () => void (stars && disposeStars(stars)), [stars])

  const skyKey = JSON.stringify(sky)
  useLayoutEffect(() => {
    const s = latest.current
    const where = physicalSun(s)
    const toward = sunVector(where.elevationDeg, where.azimuthDeg)
    const top = sunAbove(s.sun_strength, s.sun_temperature_k)
    const night = nightOf(s, toward)
    const light = sceneLight(parts.cpu!, toward, top, night)
    const sEnv = environmentScale(light.horizontal)
    parts.luts.setSun(toward.y, [top[0] * sEnv, top[1] * sEnv, top[2] * sEnv])
    parts.luts.renderSkyView(renderer)
    // The moonlit sky only once the sun is down: by day it is far below the sun's.
    const moon = night.moon
    const moonSky = moon !== null && where.elevationDeg < 0
    if (moonSky) {
      parts.luts.setMoon(moon.direction.y, [moon.top[0] * sEnv, moon.top[1] * sEnv, moon.top[2] * sEnv])
      parts.luts.renderMoonSkyView(renderer)
    } else parts.luts.setMoon(-1, [0, 0, 0])
    // The aerial perspective's froxels are made per picture (world/atmosphere/aerial.ts) from these.
    parts.luts.setDirections(toward, moon?.direction ?? down)
    Object.assign(parts.aerial, { enabled: s.aerial_perspective.enabled, distanceScale: s.aerial_perspective.distance_scale, envScale: sEnv })
    // The Milky Way's map is baked the first time a night draws it.
    if (night.milkyWay[1] > 0 && where.elevationDeg < 0) parts.milkyWay ??= bakeMilkyWay(renderer)
    parts.lutScale.value = sEnv
    parts.lutEnv = sEnv
    const galactic = galacticToScene(s).transpose()
    for (const mesh of [parts.background, parts.source]) {
      const n = mesh.sky.night
      mesh.sky.sun.value.copy(toward)
      n.moon.value.copy(moon?.direction ?? down)
      n.moonNorth.value.copy(moon?.north ?? north)
      n.moonCosRadius.value = Math.cos((((moon?.diameterDeg ?? 0.5) / 2) * Math.PI) / 180)
      n.moonRadiance.value.fromArray(moon ? moon.radiance : [0, 0, 0])
      n.moonSky.value = moonSky ? 1 : 0
      if (moonMap) n.moonMap.value = moonMap
      n.galactic.value.copy(galactic)
      if (parts.milkyWay) n.milkyWayMap.value = parts.milkyWay.texture
      n.milkyWay.value.fromArray(night.milkyWay)
      n.airglow.value.fromArray(night.airglow)
    }
    const omega = discSolidAngle(s.sun_size_deg)
    parts.background.sky.sunRadiance.value.set(top[0] / omega, top[1] / omega, top[2] / omega)
    parts.background.sky.sunCosRadius.value = Math.cos(((s.sun_size_deg / 2) * Math.PI) / 180)
    parts.background.sky.disc.value = s.sun_disc ? 1 : 0
    if (stars) {
      stars.equator.value.copy(equatorToScene(s))
      stars.brightness.value.fromArray(night.stars)
    }
    // Lux on a surface facing each body, its colour what the atmosphere let through; the shadow goes with the one that leads.
    const bodies = [
      { toward, size: s.sun_size_deg, ...lightOf(light.sun) },
      { toward: moon?.direction ?? down, size: moon?.diameterDeg ?? MOON_DEG, ...lightOf(light.moon) },
    ]
    const [lead, other] = sunLeads(where.elevationDeg, moon) ? bodies : [bodies[1], bodies[0]]
    for (const [l, b] of [
      [parts.sun, lead],
      [parts.aside, other],
    ] as const) {
      l.userData.baseIntensity = b.intensity
      l.size = gpuTestHooks.skySunDeg ?? b.size
      if (l.castShadow) attachSoftShadow(l)
      l.color.setRGB(...b.color)
      l.position.fromArray(positionToView([b.toward.x * 60, b.toward.y * 60, b.toward.z * 60]))
    }
    parts.physical.lux = light.horizontal
    parts.physical.lowSun = lowSunStops(parts.cpu!, where.elevationDeg, noonElevation(s))
    invalidate()
  }, [parts, renderer, skyKey, stars, moonMap, invalidate])

  const fogKey = fog ? fog.color : ''
  useLayoutEffect(() => {
    parts.physical.fogColor = fogKey ? new Color(fogKey) : null
    invalidate()
  }, [parts, fogKey, invalidate])

  // The sky light, from the sky view as it is now and at its s_env: made before the first frame, then at most every 200 ms.
  const lighting = useRef<{ pmrem: PMREMGenerator; target: RenderTarget | null; at: number; timer: number | null } | null>(null)
  useLayoutEffect(() => {
    const l = { pmrem: new PMREMGenerator(renderer), target: null as RenderTarget | null, at: -Infinity, timer: null as number | null }
    lighting.current = l
    return () => {
      if (l.timer !== null) window.clearTimeout(l.timer)
      if (l.target && scene.environment === l.target.texture) scene.environment = null
      l.target?.dispose()
      l.pmrem.dispose()
      lighting.current = null
    }
  }, [renderer, scene])
  useLayoutEffect(() => {
    const l = lighting.current
    if (!l) return
    const run = () => {
      l.timer = null
      l.at = performance.now()
      // Into the same target each time: a new environment texture would have three rebuild every material's nodes
      // (about 150 ms a commit for AC-9's scene while the time of day is dragged).
      l.target = l.pmrem.fromScene(parts.sourceScene, 0, 0.1, 100, l.target ? { renderTarget: l.target } : {})
      scene.environment = l.target.texture
      parts.physical.skyLightScale = parts.lutEnv
      gpuTestHooks.skyLightAt = performance.now()
      invalidate()
    }
    if (l.timer !== null) window.clearTimeout(l.timer)
    const wait = l.at + environmentEveryMs - performance.now()
    if (wait <= 0) run()
    else l.timer = window.setTimeout(run, wait)
  }, [parts, skyKey, scene, invalidate])

  return (
    <>
      <primitive object={parts.background} />
      {stars && <primitive object={stars} />}
      <primitive object={parts.sun} />
      <primitive object={parts.aside} />
      {fog && <fog attach="fog" args={[fog.color, fog.near, fog.far]} />}
    </>
  )
}
