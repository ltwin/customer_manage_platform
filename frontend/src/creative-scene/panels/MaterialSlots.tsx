import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { MathUtils } from 'three'
import { useStore } from 'zustand'
import type { components } from '../../api/schema'
import type { ObjectUpdate, SceneObject } from '../api.ts'
import { builtinMaterial } from '../../creative-canvas/assets/builtin.ts'
import type { ParamSpec } from '../builtins/catalog.ts'
import { AccordionSection } from '../components/AccordionSection.tsx'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { builtinSource, materialCatalog, materialEntry, principledID } from '../materials/catalog.ts'
import { imageStatus, textureSources, type TextureKey } from '../materials/images.ts'
import { assignmentOf, readClipboard, setSlot, shownSlot, slotsOf, toPrincipled, writeClipboard, type MaterialSlot } from '../materials/slotEdits.ts'
import { modelCache, stillMeshes, type MeshConstants, type SceneModel } from '../models/cache.ts'
import { summaryOf } from '../models/catalog.ts'
import { modelKey } from '../models/key.ts'
import { applyBuiltinFaces } from '../models/faces.ts'
import { primitiveGeometry } from '../builtins/geometry.ts'
import type { DisplayMode } from '../state/sceneStore.ts'
import { ParamField } from './Properties.tsx'
import { MaterialPicker } from './LibraryPicker.tsx'
import { TextureFields } from './TextureFields.tsx'

type SceneImage = components['schemas']['CreativeSceneImage']

const sourceLabel = { assigned: '', hint: '按提示', model: '模型自带', default: '默认', unknown: '未知材质' } as const
const originLabel = '沿用原槽位'

export type PrincipledParamGroup = {
  readonly id: string
  readonly title: string
  readonly defaultOpen: boolean
  readonly keys: readonly string[]
}

export const PRINCIPLED_PARAM_GROUPS: readonly PrincipledParamGroup[] = [
  { id: 'base', title: '基础表面', defaultOpen: true, keys: ['color', 'metalness', 'roughness', 'ior', 'opacity'] },
  { id: 'specular', title: '高光 Specular', defaultOpen: false, keys: ['specular_intensity', 'specular_color'] },
  { id: 'transmission', title: '透射 Transmission', defaultOpen: false, keys: ['transmission', 'thickness'] },
  { id: 'clearcoat', title: '涂层 Clearcoat', defaultOpen: false, keys: ['clearcoat', 'clearcoat_roughness'] },
  { id: 'sheen', title: '光泽 Sheen（布料）', defaultOpen: false, keys: ['sheen', 'sheen_roughness', 'sheen_color'] },
  { id: 'emission', title: '自发光 Emission', defaultOpen: false, keys: ['emissive', 'emissive_intensity'] },
  { id: 'anisotropy', title: '各向异性与薄膜', defaultOpen: false, keys: ['anisotropy', 'anisotropy_rotation', 'iridescence', 'iridescence_thickness', 'vertex_color'] },
]

const groupedParamKeys = new Set(PRINCIPLED_PARAM_GROUPS.flatMap((group) => group.keys))

export function isMaterialParamModified(spec: ParamSpec, value: unknown): boolean {
  if (spec.type === 'number') return typeof value === 'number' && Math.abs(value - Number(spec.default)) > 1e-6
  if (spec.type === 'color') return typeof value === 'string' && value.toLowerCase() !== String(spec.default).toLowerCase()
  return value !== spec.default
}

/** What face edit adds to the section (design「面编辑与指定」); absent outside it. */
export type FaceSlots = {
  /** Triangles selected now. */
  selected: number
  /** Slots 「+」 made, not saved until faces are assigned to them. */
  added: readonly string[]
  assign(slot: string): void
  confirmation?: { slot: string; card: ReactNode }
  select(slot: string): void
  deselect(slot: string): void
  add(): void
  addDisabled: boolean
  addReason?: string
}

/** Material assets on the slots (C5c1 design「材质资产的存入与使用」). */
export type SlotLibrary = {
  /** The material asset being dragged from the asset panel: the slot it is let go on takes a copy. */
  dragging: { title: string; slot: MaterialSlot } | null
  /** 存为材质资产; absent where the page cannot write the library. */
  save?: {
    /** Why it cannot run on this slot now, or null. */
    blocked(slot: string): string | null
    run(slot: string): void
  }
}

/** anisotropy_rotation is stored in radians and shown in degrees, like a spot light's angle. */
const inDegrees = (k: string) => k === 'anisotropy_rotation'
const degreeSpec = (spec: ParamSpec): ParamSpec => ({ ...spec, min: -180, max: 180, step: 1, unit: '°', default: 0 })

/**
 * The material section (design「属性栏与复制材质」): each slot of the active
 * object with where its material comes from, the material, and its fields.
 * With several objects selected, an edit goes to every one with a slot of
 * the same name.
 */
export function MaterialSlots({ object, model, objects, selected, models, images, canvasID, readOnly, display, storage, onUpdates, faces, library }: {
  object: SceneObject
  model: SceneModel | undefined
  objects: readonly SceneObject[]
  selected: readonly string[]
  models: Readonly<Record<string, SceneModel>>
  /** The scene's images as its last read described them: one not usable is flagged on its slot. */
  images: Readonly<Record<string, SceneImage>> | undefined
  /** The canvas the scene sits on: its images are offered for textures. */
  canvasID: string | undefined
  readOnly: boolean
  display: DisplayMode
  storage: Storage | undefined
  onUpdates: (updates: ObjectUpdate[], label: string, merge?: string) => void
  faces?: FaceSlots
  library?: SlotLibrary
}) {
  const slots = slotsOf(object, model)
  const builtinKey = object.kind === 'primitive' ? JSON.stringify([object.primitive?.builtin, object.primitive?.params, object.primitive?.faces]) : ''
  const revision = modelKey(object.model)
  // A model whose parts come in after the panel: stale is read again then.
  const [partsIn, setPartsIn] = useState<string | null>(null)
  useEffect(() => {
    if (!revision || model?.usable === false || modelCache.peek(revision) !== undefined) return
    let live = true
    modelCache.load(revision, model?.faces).then(
      () => live && setPartsIn(revision),
      () => undefined,
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a revision's faces never change
  }, [revision, model?.usable])
  const stale = useMemo(() => {
    if (object.kind === 'primitive') {
      const geometry = object.primitive?.faces ? primitiveGeometry(object.primitive.builtin, object.primitive.params) : null
      const out = geometry ? applyBuiltinFaces(geometry, object.primitive?.faces).stale : false
      geometry?.dispose()
      return out
    }
    return !!(revision && (modelCache.peek(revision)?.stale ?? 0) > 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- builtinKey stands for the builtin's geometry and faces, partsIn for the model's parts
  }, [builtinKey, revision, partsIn])
  const loading = useStore(imageStatus)
  const [open, setOpen] = useState<string | null>(slots.length === 1 ? slots[0].slot : null)
  const [notice, setNotice] = useState('')
  /** A shared model's slot waiting for 「只改这个 / 所有实例」. */
  /** The slot 「材质资产…」 is choosing for. */
  const [choosing, setChoosing] = useState<string | null>(null)
  /** The slot a dragged material is over. */
  const [dropOn, setDropOn] = useState<string | null>(null)
  // In face edit a model without slots still needs 「+ 新槽位」 for its first.
  if (!slots.length && !faces) return null
  const name = object.name || '物件'
  const slotNames = (o: SceneObject) => slotsOf(o, summaryOf(models, o.model)).map((s) => s.slot)
  const constantsOf = (o: SceneObject, slot: string): MeshConstants | null => {
    const rev = modelKey(o.model)
    const parts = rev ? modelCache.peek(rev) : null
    return (parts && stillMeshes(parts).find((m) => m.slot === slot)?.constants) || null
  }
  // A slot a face assignment brought draws as the slot its faces came from
  // until it has a material of its own (materials/resolve.ts resolvePart).
  const originOf = (o: SceneObject, slot: string): { slot: string | null; hint: string | null } | null => {
    if (o.kind === 'primitive') return { slot: 'main', hint: null }
    const rev = modelKey(o.model)
    return (rev && modelCache.peek(rev)?.meshes.find((m) => m.slot === slot && m.origin)?.origin) || null
  }
  /** A slot of o as it draws, shown and edited alike (slotEdits.ts shownSlot). */
  const drawn = (o: SceneObject, slot: string) => {
    const s = slotsOf(o, summaryOf(models, o.model)).find((x) => x.slot === slot) ?? { slot, hint: null, faces: false }
    return shownSlot(o, s, s.faces ? originOf(o, slot) : null, constantsOf(o, slot))
  }
  const edit = (slot: string, label: string, next: (o: SceneObject, current: MaterialSlot | null) => MaterialSlot | null, merge?: string) => {
    if (readOnly) return
    const updates = setSlot(objects, selected, object.id, slot, slotNames, next)
    if (updates.length) onUpdates(updates, label, merge)
  }
  /** Why an image cannot be drawn: the server says it is gone, or this page could not load it or had no room for it (images.ts). */
  const unusable = (revision: string): string | null => {
    if (images?.[revision]?.usable === false) return '图片不可用：已被删除或无权读取'
    // By the textures' own revisions. Their messages name revisions for an export's failure (host/render.ts), not for the panel.
    const uses = (key: TextureKey) => textureSources(key).includes(revision)
    if (Object.keys(loading.failed).some(uses)) return '图片加载失败，暂按材质参数显示'
    if (loading.over.some(uses)) return '贴图超出显存预算，暂按材质参数显示'
    return null
  }
  /** Why a built-in material's textures (C5c2) do not draw: one did not load (say the library is not imported), or there was no room. */
  const builtinUnusable = (id: string): string | null => {
    const sources = Object.values(materialEntry(id)?.maps ?? {}).map((t) => builtinSource(t.file))
    const uses = (key: TextureKey) => textureSources(key).some((s) => sources.includes(s))
    if (Object.keys(loading.failed).some(uses)) return '内置贴图加载失败，暂按材质参数显示'
    if (loading.over.some(uses)) return '贴图超出显存预算，暂按材质参数显示'
    return null
  }
  /** Whether a slot's geometry has UVs: a primitive's always; a model's once its parts are in. */
  const hasUV = (slot: string): boolean | null => {
    if (object.kind === 'primitive') return true
    const loaded = revision ? modelCache.peek(revision) : null
    // A skinned model's skin too (models/cache.ts stillMeshes).
    const parts = loaded ? stillMeshes(loaded).filter((p) => p.slot === slot) : undefined
    return parts?.length ? parts.every((p) => 'uv' in p.geometry.attributes) : null
  }
  /** A material asset's slot, copied onto this slot (and the selection's slots of the same name). */
  const applyMaterial = (slot: string, title: string, m: MaterialSlot) => edit(slot, `用材质「${title}」（「${name}」${slot}）`, () => structuredClone(m))
  const dropping = !readOnly && !!library?.dragging
  /** 指定 / 选择 / 取消选择 on a slot, and the shared model's question. */
  const faceTools = (slot: string, saved: boolean) =>
    faces && (
      <>
        <div className="cc-scene-slot-tools" aria-label={`${slot} 的面`}>
          <button type="button" className="btn" disabled={readOnly || !faces.selected} title="把选中的面指定到这个槽位" onClick={() => faces.assign(slot)}>
            指定
          </button>
          {saved && (
            <>
              <button type="button" className="btn" disabled={readOnly} title="选中这个槽位的面" onClick={() => faces.select(slot)}>
                选择
              </button>
              <button type="button" className="btn" disabled={readOnly} title="从选区里去掉这个槽位的面" onClick={() => faces.deselect(slot)}>
                取消选择
              </button>
            </>
          )}
        </div>
        {faces.confirmation?.slot === slot && faces.confirmation.card}
      </>
    )
  return (
    <fieldset className="cc-scene-materials" aria-label="材质">
      <legend className="cc-scene-sr-only">材质</legend>
      {display !== 'preview' && display !== 'rendered' && <small className="cc-scene-note">材质在「材质预览」和「最终渲染」里显示</small>}
      {notice && <small className="cc-scene-note" role="status">{notice}</small>}
      {stale && <small className="cc-scene-note" role="status">部分面分配已失效：网格结构变了，这些面按模型原来的槽位显示</small>}
      {slots.map(({ slot, hint, faces }) => {
        const assigned = object.material_slots?.[slot]
        const origin = faces && !assigned ? originOf(object, slot) : null
        const resolved = drawn(object, slot)
        const current =
          resolved.material.kind === 'pattern' ? resolved.material.id : resolved.material.kind === 'principled' ? (resolved.material.preset ?? principledID) : (assigned?.preset ?? '')
        const entry = materialEntry(current)
        // A built-in textured material (C5c2): its name and ball over the list, its mapping and alpha below, no texture inputs.
        const builtin = entry?.kind === 'textured' ? builtinMaterial(current) : undefined
        const params = resolved.material.kind === 'unknown' ? {} : resolved.material.params
        const swatchColor = typeof params.color === 'string' && params.color ? params.color : '#a8a8b0'
        const roughness = typeof params.roughness === 'number' ? params.roughness : 0.5
        const metalness = typeof params.metalness === 'number' ? params.metalness : 0
        const specularAlpha = Math.max(0.18, Math.min(0.85, (1 - roughness) * 0.65 + metalness * 0.3))
        const swatchStyle: CSSProperties = {
          background: `radial-gradient(circle at 32% 28%, rgba(255,255,255,${specularAlpha.toFixed(2)}) 0%, ${swatchColor} 48%, color-mix(in srgb, ${swatchColor} 58%, #000) 100%)`,
        }
        const expanded = open === slot
        const textureSlot = expanded && (entry?.kind === 'principled' || builtin)
          ? (assignmentOf(resolved) ?? { preset: principledID, params: {} })
          : null
        const mapping = textureSlot?.mapping
        const hasCustomMapping = !!mapping && (
          mapping.kind === 'uv' ||
          (mapping.size_m ?? 1) !== (entry?.size_m ?? 1) ||
          (mapping.rotation_deg ?? 0) !== 0 ||
          (mapping.normal_strength ?? 1) !== 1
        )
        const hasCustomTexturesOrAlpha = !!textureSlot && (
          Object.keys(textureSlot.maps ?? {}).length > 0 ||
          (textureSlot.alpha_mode ?? 'opaque') !== 'opaque' ||
          hasCustomMapping
        )
        const paramEntries = expanded && entry ? Object.entries(entry.params) : []
        const otherParams = paramEntries.filter(([key]) => !groupedParamKeys.has(key))
        const renderParam = (key: string, spec: ParamSpec) => (
          <ParamField
            key={key}
            name={key}
            spec={inDegrees(key) ? degreeSpec(spec) : spec}
            value={inDegrees(key) ? MathUtils.radToDeg(params[key] as number) : params[key]}
            disabled={readOnly}
            onCommit={(raw) => {
              const v = inDegrees(key) ? MathUtils.degToRad(raw as number) : raw
              edit(
                slot,
                `调整「${name}」材质`,
                (o, cur) => {
                  const base = cur ?? assignmentOf(drawn(o, slot))
                  // Each object keeps its own material; one without this parameter stays as it is.
                  if (!base || !materialEntry(base.preset)?.params[key]) return cur
                  return { ...base, params: { ...(base.params ?? {}), [key]: v } }
                },
                `${object.id}:slot.${slot}.${key}`,
              )
            }}
          />
        )
        return (
          <div
            key={slot}
            className={`cc-scene-slot cc-scene-slot-card${dropping && dropOn === slot ? ' is-drop' : ''}`}
            data-open={expanded || undefined}
            aria-label={`槽位 ${slot}`}
            onDragOver={(e) => {
              if (!dropping || !e.dataTransfer.types.includes('application/creative-asset+json')) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              setDropOn(slot)
            }}
            onDragLeave={(e) => {
              if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDropOn(null)
            }}
            onDrop={(e) => {
              setDropOn(null)
              const dragged = library?.dragging
              if (!dropping || !dragged) return
              e.preventDefault()
              applyMaterial(slot, dragged.title, dragged.slot)
            }}
          >
            <div className="cc-scene-slot-head">
              <button type="button" className="cc-scene-slot-name" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : slot)}>
                <ChevronRight size={13} className="cc-scene-slot-chev" aria-hidden="true" />
                <span
                  className={`cc-scene-slot-swatch${builtin ? ' is-thumb' : ''}`}
                  aria-hidden="true"
                  style={builtin ? undefined : swatchStyle}
                >
                  {builtin && <img src={builtin.thumbnail} alt="" />}
                </span>
                <span className="cc-scene-slot-label">
                  {slot}
                  {hint ? `（${hint}）` : ''}
                </span>
              </button>
              {origin ? <span className="cc-scene-slot-source is-origin">{originLabel}</span> : sourceLabel[resolved.source] && <span className={`cc-scene-slot-source is-${resolved.source}`}>{sourceLabel[resolved.source]}</span>}
            </div>
            {faceTools(slot, true)}
            {builtin && (
              <div className="cc-scene-builtin" aria-label={`${slot} 的内置材质`}>
                <img src={builtin.thumbnail} alt="" />
                <span>
                  <strong>{builtin.label}</strong>
                  <small>
                    内置材质 · {builtin.categoryLabel} · {builtin.sizeM} 米一块
                  </small>
                </span>
              </div>
            )}
            {builtin && builtinUnusable(current) && <small role="status">{builtinUnusable(current)}</small>}
            <div className="cc-scene-field">
              <span>材质</span>
              <DarkroomSelect
                ariaLabel={`${slot} 的材质`}
                value={entry ? current : ''}
                disabled={readOnly}
                options={[
                  ...(!entry ? [{ value: '', label: `未知材质（${assigned?.preset}）`, disabled: true }] : []),
                  ...(builtin ? [{ value: current, label: '内置材质' }] : []),
                  ...materialCatalog.materials.filter((m) => m.kind !== 'textured').map((m) => ({ value: m.id, label: m.label })),
                ]}
                onChange={(preset) => {
                  if (preset !== current) edit(slot, `设置「${name}」材质`, () => ({ preset, params: {} }))
                }}
              />
            </div>
            <div className="cc-scene-slot-tools">
              <button type="button" className="btn" disabled={readOnly} title="复制这个槽位的材质" onClick={() => {
                // What is assigned goes as stored; a hinted or model material as it resolves.
                const a = assigned ?? assignmentOf(resolved)
                if (a) writeClipboard(storage, a)
                setNotice(a ? '已复制材质' : '未知材质不能复制')
              }}>
                复制材质
              </button>
              <button type="button" className="btn" disabled={readOnly} title="把复制的材质粘贴到这个槽位" onClick={() => {
                const m = readClipboard(storage)
                if (!m) return setNotice('还没有复制材质')
                edit(slot, `粘贴材质到「${name}」`, () => structuredClone(m))
                setNotice('')
              }}>
                粘贴材质
              </button>
              {library && (
                <>
                  <button type="button" className="btn" title="从资产库选一个材质用到这个槽位" disabled={readOnly} onClick={() => setChoosing(slot)}>
                    材质资产…
                  </button>
                  {library.save && (
                    <button type="button" className="btn" title={library.save.blocked(slot) ?? '把这个槽位的材质存进资产库，可以用到别的场景'} disabled={readOnly || !!library.save.blocked(slot)} onClick={() => library.save?.run(slot)}>
                      存为材质资产…
                    </button>
                  )}
                </>
              )}
              {entry && entry.kind === 'pattern' && (
                <button type="button" className="btn" disabled={readOnly} onClick={() => {
                  const a = assignmentOf(resolved)
                  if (!a) return
                  const { slot: converted, lost } = toPrincipled(a)
                  edit(slot, `「${name}」材质转为原理化`, () => converted)
                  setNotice(lost ? '已转为原理化 BSDF，图案不保留' : '已转为原理化 BSDF')
                }}>
                  转为原理化
                </button>
              )}
            </div>
            {textureSlot && (
              <AccordionSection title="PBR 贴图与映射" defaultOpen modified={hasCustomTexturesOrAlpha}>
                <TextureFields
                  slot={slot}
                  m={textureSlot}
                  builtin={!!builtin}
                  hasUV={hasUV(slot)}
                  unusable={unusable}
                  canvasID={canvasID}
                  disabled={readOnly}
                  onEdit={(label, change, merge) =>
                    edit(
                      slot,
                      `${label}（「${name}」）`,
                      (o, cur) => {
                        const base = cur ?? assignmentOf(drawn(o, slot))
                        // A selected object with another material in this slot keeps it.
                        return base && base.preset === current ? change(base) : cur
                      },
                      merge && `${object.id}:slot.${merge}`,
                    )
                  }
                />
              </AccordionSection>
            )}
            {expanded && entry && (
              <div className="cc-scene-slot-params">
                {entry.kind === 'pattern' ? paramEntries.map(([key, spec]) => renderParam(key, spec)) : (
                  <>
                    {PRINCIPLED_PARAM_GROUPS.map(({ id, title, defaultOpen, keys }) => {
                      const present = keys.filter((key) => Object.hasOwn(entry.params, key))
                      return (
                        <AccordionSection key={id} title={title} defaultOpen={defaultOpen} modified={present.some((key) => isMaterialParamModified(entry.params[key], params[key]))}>
                          {present.map((key) => renderParam(key, entry.params[key]))}
                        </AccordionSection>
                      )
                    })}
                    {otherParams.length > 0 && (
                      <AccordionSection title="其他参数" modified={otherParams.some(([key, spec]) => isMaterialParamModified(spec, params[key]))}>
                        {otherParams.map(([key, spec]) => renderParam(key, spec))}
                      </AccordionSection>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )
      })}
      {faces?.added.map((slot) => (
        <div key={slot} className="cc-scene-slot cc-scene-slot-card" aria-label={`槽位 ${slot}`}>
          <div className="cc-scene-slot-head">
            <span className="cc-scene-slot-name">{slot}</span>
            <span className="cc-scene-slot-source">新槽位，指定后保存</span>
          </div>
          {faceTools(slot, false)}
        </div>
      ))}
      {faces && (
        <button type="button" className="btn" disabled={readOnly || faces.addDisabled}
          title={faces.addReason ?? '新建一个槽位，再把选中的面指定过去'} onClick={faces.add}>
          + 新槽位
        </button>
      )}
      {choosing && !readOnly && (
        <MaterialPicker
          title={`选择用到 ${choosing} 的材质`}
          onClose={() => setChoosing(null)}
          onPick={(picked) => {
            const slot = choosing
            setChoosing(null)
            applyMaterial(slot, picked.title, picked.slot)
          }}
        />
      )}
    </fieldset>
  )
}


/** The same confirmation is rendered next to the surface that requested the assignment. */
export function FaceAssignmentCard({ slot, shared, onAssign, onCancel }: {
  slot: string; shared: number; onAssign: (all: boolean) => void; onCancel: () => void
}) {
  return (
    <div className="cc-scene-shared cc-scene-face-assignment" role="group" aria-label="共用模型">
      <strong>指定到 {slot}</strong>
      <span>与 {shared} 个实例共用</span>
      <div className="cc-scene-slot-tools">
        <button type="button" className="btn" onClick={() => onAssign(false)}>只改这个</button>
        <button type="button" className="btn" onClick={() => onAssign(true)}>所有实例</button>
        <button type="button" className="btn" autoFocus onClick={onCancel}>取消</button>
      </div>
    </div>
  )
}
