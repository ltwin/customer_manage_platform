import { photoMode } from '../fixtures/flash.ts'
import { meterStudio } from '../../shootbinding/version.ts'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Euler, MathUtils, Quaternion } from 'three'
import type { ObjectUpdate, SceneObject } from '../api.ts'
import { builtinSpec, type ParamSpec } from '../builtins/catalog.ts'
import { aspectOf, equivalentFocal, fStopShortcuts, fStopThirds, presetOf, sensorPresets, sharpRange } from '../cameraOptics.ts'
import { cameraDefaults } from '../state/apply.ts'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { KeyDiamond } from '../components/KeyDiamond.tsx'
import type { SceneModel } from '../models/cache.ts'
import { isImported, isMerged } from '../models/generator.ts'
import { lockedAncestorOf, lockedIn } from '../objects/shadowBudget.ts'
import { isCurrentScrub, runScrubCommit, type ScrubPreview } from '../state/sceneStore.ts'
import type { KeyState } from '../timeline/keys.ts'
import { transformToDoc, transformToView } from '../space.ts'
import { ev100, isoThirds, shutterLabel, shutterThirds } from '../world/exposure.ts'

type NumberFieldProps = {
  label: string
  value: number
  step?: number
  min?: number
  max?: number
  disabled?: boolean
  scrub?: boolean
  axis?: 'x' | 'y' | 'z'
  unit?: string
  contextKey?: string
  onContextChange?: 'commit-captured' | 'cancel'
  canScrub?: () => boolean
  format?: (value: number) => string
  onPreview?: (v: number | null) => void
  onCommit: (v: number) => void
}

const decimalPlaces = (value: number) => {
  const [digits, exponent = '0'] = String(value).split('e')
  return Math.max(0, (digits.split('.')[1]?.length ?? 0) - Number(exponent))
}

/**
 * A number that commits 300 ms after typing stops, on Enter or on blur, and
 * reverts on Esc. Only text the photographer changed is committed, so
 * focusing a field never writes back its rounded display.
 */
export function NumberField({
  label, value, step, min, max, disabled, scrub = true, axis, unit, onPreview, onCommit,
  contextKey, onContextChange = 'commit-captured', canScrub, format = numberText,
}: NumberFieldProps) {
  const [text, setText] = useState(() => format(value))
  const [prevValue, setPrevValue] = useState(value)
  const [editing, setEditing] = useState(false)
  const [scrubbing, setScrubbing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const gestureCleanup = useRef<(() => void) | null>(null)
  const scrubCancelRef = useRef<(() => void) | null>(null)
  const scrubMetaRef = useRef<(ScrubPreview & { valid: () => boolean }) | null>(null)
  const isScrubbing = useRef(false)
  const timer = useRef<number | null>(null)
  const dirty = useRef(false)
  const latest = useRef({ text, value, step, min, max, disabled, onPreview, onCommit, contextKey, canScrub, format })
  const capturedEdit = useRef<typeof latest.current | null>(null)
  if (prevValue !== value) {
    setPrevValue(value)
    if (!editing && !isScrubbing.current) setText(format(value))
  }
  latest.current = { text, value, step, min, max, disabled, onPreview, onCommit, contextKey, canScrub, format }
  useEffect(() => () => gestureCleanup.current?.(), [])
  useEffect(() => {
    const meta = scrubMetaRef.current
    // Some panels become read-only via a parent fieldset.
    if (meta && (disabled || inputRef.current?.matches(':disabled') || !isCurrentScrub(meta, value) || !meta.valid())) {
      scrubCancelRef.current?.()
    }
  })
  /** Commits typed text; returns the committed number, or null for nothing to commit. */
  const commit = useCallback((raw: string): number | null => {
    const l = capturedEdit.current ?? latest.current
    const v = Number(raw)
    if (l.disabled || !dirty.current || raw.trim() === '' || !Number.isFinite(v)) return null
    dirty.current = false
    capturedEdit.current = null
    const clamped = Math.min(l.max ?? Infinity, Math.max(l.min ?? -Infinity, v))
    if (clamped !== l.value) l.onCommit(clamped)
    return clamped
  }, [])
  const stopTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  // A field closing mid-wait (selection change, editor closing) still saves.
  useEffect(
    () => () => {
      if (latest.current.contextKey !== undefined || timer.current === null) return
      window.clearTimeout(timer.current)
      commit(latest.current.text)
    },
    [commit],
  )
  useLayoutEffect(() => {
    if (contextKey === undefined) return
    setText(latest.current.format(latest.current.value))
    return () => {
      scrubCancelRef.current?.()
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
        timer.current = null
        if (onContextChange === 'commit-captured' && capturedEdit.current?.contextKey === contextKey) {
          commit(capturedEdit.current.text)
        }
      }
      capturedEdit.current = null
      dirty.current = false
    }
  }, [contextKey, onContextChange, commit])
  const finish = (raw = inputRef.current?.value ?? latest.current.text) => {
    stopTimer()
    setEditing(false)
    const done = commit(raw)
    setText(latest.current.format(done ?? latest.current.value))
  }

  const startScrub = (e: ReactPointerEvent<HTMLLabelElement>) => {
    const input = inputRef.current
    if (!scrub || disabled || editing || !input || input.matches(':disabled') || e.button !== 0) return
    if (gestureCleanup.current && isScrubbing.current) return
    gestureCleanup.current?.()
    e.preventDefault()
    const { clientX: startX, pointerId, currentTarget: field } = e
    const start = latest.current
    const startValue = start.value
    const binding = () => start.contextKey === undefined ? latest.current : start
    const valid = () => start.contextKey === latest.current.contextKey && (start.canScrub?.() ?? true)
    const style = document.body.style
    const previousCursor = style.cursor
    let lastX = startX
    let currentValue = startValue
    let accumPx = 0
    let active = false
    let precision = Math.min(15, decimalPlaces(startValue))
    scrubMetaRef.current = { startValue, lastPreview: null, valid }

    const teardown = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', pointerCancel)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('pointerdown', rightPress, true)
      window.removeEventListener('contextmenu', contextMenu, true)
      try {
        if (field.hasPointerCapture(pointerId)) field.releasePointerCapture(pointerId)
      } catch {
        // Synthetic pointer events may not hold pointer capture.
      }
      if (active) style.cursor = previousCursor
      isScrubbing.current = false
      gestureCleanup.current = null
      scrubCancelRef.current = null
      scrubMetaRef.current = null
    }
    const cancel = () => {
      teardown()
      setScrubbing(false)
      if (active) binding().onPreview?.(null)
      setText(latest.current.format(latest.current.value))
    }
    const move = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      if (!valid()) return cancel()
      if (!active && Math.abs(event.clientX - startX) > 3) {
        active = true
        isScrubbing.current = true
        setScrubbing(true)
        style.cursor = 'ew-resize'
        try {
          field.setPointerCapture(pointerId)
        } catch {
          // Window listeners still drive the scrub when capture is unavailable.
        }
        lastX = startX + Math.sign(event.clientX - startX) * 3
      }
      if (!active) return
      accumPx += event.clientX - lastX
      lastX = event.clientX
      const steps = Math.trunc(accumPx / 4)
      if (!steps) return
      accumPx -= steps * 4
      const { step: baseStep = 0.1, min, max, onPreview } = binding()
      const effectiveStep = event.shiftKey ? baseStep * 0.1 : baseStep
      precision = Math.min(15, Math.max(precision, decimalPlaces(baseStep) + (event.shiftKey ? 1 : 0)))
      const next = Number((currentValue + steps * effectiveStep).toFixed(precision))
      currentValue = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next))
      scrubMetaRef.current = { startValue, lastPreview: currentValue, valid }
      setText(start.contextKey === undefined ? String(Number(currentValue.toFixed(Math.min(6, Math.max(3, precision))))) : start.format(currentValue))
      onPreview?.(currentValue)
    }
    const release = (event: PointerEvent) => {
      if (event.pointerId !== pointerId || event.button !== 0) return
      const { disabled, value } = latest.current
      const meta = scrubMetaRef.current
      if (!meta || !valid() || disabled || input.matches(':disabled') || !isCurrentScrub(meta, value)) return cancel()
      teardown()
      if (active) {
        setScrubbing(false)
        dirty.current = false
        stopTimer()
        capturedEdit.current = null
        binding().onPreview?.(null)
        if (currentValue !== startValue) runScrubCommit(() => binding().onCommit(currentValue))
      } else {
        setEditing(true)
        input.focus()
        try {
          input.select()
        } catch {
          // Some browsers do not support selecting text in number inputs.
        }
      }
    }
    const pointerCancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) cancel()
    }
    const escape = (event: KeyboardEvent) => {
      if (!active || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    const rightPress = (event: PointerEvent) => {
      if (!active || event.button !== 2) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
      // Some browsers send contextmenu separately after the right press.
      const listeners = new AbortController()
      const cleanup = () => {
        listeners.abort()
        gestureCleanup.current = null
      }
      gestureCleanup.current = cleanup
      window.addEventListener('contextmenu', (menuEvent) => {
        menuEvent.preventDefault()
        menuEvent.stopPropagation()
        cleanup()
      }, { capture: true, signal: listeners.signal })
      window.addEventListener('pointerdown', cleanup, { capture: true, signal: listeners.signal })
    }
    const contextMenu = (event: MouseEvent) => {
      if (!active) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }

    scrubCancelRef.current = cancel
    gestureCleanup.current = () => {
      teardown()
      if (active) binding().onPreview?.(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', pointerCancel)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('pointerdown', rightPress, true)
    window.addEventListener('contextmenu', contextMenu, true)
  }

  const inputEl = (
    <input
      ref={inputRef}
      type="number"
      inputMode="decimal"
      step={step ?? 'any'}
      min={min}
      max={max}
      value={text}
      disabled={disabled}
      onFocus={() => setEditing(true)}
      onChange={(e) => {
        const next = e.target.value
        latest.current.text = next
        setText(next)
        if (contextKey !== undefined) {
          if (!dirty.current) capturedEdit.current = { ...latest.current }
          if (capturedEdit.current) capturedEdit.current.text = next
        }
        dirty.current = true
        stopTimer()
        timer.current = window.setTimeout(() => {
          timer.current = null
          commit(next)
        }, 300)
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          stopTimer()
          dirty.current = false
          capturedEdit.current = null
          setText(format(value))
          setEditing(false)
          e.currentTarget.blur()
          e.stopPropagation()
        }
      }}
    />
  )

  return (
    <label
      className="cc-scene-field cc-scene-number-field"
      data-axis={axis}
      data-scrub={scrub || undefined}
      data-scrubbing={scrubbing || undefined}
      onPointerDown={startScrub}
      onClick={(e) => {
        if (scrub && !disabled && !editing && e.detail > 0) e.preventDefault()
      }}
    >
      {axis ? (
        <>
          <span className="cc-scene-axis">{label}</span>
          {inputEl}
          {unit && <span className="cc-scene-number-unit" aria-hidden="true">{unit}</span>}
        </>
      ) : (
        <>
          <span title={label}>{label}</span>
          <span className="cc-scene-num-box">
            {inputEl}
            {unit && <span className="cc-scene-number-unit" aria-hidden="true">{unit}</span>}
          </span>
        </>
      )}
    </label>
  )
}

/** Computes the `--pct` CSS custom property (0..100%) for filled range slider tracks. */
// oxlint-disable-next-line react/only-export-components -- shared slider helper colocated with Properties controls
export function rangeStyle(value: number, min: number, max: number): CSSProperties {
  const span = max - min
  const pct = span > 0 && Number.isFinite(value) ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0
  return { '--pct': `${pct}%` } as CSSProperties
}

/** Darkroom color capsule with swatch + uppercase hex readout, preserving native `<input type="color">` semantics. */
export function ColorField({ label, ariaLabel, value, disabled, onChange }: {
  label: string
  ariaLabel?: string
  value: string
  disabled?: boolean
  onChange: (hex: string) => void
}) {
  return (
    <label className="cc-scene-field cc-scene-color-field">
      <span title={label}>{label}</span>
      <span className="cc-scene-color-wrap">
        <input type="color" aria-label={ariaLabel ?? label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        <code className="cc-scene-color-hex" aria-hidden="true">{value.toUpperCase()}</code>
      </span>
    </label>
  )
}

const round = (v: number) => Math.round(v * 1000) / 1000
const numberText = (v: number) => String(round(v))

function TextField({ value, disabled, onCommit }: { value: string; disabled?: boolean; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <input
      className="cc-scene-name"
      value={text}
      maxLength={80}
      disabled={disabled}
      aria-label="名称"
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onCommit(text)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setText(value)
          e.stopPropagation()
        }
      }}
    />
  )
}

export function ParamField({ name, spec, value, disabled, onCommit }: { name: string; spec: ParamSpec; value: unknown; disabled: boolean; onCommit: (v: unknown) => void }) {
  if (spec.type === 'boolean')
    return (
      <label className="cc-scene-field is-toggle">
        <span>{spec.label ?? name}</span>
        <input type="checkbox" checked={value === true} disabled={disabled} onChange={(e) => onCommit(e.target.checked)} />
      </label>
    )
  if (spec.type === 'enum')
    return (
      <div className="cc-scene-field">
        <span>{spec.label ?? name}</span>
        <DarkroomSelect
          ariaLabel={spec.label ?? name}
          value={String(value)}
          options={(spec.options ?? []).map((o) => ({ value: o, label: o }))}
          disabled={disabled}
          onChange={onCommit}
        />
      </div>
    )
  if (spec.type === 'color')
    return (
      <ColorField
        label={spec.label ?? name}
        value={String(value)}
        disabled={disabled}
        onChange={onCommit}
      />
    )
  return (
    <NumberField
      label={`${spec.label ?? name}${spec.unit ? `（${spec.unit}）` : ''}`}
      value={typeof value === 'number' ? value : Number(spec.default)}
      step={spec.step}
      min={spec.min}
      max={spec.max}
      disabled={disabled}
      onCommit={(v) => onCommit(spec.type === 'integer' ? Math.round(v) : v)}
    />
  )
}

/** The timeline's say on the active object's fields: Blender's key colours and the key menu (design「前端」). */
export type FieldKeys = {
  state: (path: string) => KeyState | undefined
  toggle?: (path: string) => void
  menu: (path: string, x: number, y: number) => void
}

export const KeysContext = createContext<FieldKeys | null>(null)

/** A field that can be keyed: coloured by its key state, the key menu on right-click. */
export function Keyed({ path, children, label, disabled }: { path: string; children: ReactNode; label?: string; disabled?: boolean }) {
  const keys = useContext(KeysContext)
  if (!keys) return children
  const state = keys.state(path)
  const toggle = keys.toggle
  return (
    <div
      className="cc-scene-keyed"
      data-key={state}
      data-path={path}
      data-has-diamond={toggle ? 'true' : undefined}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!disabled) keys.menu(path, e.clientX, e.clientY)
      }}
    >
      <div className="cc-scene-keyed-body">{children}</div>
      {toggle && (
        <KeyDiamond
          state={state}
          path={path}
          label={label}
          disabled={disabled}
          onToggle={() => toggle(path)}
          onMenu={disabled ? undefined : (x, y) => keys.menu(path, x, y)}
        />
      )}
    </div>
  )
}

/** The active object's fields; each change is one update. */
/**
 * Field commits carry a merge key, so typing in one field is one undo step
 * even when its commits wait to be sent together.
 */
export function Properties({ object, count, readOnly, model, modelFailed = false, onUpdate, objects = [], physical = false, focusDistance, picking = false, onPickFocus, save, saveAssembly, keys, children, relations, section = 'all' }: {
  object: SceneObject | null
  count: number
  readOnly: boolean
  /** The sky is physical: a camera's exposure counts (W2). */
  physical?: boolean
  /** The scene's objects, for a camera's focus list. */
  objects?: readonly SceneObject[]
  /** Where the active camera focuses, resolved from its focus object. */
  focusDistance?: number
  /** The viewport waits for a click on the focus object. */
  picking?: boolean
  onPickFocus?: () => void
  /** The model a model instance shows, when known. */
  model?: SceneModel
  /** Its GLB could not be loaded. */
  modelFailed?: boolean
  onUpdate: (u: ObjectUpdate, label: string, merge?: string) => void
  /** 「存入资产库」 for a model instance, with why it cannot be saved now; absent without a library. */
  save?: { blocked: string | null; run: () => void }
  /** 「存为组合资产」 for a group or multi-selection, with why it cannot be saved now; absent without a library. */
  saveAssembly?: { blocked: string | null; run: () => void }
  /** With a timeline: the fields' key colours and menu. */
  keys?: FieldKeys
  section?: 'all' | 'object' | 'data' | 'transform'
  relations?: ReactNode
  /** Type-specific controls below the common ones, such as a model's parameters. */
  children?: ReactNode
}) {
  if (!object) {
    return (
      <div className="cc-scene-props is-empty">
        <span>{count > 1 ? `已选中 ${count} 个物件` : '选中物件后在这里调整'}</span>
        {section !== 'transform' && count > 1 && saveAssembly && (
          <div className="cc-scene-model-save">
            <button type="button" className="btn" disabled={!!saveAssembly.blocked} onClick={saveAssembly.run}>
              存为组合资产…
            </button>
            {saveAssembly.blocked && <span>{saveAssembly.blocked}</span>}
          </div>
        )}
      </div>
    )
  }
  if (section === 'data' && object.kind === 'group') {
    return (
      <div className="cc-scene-props is-empty">
        <span>空组不包含物件数据</span>
        {saveAssembly && (
          <div className="cc-scene-model-save">
            <button type="button" className="btn" disabled={!!saveAssembly.blocked} onClick={saveAssembly.run}>
              存为组合资产…
            </button>
            {saveAssembly.blocked && <span>{saveAssembly.blocked}</span>}
          </div>
        )}
      </div>
    )
  }
  const parent = objects.find((o) => o.id === object.parent_id)
  // Shown and typed in Blender's axes (Z up); stored in the document's.
  const t = transformToView(object.transform)
  const euler = new Euler().setFromQuaternion(new Quaternion(...t.rotation), 'XYZ')
  const degrees = [euler.x, euler.y, euler.z].map((r) => MathUtils.radToDeg(r))
  const effectiveLocked = lockedIn(objects)(object.id)
  const lockedBy = !object.locked && effectiveLocked ? lockedAncestorOf(objects, object.id) : null
  const locked = readOnly || effectiveLocked
  const setTransform = (part: 'position' | 'rotation' | 'scale', axis: number, v: number) => {
    const next: { position: number[]; rotation: number[]; scale: number[] } = { position: [...t.position], rotation: [...t.rotation], scale: [...t.scale] }
    if (part === 'rotation') {
      const d = [...degrees]
      d[axis] = v
      const [x, y, z] = d.map((deg) => MathUtils.degToRad(deg))
      const q = new Quaternion().setFromEuler(new Euler(x, y, z, 'XYZ'))
      next.rotation = [q.x, q.y, q.z, q.w]
    } else next[part][axis] = v
    onUpdate({ object_id: object.id, transform: transformToDoc(next) }, `调整「${object.name || '物件'}」`, `${object.id}:${part}.${axis}`)
  }
  const spec = object.primitive ? builtinSpec(object.primitive.builtin) : undefined
  return (
    <KeysContext.Provider value={keys ?? null}>
      <div key={object.id} className="cc-scene-props" aria-label="属性">
        {section !== 'data' && (
          <>
            {section !== 'transform' && <TextField value={object.name} disabled={readOnly} onCommit={(name) => onUpdate({ object_id: object.id, name }, '重命名', `${object.id}:name`)} />}
            {section !== 'transform' && count > 1 && <small className="cc-scene-note">共选中 {count} 个物件，这里显示活动物件</small>}
            {relations}
            {(['position', 'rotation', 'scale'] as const).map((part) => (
              <Keyed key={part} path={`transform.${part}`} disabled={locked}>
                <fieldset className="cc-scene-transform-group" disabled={locked}>
                  <legend>{part === 'position' ? '位置（m）' : part === 'rotation' ? '旋转（°）' : '缩放'}</legend>
                  {['X', 'Y', 'Z'].map((axis, i) => (
                    <NumberField
                      key={axis}
                      label={axis}
                      axis={(['x', 'y', 'z'] as const)[i]}
                      value={part === 'rotation' ? degrees[i] : (t[part][i] ?? 0)}
                      step={part === 'scale' ? 0.1 : part === 'rotation' ? 1 : 0.1}
                      min={part === 'scale' ? 0.001 : part === 'position' ? -100000 : undefined}
                      max={part === 'scale' ? 1000 : part === 'position' ? 100000 : undefined}
                      disabled={locked}
                      onCommit={(v) => setTransform(part, i, v)}
                    />
                  ))}
                </fieldset>
              </Keyed>
            ))}
            <div className="cc-scene-flags">
              <Keyed path="visible" disabled={readOnly}>
                <label className="cc-scene-flag">
                  <input type="checkbox" checked={object.visible} disabled={readOnly} onChange={(e) => onUpdate({ object_id: object.id, visible: e.target.checked }, e.target.checked ? '显示' : '隐藏')} />
                  <span>显示</span>
                </label>
              </Keyed>
              <label className="cc-scene-flag">
                <input type="checkbox" checked={object.locked} disabled={readOnly} onChange={(e) => onUpdate({ object_id: object.id, locked: e.target.checked }, e.target.checked ? '锁定' : '解锁')} />
                <span>锁定</span>
              </label>
            </div>
            {lockedBy && <small className="cc-scene-note">受父级「{lockedBy.name || '未命名'}」锁定，解锁父级后可编辑变换</small>}
            {!relations && section !== 'transform' && <div className="cc-scene-field">
              <span>父级</span>
              <output className="cc-scene-output-val" aria-label="父级">{parent ? parent.name || parent.id : '无（场景根层级）'}</output>
            </div>}
            {section !== 'transform' && saveAssembly && (count > 1 || object.kind === 'group' || objects.some((o) => o.parent_id === object.id)) && (
              <div className="cc-scene-model-save">
                <button type="button" className="btn" disabled={!!saveAssembly.blocked} onClick={saveAssembly.run}>
                  存为组合资产…
                </button>
                {saveAssembly.blocked && <span>{saveAssembly.blocked}</span>}
              </div>
            )}
          </>
        )}
        {section !== 'object' && section !== 'transform' && (
          <>
            {spec && (
              <fieldset disabled={readOnly}>
                <legend>{spec.label}参数</legend>
                {Object.entries(spec.params).map(([name, p]) => (
                  <ParamField
                    key={name}
                    name={name}
                    spec={p}
                    value={object.primitive?.params?.[name]}
                    disabled={readOnly}
                    onCommit={(v) => onUpdate({ object_id: object.id, primitive: { params: { [name]: v } } }, `调整「${object.name || spec.label}」参数`, `${object.id}:param.${name}`)}
                  />
                ))}
              </fieldset>
            )}
            {object.kind === 'model_instance' && (
              <div className="cc-scene-model-info">
                <span>
                  {object.model?.builtin
                    ? '内置模型'
                    : isImported(model?.generator)
                      ? '导入的模型'
                      : isMerged(model?.generator)
                        ? model?.merge?.source_count
                          ? `合并的模型（${model.merge.source_count} 件）`
                          : '合并的模型'
                        : '代码模型'}
                  {model?.name_hint ? `：${model.name_hint}` : ''}
                </span>
                {(model?.usable === false || modelFailed) && <strong role="status">模型不可用</strong>}
              </div>
            )}
            {object.kind === 'model_instance' && save && (
              <div className="cc-scene-model-save">
                <button type="button" className="btn" disabled={!!save.blocked} onClick={save.run}>
                  存入资产库…
                </button>
                {save.blocked && <span>{save.blocked}</span>}
              </div>
            )}
            {children}
            {object.camera && (
              <CameraFields
                object={object}
                objects={objects}
                readOnly={readOnly}
                locked={locked}
                physical={physical}
                focusDistance={focusDistance}
                picking={picking}
                onPickFocus={onPickFocus}
                onCamera={(camera, label, merge) => onUpdate({ object_id: object.id, camera }, label, merge ? `${object.id}:camera.${merge}` : undefined)}
                onHeight={(y) => onUpdate({ object_id: object.id, transform: { ...object.transform, position: [object.transform.position[0], y, object.transform.position[2]] } }, `调整「${object.name || '摄像机'}」高度`, `${object.id}:position.height`)}
              />
            )}
          </>
        )}
      </div>
    </KeysContext.Provider>
  )
}

const aspects = ['3:2', '2:3', '4:3', '3:4', '16:9', '9:16', '1:1', '4:5', '5:4', '21:9']
const focusKinds: readonly SceneObject['kind'][] = ['primitive', 'model_instance', 'group']
const metres = (m: number) => (m === Infinity ? '∞' : `${m < 10 ? m.toFixed(2) : m.toFixed(1)} m`)

/**
 * A camera's lens, depth of field and sensor (design「摄像机与相机视图」).
 * Every change is one update; sliders merge their commits like the number
 * fields do.
 */
function CameraFields({ object, objects, readOnly, locked, physical, focusDistance, picking, onPickFocus, onCamera, onHeight }: {
  object: SceneObject
  objects: readonly SceneObject[]
  readOnly: boolean
  locked: boolean
  physical: boolean
  focusDistance?: number
  picking: boolean
  onPickFocus?: () => void
  onCamera: (camera: NonNullable<ObjectUpdate['camera']>, label: string, merge?: string) => void
  onHeight: (y: number) => void
}) {
  const [more, setMore] = useState(false)
  const c = { ...cameraDefaults, ...object.camera }
  const name = object.name || '摄像机'
  const target = c.focus_object_id ? objects.find((o) => o.id === c.focus_object_id) : undefined
  const byObject = c.focus_object_id !== ''
  const distance = focusDistance ?? c.focus
  const range = sharpRange(c.focal_mm, c.f_stop, distance, c.sensor_mm)
  const preset = presetOf(c.sensor_mm)
  const candidates = objects.filter((o) => focusKinds.includes(o.kind) && o.primitive?.builtin !== 'ground@1')
  const stopIndex = fStopThirds.reduce((best, f, i) => (Math.abs(f - c.f_stop) < Math.abs(fStopThirds[best] - c.f_stop) ? i : best), 0)
  return (
    <fieldset className="cc-scene-camera" disabled={readOnly} aria-label="摄像机">
      <legend>摄像机</legend>
      <label className="cc-scene-field">
        <span>标签</span>
        <input defaultValue={c.label} key={c.label} maxLength={40} onBlur={(e) => e.target.value !== c.label && onCamera({ label: e.target.value }, `调整「${name}」标签`)} />
      </label>
      <Keyed path="camera.focal_mm">
        <NumberField label="焦距（mm）" value={c.focal_mm} step={1} min={8} max={800} onCommit={(v) => onCamera({ focal_mm: v }, `调整「${name}」焦距`, 'focal')} />
      </Keyed>
      <small>等效全画幅 {Math.round(equivalentFocal(c.focal_mm, c.sensor_mm) * 10) / 10} mm</small>
      <Keyed path="camera.aspect">
        <div className="cc-scene-field">
          <span>画幅</span>
          <DarkroomSelect
            ariaLabel="画幅"
            value={c.aspect}
            options={(aspects.includes(c.aspect) ? aspects : [c.aspect, ...aspects]).map((a) => ({
              value: a,
              label: aspectOf(a) < 1 ? `${a}（竖）` : a,
            }))}
            disabled={readOnly}
            onChange={(aspect) => onCamera({ aspect }, `调整「${name}」画幅`)}
          />
        </div>
      </Keyed>
      <Keyed path="transform.position" disabled={locked}>
        <NumberField label="高度（m）" value={object.transform.position[1]} step={0.1} min={-100000} max={100000} disabled={locked} onCommit={onHeight} />
      </Keyed>

      <Keyed path="camera.depth_of_field">
        <label className="cc-scene-field is-toggle">
          <span>景深</span>
          <input type="checkbox" checked={c.depth_of_field} onChange={(e) => onCamera({ depth_of_field: e.target.checked }, `${e.target.checked ? '打开' : '关闭'}「${name}」景深`)} />
        </label>
      </Keyed>
      {c.depth_of_field && (
        <>
          <Keyed path="camera.f_stop">
            <div className="cc-scene-field cc-scene-range-row">
              <span>光圈</span>
              <span className="cc-scene-range-wrap">
                <input
                  type="range"
                  min={0}
                  max={fStopThirds.length - 1}
                  step={1}
                  value={stopIndex}
                  aria-label="光圈"
                  style={rangeStyle(stopIndex, 0, fStopThirds.length - 1)}
                  onChange={(e) => onCamera({ f_stop: fStopThirds[Number(e.target.value)] }, `调整「${name}」光圈`, 'f_stop')}
                />
                <span className="cc-scene-range-val" aria-hidden="true">f/{c.f_stop}</span>
              </span>
            </div>
            <div className="cc-scene-stops" role="group" aria-label="常用光圈">
              {fStopShortcuts.map((f) => (
                <button key={f} type="button" className="btn" aria-pressed={c.f_stop === f} onClick={() => onCamera({ f_stop: f }, `调整「${name}」光圈`)}>
                  f/{f}
                </button>
              ))}
            </div>
          </Keyed>
          {object.tracking?.focus && !object.tracking.disabled ?
            <div className="cc-scene-field"><span>跟踪对焦</span><output title="在物体约束中修改">{objects.find(o=>o.id===object.tracking?.focus?.object_id)?.name || '目标已移除'} · {metres(distance)}</output></div> : <>
          <div className="cc-scene-field cc-scene-radio-seg" role="radiogroup" aria-label="对焦方式">
            <span>对焦</span>
            <div className="cc-scene-radio-pills">
              <label>
                <input type="radio" checked={!byObject} onChange={() => onCamera({ focus_object_id: '', focus: distance }, `「${name}」按距离对焦`)} />
                <span>距离</span>
              </label>
              <label>
                <input type="radio" checked={byObject} disabled={!candidates.length} onChange={() => candidates[0] && onCamera({ focus_object_id: candidates[0].id }, `「${name}」对焦到物件`)} />
                <span>物件</span>
              </label>
            </div>
          </div>
          {byObject ? (
            <Keyed path="camera.focus_object_id">
              <div className="cc-scene-inline-pair">
                <DarkroomSelect
                  ariaLabel="对焦物件"
                  searchable={candidates.length > 15}
                  value={c.focus_object_id}
                  options={[
                    ...(!target ? [{ value: c.focus_object_id, label: '（已删除）', disabled: true }] : []),
                    ...candidates.map((o) => ({ value: o.id, label: o.name || o.id })),
                  ]}
                  disabled={readOnly}
                  onChange={(focus_object_id) => onCamera({ focus_object_id }, `「${name}」对焦到物件`)}
                />
                <button type="button" className="btn" aria-pressed={picking} onClick={onPickFocus}>
                  {picking ? '点选中…' : '拾取'}
                </button>
              </div>
            </Keyed>
          ) : (
            <Keyed path="camera.focus">
              <NumberField label="对焦距离（m）" value={c.focus} step={0.1} min={0.01} onCommit={(v) => onCamera({ focus: v }, `调整「${name}」对焦距离`, 'focus')} />
            </Keyed>
          )}
          {byObject && !target && <small role="status">对焦物件已删除，按 {metres(c.focus)} 对焦</small>}
          </>}
          <small>
            对焦 {metres(distance)} · 清晰范围 {metres(range.near)} – {metres(range.far)}
          </small>
        </>
      )}
      <CameraExposure camera={c} name={name} physical={physical} readOnly={readOnly} onCamera={onCamera} />
      <button type="button" className="btn cc-scene-more" aria-expanded={more} onClick={() => setMore(!more)}>
        {more ? '收起' : '更多'}
      </button>
      {more && (
        <>
          <Keyed path="camera.sensor_mm">
            <div className="cc-scene-field">
              <span>传感器</span>
              <DarkroomSelect
                ariaLabel="传感器预设"
                value={preset ?? 'custom'}
                options={[
                  ...sensorPresets.map((p) => ({ value: p.label, label: p.label })),
                  ...(!preset ? [{ value: 'custom', label: '自定义', disabled: true }] : []),
                ]}
                disabled={readOnly}
                onChange={(value) => {
                  const p = sensorPresets.find((x) => x.label === value)
                  if (p) onCamera({ sensor_mm: [...p.size] }, `「${name}」传感器改为${p.label}`)
                }}
              />
            </div>
            <NumberField label="传感器宽（mm）" value={c.sensor_mm[0]} step={0.1} min={1} max={100} onCommit={(v) => onCamera({ sensor_mm: [v, c.sensor_mm[1]] }, `调整「${name}」传感器`, 'sensor')} />
            <NumberField label="传感器高（mm）" value={c.sensor_mm[1]} step={0.1} min={1} max={100} onCommit={(v) => onCamera({ sensor_mm: [c.sensor_mm[0], v] }, `调整「${name}」传感器`, 'sensor')} />
          </Keyed>
          <NumberField label="near（m）" value={c.near} step={0.01} min={0.001} onCommit={(v) => onCamera({ near: v }, `调整「${name}」近裁剪`, 'near')} />
          <NumberField label="far（m）" value={c.far} step={10} min={0.01} onCommit={(v) => onCamera({ far: v }, `调整「${name}」远裁剪`, 'far')} />
        </>
      )}
    </fieldset>
  )
}

/** A stop list with the current value in it, should the assistant have written one between stops. */
const withCurrent = (stops: readonly number[], v: number) => (stops.includes(v) ? stops : [...stops, v].sort((a, b) => a - b))

/**
 * A camera's exposure under a physical sky (W2 design「编辑界面」, Epic
 * revision v5): ambient metering with a compensation, or by hand at ISO, shutter
 * and aperture in thirds of a stop with the EV100 they make. The aperture is
 * the depth of field's too, set here with the depth of field off; under the
 * ambient metering it only blurs. Greyed under any other sky, where the
 * scene's compensation exposes.
 */
function CameraExposure({ camera, name, physical, readOnly, onCamera }: {
  camera: typeof cameraDefaults
  name: string
  physical: boolean
  readOnly: boolean
  onCamera: (camera: NonNullable<ObjectUpdate['camera']>, label: string, merge?: string) => void
}) {
  const photo = camera.exposure_mode === 'photo'
  const manual = camera.exposure_mode === 'manual' || photo
  const disabled = readOnly || (!physical && !meterStudio && !photo)
  return (
    <fieldset className="cc-scene-camera-exposure" disabled={disabled} aria-label="曝光">
      <legend>曝光</legend>
      <Keyed path="camera.exposure_mode">
        <div className="cc-scene-segmented" role="group" aria-label="曝光模式">
          <button type="button" aria-pressed={!manual} onClick={() => manual && onCamera({ exposure_mode: 'ambient' }, `「${name}」改为环境测光`)}>
            环境测光
          </button>
          <button type="button" aria-pressed={manual && !photo} onClick={() => (!manual || photo) && onCamera({ exposure_mode: 'manual' }, `「${name}」改为手动曝光`)}>
            手动
          </button>
          {(meterStudio || photo) && (
            <button type="button" aria-pressed={photo} onClick={() => !photo && onCamera(photoMode(camera,physical), '使用摄影曝光')}>摄影曝光</button>
          )}
        </div>
      </Keyed>
      {!manual && (
        <>
          <Keyed path="camera.exposure_compensation">
            <NumberField label="曝光补偿（档）" value={camera.exposure_compensation} min={-5} max={5} step={1 / 3} onCommit={(v) => onCamera({ exposure_compensation: v }, `调整「${name}」曝光补偿`, 'exposure_compensation')} />
          </Keyed>
          <small>按场景的环境光测光，不看画面；入夜后只比正午暗 2–4 档；光圈只决定景深</small>
        </>
      )}
      {manual && (
        <>
          <Keyed path="camera.iso">
            <div className="cc-scene-field">
              <span>ISO</span>
              <DarkroomSelect
                ariaLabel="ISO"
                value={String(camera.iso)}
                options={withCurrent(isoThirds, camera.iso).map((v) => ({ value: String(v), label: String(v) }))}
                disabled={disabled}
                onChange={(v) => onCamera({ iso: Number(v) }, `调整「${name}」ISO`)}
              />
            </div>
          </Keyed>
          <Keyed path="camera.shutter_s">
            <div className="cc-scene-field">
              <span>快门</span>
              <DarkroomSelect
                ariaLabel="快门"
                value={String(camera.shutter_s)}
                options={withCurrent(shutterThirds, camera.shutter_s).map((v) => ({ value: String(v), label: shutterLabel(v) }))}
                disabled={disabled}
                onChange={(v) => onCamera({ shutter_s: Number(v) }, `调整「${name}」快门`)}
              />
            </div>
          </Keyed>
        </>
      )}
      <Keyed path="camera.f_stop">
        <div className="cc-scene-field">
          <span>光圈</span>
          <DarkroomSelect
            ariaLabel="光圈"
            value={String(camera.f_stop)}
            options={withCurrent(fStopThirds, camera.f_stop).map((v) => ({ value: String(v), label: `f/${v}` }))}
            disabled={disabled}
            onChange={(v) => onCamera({ f_stop: Number(v) }, `调整「${name}」光圈`)}
          />
        </div>
      </Keyed>
      {manual && (
        <span className="cc-scene-field">
          <span>EV100</span>
          <output aria-label="EV100">{ev100(camera.f_stop, camera.shutter_s, camera.iso).toFixed(1)}</output>
        </span>
      )}
      {!physical && !photo && <small>{meterStudio ? "旧曝光只在物理天空生效，棚内请选摄影曝光" : "只在物理天空下生效"}</small>}
    </fieldset>
  )
}
