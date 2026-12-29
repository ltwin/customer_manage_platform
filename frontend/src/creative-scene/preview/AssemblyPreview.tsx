import { useEffect, useMemo, useRef, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { AgXToneMapping } from 'three'
import type { components } from '../../api/schema'
import { buildAssemblyGroup, nodesFromAssemblyPayload, type AssemblyLook } from '../assembly/render.ts'
import { ModelCache, type ModelParts, type SceneModel } from '../models/cache.ts'
import { builtinSummaries } from '../models/catalog.ts'
import { modelKey } from '../models/key.ts'
import { RoomLighting, StudioLights, previewBackground } from '../objects/Lighting.tsx'
import { createRenderer } from '../render/gpu.ts'
import { Controls, FrameStep, type Orbit } from './stage.tsx'
import { fov, framing, useSlotImages } from './stageView.ts'

// Lazy-loaded 3D stage for assembly assets. Uses a dedicated mount-scoped
// ModelCache (never the 8-slot LRU PreviewModels) so assemblies referencing
// more than 8 distinct models never evict geometry currently on screen.

type AssemblyPayload = components['schemas']['CreativeAssemblyPayload']
type Materials = components['schemas']['CreativeSceneMaterialSlots']

export default function AssemblyPreview({
  revision,
  assembly,
  assemblyModels,
  title,
  thumbnail,
}: {
  revision: string
  assembly: AssemblyPayload
  assemblyModels: Readonly<Record<string, SceneModel>>
  title: string
  thumbnail: string | null
}) {
  const [look, setLook] = useState<AssemblyLook>('material')
  // Dedicated non-evicting cache tied to this preview instance's lifetime.
  const [cache] = useState(() => new ModelCache())
  useEffect(() => () => cache.clear(), [cache])

  const mergedModels = useMemo<Readonly<Record<string, SceneModel>>>(
    () => ({ ...builtinSummaries, ...assemblyModels }),
    [assemblyModels],
  )

  const modelKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const o of assembly.objects) {
      if (o.kind !== 'model_instance') continue
      const k = modelKey(o.model)
      if (k) keys.add(k)
    }
    return [...keys]
  }, [assembly.objects])

  const [loaded, setLoaded] = useState<{
    revision: string
    parts: Map<string, ModelParts>
  } | null>(null)

  useEffect(() => {
    let live = true
    const parts = new Map<string, ModelParts>()
    Promise.all(
      modelKeys.map(async (key) => {
        const summary = mergedModels[key]
        if (!summary?.usable) return
        try {
          const loadedParts = await cache.load(key, summary.faces)
          if (live) parts.set(key, loadedParts)
        } catch {
          // Leave missing so buildAssemblyGroup renders an amber placeholder box.
        }
      }),
    ).then(() => {
      if (live) setLoaded({ revision, parts })
    })
    return () => {
      live = false
    }
  }, [cache, mergedModels, modelKeys, revision])

  const slotList = useMemo<Materials[]>(
    () =>
      assembly.objects.flatMap((o) =>
        o.material_slots && Object.keys(o.material_slots).length > 0 ? [o.material_slots] : [],
      ),
    [assembly.objects],
  )

  const modelsReady = loaded?.revision === revision
  const imagesIn = useSlotImages(slotList, look === 'material')
  const drawn = modelsReady && imagesIn
  const view = useMemo(() => framing({ bounds: assembly.bounds }), [assembly.bounds])
  const controls = useRef<Orbit>(null)

  const nodes = useMemo(() => nodesFromAssemblyPayload(assembly.objects), [assembly.objects])
  const built = useMemo(() => {
    if (!drawn || !loaded) return null
    return buildAssemblyGroup(nodes, mergedModels, loaded.parts, look)
  }, [drawn, loaded, look, mergedModels, nodes])

  useEffect(() => () => built?.dispose(), [built])

  const unavailableCount = useMemo(() => {
    if (built) return built.unavailableCount
    let count = 0
    for (const o of assembly.objects) {
      if (o.kind !== 'model_instance') continue
      const k = modelKey(o.model)
      const summary = k ? mergedModels[k] : undefined
      if (!k || !summary?.usable) count++
    }
    return count
  }, [assembly.objects, built, mergedModels])

  return (
    <div className="v-model" onDoubleClick={() => controls.current?.reset()}>
      <Canvas
        key={revision}
        frameloop="demand"
        gl={({ canvas }) =>
          createRenderer({ canvas: canvas as HTMLCanvasElement, output: 'direct', role: 'preview' }).then(
            (g) => g.renderer,
          )
        }
        dpr={[1, 2]}
        camera={{ fov, position: view.position, near: view.near, far: view.far }}
        onCreated={({ gl }) => {
          gl.toneMapping = AgXToneMapping
        }}
        aria-label={`「${title}」的 3D 组合预览`}
      >
        {look === 'clay' ? (
          <>
            <color attach="background" args={[previewBackground]} />
            <StudioLights up={[0, 1, 0]} />
          </>
        ) : (
          <RoomLighting />
        )}
        {built && <primitive object={built.group} />}
        <Controls controls={controls} target={view.target} />
        <FrameStep opening={view.turn} />
      </Canvas>
      {!drawn && thumbnail && <img className="v-model-still" src={thumbnail} alt={title} />}
      <div className="v-model-looks" role="group" aria-label="显示方式">
        <button type="button" aria-pressed={look === 'clay'} onClick={() => setLook('clay')}>
          白模
        </button>
        <button type="button" aria-pressed={look === 'material'} onClick={() => setLook('material')}>
          材质
        </button>
      </div>
      {unavailableCount > 0 ? (
        <p className="v-model-note" role="status">
          部分内部模型不可用，已用占位框显示
        </p>
      ) : (
        look === 'material' && <p className="v-model-note">放进场景后可拆开编辑各部件和材质</p>
      )}
    </div>
  )
}
