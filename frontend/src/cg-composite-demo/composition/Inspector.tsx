import { useRef } from 'react'
import {
  Check,
  ChevronRight,
  ImagePlus,
  Layers,
  Lightbulb,
  Link2,
  MousePointer2,
  PenLine,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Unlink,
} from 'lucide-react'
import type { SceneObject } from '../../creative-scene/api.ts'
import { lightDefaultsOf } from '../../creative-scene/timeline/channels.ts'
import { subtree } from '../../creative-scene/state/apply.ts'
import { SKY } from './light.ts'
import { lightLabels } from '../../creative-scene/editing.ts'
import {
  normal,
  catcher,
  caster,
  blocker,
  disabled,
  labels,
  entryFor,
  isLit,
  appliesToImage,
  type Flags,
} from './document.ts'
import type { CompositionTools } from './useComposition.ts'
import { surfaces } from './commands.ts'
import { SceneReferences } from '../ReferenceTray.tsx'
import { binding } from '../shot.ts'
import type { ShotWorkspace } from '../vfxTypes.ts'
import { ProxyPanel } from './proxy/Reference.tsx'
import { ProxyInspector } from './proxy/Editor.tsx'
import { SubjectShortcuts, SubjectPanel } from './subject/SubjectPanel.tsx'
import { GroupLinks, GroupControls, LampStrength, Solo, CheckLights } from './LightControls.tsx'
import { setLamp } from './subject/tools.ts'

const presets = [
  ['正常', normal],
  ['仅接影', catcher],
  ['仅投影', caster],
  ['仅遮挡', blocker],
  ['停用', disabled],
] as const
const hints = {
  visible: '让相机看到本体',
  cast: '向其他表面投下阴影',
  receive: '接收其他物件的影子',
  block: '在相机视角遮住后方元素',
}
function Value({
  label,
  value,
  min = 0,
  max,
  step = 1,
  unit = '',
  onChange,
}: {
  label: string
  value: number
  min?: number
  max: number
  step?: number
  unit?: string
  onChange: (n: number) => void
}) {
  return (
    <label className="cx-value">
      <span>{label}</span>
      <input
        type="range"
        aria-label={label}
        value={value}
        min={Math.min(value, min)}
        max={Math.max(value, max)}
        step={step}
        onChange={(e) => onChange(+e.target.value)}
      />
      <output>
        {+value.toFixed(2)}
        {unit}
      </output>
    </label>
  )
}
function Lamp({ c, o }: { c: CompositionTools; o: SceneObject }) {
  const spec = o.light!
  const light = { ...lightDefaultsOf(spec.type), ...spec }
  const direction = c.lightAngles!
  const objects = c.objects.filter(appliesToImage)
  const update = (patch: Partial<typeof spec>) =>
    c.update({ object_id: o.id, light: patch }, '修改场景灯光', o.id + Object.keys(patch).join())
  return (
    <>
      <div className="cx-row">
        <strong>{lightLabels[spec.type]}</strong>
        <label className="cx-check">
          <input
            type="checkbox"
            checked={light.cast_shadow}
            onChange={() => update({ cast_shadow: !light.cast_shadow })}
          />
          产生阴影
        </label>
        <input
          type="color"
          aria-label="灯光颜色"
          value={light.color}
          onChange={(e) => update({ color: e.target.value })}
        />
      </div>
      <Value
        label="强度"
        value={light.intensity}
        step={spec.type === 'directional' ? 0.05 : 0.1}
        max={{ directional: 6, point: 60, spot: 120, area: 100 }[spec.type]}
        onChange={(intensity) => update({ intensity })}
      />
      {spec.type !== 'point' && (
        <>
          <Value
            label="方位"
            value={direction.azimuth}
            unit="°"
            min={-180}
            max={180}
            onChange={(v) => c.setDirection(v, direction.elevation)}
          />
          <Value
            label="仰角"
            value={direction.elevation}
            unit="°"
            min={-90}
            max={90}
            onChange={(v) => c.setDirection(direction.azimuth, v)}
          />
        </>
      )}
      {spec.type === 'directional' && (
        <>
          <Value
            label="光源角度"
            value={light.angular_diameter_deg}
            max={14}
            unit="°"
            step={0.1}
            onChange={(angular_diameter_deg) => update({ angular_diameter_deg })}
          />
          <button className="cx-wide" onClick={() => c.start('aim')}>
            <MousePointer2 />
            按原片影子匹配方向
          </button>
        </>
      )}
      {(spec.type === 'point' || spec.type === 'spot') && (
        <Value
          label="半径"
          value={light.radius_m}
          max={2}
          unit=" m"
          step={0.01}
          onChange={(radius_m) => update({ radius_m })}
        />
      )}
      {spec.type === 'area' && (
        <>
          <Value
            label="灯宽"
            value={light.width}
            min={0.01}
            max={6}
            unit=" m"
            step={0.01}
            onChange={(width) => update({ width })}
          />
          <Value
            label="灯高"
            value={light.height}
            min={0.01}
            max={6}
            unit=" m"
            step={0.01}
            onChange={(height) => update({ height })}
          />
        </>
      )}
      <GroupControls key={o.id} c={c} ids={[o.id]} />
      <CheckLights c={c} />
      <h4>
        <Link2 />
        灯光关联<span>受光　投影</span>
      </h4>
      {objects.map((target) => (
        <Links key={target.id} c={c} label={target.name} lights={[o.id]} ids={[target.id]} />
      ))}
      <p>未关联的图像保留原光。可独立切换本灯的受光和投影物件。</p>
    </>
  )
}
function Links({
  c,
  lights,
  ids,
  label,
}: {
  c: CompositionTools
  lights: string[]
  ids: string[]
  label: string
}) {
  const all = ids.filter((id) => !c.locked(id))
  const control = (key: 'litBy' | 'castsFor') => {
    const casting = key === 'castsFor'
    const editable = all.filter((id) => !casting || entryFor(c.doc, id).flags.cast)
    const values = ids.flatMap((id) => {
      const e = entryFor(c.doc, id)
      return lights.map((light) =>
        casting ? e.flags.cast && e.castsFor?.[light] !== false : isLit(e, light),
      )
    })
    const on = values.length > 0 && values.every(Boolean)
    const mixed = !on && values.some(Boolean)
    const toggle = () => {
      c.patch(
        editable,
        (e) => {
          return lights.reduce(
            (entry, light) => setLamp(entry, light, casting ? { cast: !on } : { lit: !on }),
            e,
          )
        },
        '修改灯光关联',
      )
      c.focus()
    }
    return (
      <input
        type="checkbox"
        aria-label={label + (casting ? ' · 投影' : ' · 受光')}
        checked={on}
        ref={(el) => {
          if (el) el.indeterminate = mixed
        }}
        disabled={!editable.length}
        title={editingHint()}
        onChange={toggle}
      />
    )
    function editingHint() {
      if (!editable.length) return all.length ? '请先开启物件投影' : '物件已锁定'
      return mixed ? '已应用于部分物件或灯光' : casting ? '允许为关联的灯光投影' : '接受关联灯光的照明'
    }
  }
  return (
    <div className="ml-link">
      <div className="cx-links">
        <span title={label}>
          {lights.length === 1 && c.emitters.some((l) => l.id === lights[0]) && !c.active?.light && (
            <Solo c={c} id={lights[0]} label={label} />
          )}
          {label}
        </span>
        {control('litBy')}
        {control('castsFor')}
      </div>
      <LampStrength c={c} lights={lights} ids={ids} label={label} />
    </div>
  )
}
function selection(c: CompositionTools) {
  const selected = new Set(c.selected)
  const children = subtree(
    c.objects,
    c.objects.filter((o) => o.kind === 'group' && selected.has(o.id)).map((o) => o.id),
  )
  const affected = c.objects.filter((o) => selected.has(o.id) || children.has(o.id))
  return {
    ids: affected.filter(appliesToImage).map((o) => o.id),
    lights: affected.filter((o) => o.light).map((o) => o.id),
  }
}
function LightGroup({ c, lights }: { c: CompositionTools; lights: string[] }) {
  return (
    <>
      <h4>
        <Link2 />
        关联 {lights.length} 盏灯<span>受光　投影</span>
      </h4>
      <GroupControls key={lights.join()} c={c} ids={lights} />
      {c.objects.filter(appliesToImage).map((o) => (
        <Links key={o.id} c={c} ids={[o.id]} lights={lights} label={o.name} />
      ))}
      <p>这里批量修改当前灯组。单选某一盏灯可单独调整。</p>
    </>
  )
}
function Dimension({
  label,
  value,
  note,
  apply,
}: {
  label: string
  value: number
  note: string
  apply: (n: number) => void
}) {
  const rounded = +value.toFixed(4)
  return (
    <label className="cx-select cx-size">
      {label}
      <input
        key={value}
        aria-label={label}
        type="number"
        min=".001"
        step=".01"
        defaultValue={rounded}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          const v = e.currentTarget.valueAsNumber
          if (v !== rounded) apply(v)
          e.currentTarget.value = String(rounded)
        }}
      />
      m · {note}
    </label>
  )
}
function ImageSource({ c }: { c: CompositionTools }) {
  const picker = useRef<HTMLInputElement>(null)
  const image = c.entry!.image!,
    asset = image.source
  const layer = c.link?.layers?.find((l) => l.id === asset.fromLayer)
  const fresh = layer && asset.layerVersion === layer.version
  const pending = c.pendingSource?.id === c.active!.id ? c.pendingSource.source : undefined
  const count = c.objects.filter((o) => c.doc.entries[o.id]?.image?.source.id === asset.id).length
  return (
    <>
      <div className="cx-source">
        <img src={thumbnail(image.pixels)} alt="元素轮廓" />
        <div>
          <strong>{asset.title}</strong>
          <small>
            {image.pixels.width} × {image.pixels.height} ·{' '}
            {image.floating ? '悬空对齐' : image.aligned ? '原位对齐' : '独立图像'}
          </small>
          {asset.fromLayer && (
            <small className={fresh ? '' : 'cx-changed'}>
              {fresh ? '2D 图层快照' : layer ? '原层有新版 · 仍用快照' : '原层已移除，沿用快照'}
            </small>
          )}
        </div>
        <input
          hidden
          ref={picker}
          type="file"
          aria-label="选择替换素材"
          accept="image/png,image/webp,image/jpeg"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void c.refreshSource(file)
          }}
        />
        <div>
          {layer && !fresh && <button onClick={() => void c.refreshSource()}>从源图层刷新</button>}
          <button onClick={() => picker.current?.click()}>替换</button>
        </div>
      </div>
      {pending && (
        <div className="cx-replace">
          <div className="cx-source">
            <img src={thumbnail(pending.pixels)} alt="新版素材" />
            <div>
              <strong>{pending.title}</strong>
              <small>沿用蒙版与位置 · 可撤销</small>
            </div>
          </div>
          <p>替换会重估体积，移除模型代理、法线图、局部调节点和补光保护。灯光关联不变。</p>
          <div className="cx-row cx-equal">
            <button onClick={() => c.setPendingSource(undefined)}>取消</button>
            {count > 1 && <button onClick={() => c.acceptSource(true)}>同源 {count} 项</button>}
            <button onClick={() => c.acceptSource(false)}>{count > 1 ? '仅此项' : '应用替换'}</button>
          </div>
        </div>
      )}
    </>
  )
}
function ObjectPanel({
  c,
  workspace,
  ids,
}: {
  c: CompositionTools
  workspace: ShotWorkspace
  ids: string[]
}) {
  const o = c.active!,
    entry = c.entry!,
    image = entry.image
  const lights = c.objects.filter((o) => o.light).map((o) => ({ id: o.id, name: o.name }))
  if (c.hasSun) lights.push({ id: SKY, name: '环境太阳' })
  const single = ids.length === 1 && appliesToImage(o)
  const target = workspace.bindings[o.id]
  const proxies = c.objects.filter((a) => c.doc.entries[a.id]?.proxyFor === o.id)
  const owner = c.objects.find((a) => a.id === entry.proxyFor)
  const field = (k: keyof Flags) => {
    const on = ids.every((id) => entryFor(c.doc, id).flags[k])
    const mixed = !on && ids.some((id) => entryFor(c.doc, id).flags[k])
    return (
      <button
        key={k}
        aria-pressed={mixed ? 'mixed' : on}
        title={hints[k]}
        onClick={() => c.patch(ids, (e) => ({ ...e, flags: { ...e.flags, [k]: !on } }), '修改' + labels[k])}
      >
        <span>{mixed ? '−' : on && <Check />}</span>
        {labels[k]}
      </button>
    )
  }
  return (
    <>
      <div className="cx-row cx-label">
        <strong>渲染参与</strong>
        <span>{ids.length > 1 ? '已选 ' + ids.length + ' 项' : o.name}</span>
      </div>
      <div className="cx-flags">{(Object.keys(labels) as (keyof Flags)[]).map(field)}</div>
      <div className="cx-presets">
        {presets.map(([name, flags]) => (
          <button
            key={name}
            onClick={() =>
              c.patch(
                ids,
                (e) => ({
                  ...e,
                  flags: { ...flags, receive: e.image && flags === normal ? false : flags.receive },
                }),
                '应用' + name + '预设',
              )
            }
          >
            {name}
          </button>
        ))}
      </div>
      {ids.length > 0 && ids.every((id) => c.doc.entries[id]?.image) && (ids.length > 1 || image) && (
        <SubjectShortcuts c={c} ids={ids} />
      )}
      {single && image && (
        <>
          <ImageSource c={c} />
          {c.cameraDepth !== undefined && (
            <Dimension
              key={o.id + '-depth'}
              label="相机深度"
              value={c.cameraDepth}
              note="保构图"
              apply={c.setDepth}
            />
          )}
          {c.measuredHeight !== undefined && (
            <Dimension
              key={o.id + '-height'}
              label="物件高度"
              value={c.measuredHeight}
              note="等比"
              apply={c.resize}
            />
          )}
          <div className="cx-row cx-equal">
            <button onClick={c.refine}>
              <PenLine />
              修蒙版
            </button>
            <button onClick={() => c.extract(image.source, undefined, !!image.aligned)}>
              <ImagePlus />
              同源再取
            </button>
          </div>
          <div className="cx-row cx-equal">
            <button
              aria-pressed={!!image.fitted}
              title="估计两个接触点，无法判断时可在图上指定"
              onClick={() => (image.fitted ? c.alignContacts() : c.fit())}
            >
              {image.fitted ? <Check /> : <SlidersHorizontal />}两点贴地
            </button>
            <button onClick={() => c.start('contacts')}>指定接触点</button>
          </div>
        </>
      )}
      <div className="cx-row cx-equal">
        {single && (
          <button onClick={() => c.start('place')}>
            <MousePointer2 />
            移动落点
          </button>
        )}
        {!o.light && o.kind !== 'camera' && !entry.fittedProxy && (
          <SceneReferences
            key={o.id}
            target={target ? { ...target, name: o.name } : binding({ id: o.id, name: o.name })}
            change={workspace.change}
          />
        )}
      </div>
      {single && image && (
        <details>
          <summary>附加几何代理 · {proxies.length} 个场景物件</summary>
          <div className="cx-row cx-equal">
            {(['box', 'pillar', 'stairs'] as const).map((k) => (
              <button key={k} onClick={() => c.addProxy(k)}>
                <Plus />
                {surfaces[k]}
              </button>
            ))}
          </div>
          {proxies.map((p) => (
            <button className="cx-wide" key={p.id} onClick={() => c.choose([p.id])}>
              {p.name}
              <ChevronRight />
            </button>
          ))}
          <p>代理跟随元素变换。手工代理请在投影形体中选择「手工」，联动体积使用「拟合体积」。</p>
        </details>
      )}
      {single && entry.fittedProxy && owner && (
        <>
          <button
            className="cx-wide"
            onClick={() => {
              c.choose([owner.id])
              c.openSubject('volume', [owner.id])
            }}
          >
            <Link2 />
            返回主体调形
          </button>
          <p>用 G、R、S 单独调整代理，不移动原图。停用或删除后，主体回到自身的拟合位置。</p>
          {c.doc.entries[owner.id]?.subject?.proxyMode !== 'volume' && (
            <p className="sx-warning">主体未使用拟合体积，当前代理暂不投影。</p>
          )}
        </>
      )}
      {single && owner && !entry.fittedProxy && (
        <div className="cx-row">
          <button onClick={() => c.choose([owner.id])}>
            <Link2 />
            {owner.name}
          </button>
          <button title="恢复本体投影，保留场景父子关系" onClick={() => c.unlinkReference(o.id)}>
            <Unlink />
            解除
          </button>
        </div>
      )}
      {single && !image && !entry.fittedProxy && (
        <label className="cx-select">
          替代投影
          <select
            aria-label="替代投影"
            disabled={!!entry.beforeLink}
            value={owner?.id ?? ''}
            onChange={(e) =>
              !e.target.value
                ? c.unlinkReference(o.id)
                : c.patch([o.id], (v) => ({ ...v, proxyFor: e.target.value || undefined }), '设置投影代理')
            }
          >
            <option value="">独立物件</option>
            {c.objects
              .filter((p) => c.doc.entries[p.id]?.image || p.id === owner?.id)
              .map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      )}
      {lights.length > 0 && (
        <>
          <h4>
            <Lightbulb />
            灯光关联<span>受光　投影</span>
          </h4>
          <GroupLinks c={c} ids={ids} />
          {lights.map((light) => (
            <Links key={light.id} c={c} label={light.name} lights={[light.id]} ids={ids} />
          ))}
          {ids.some((id) => c.doc.entries[id]?.image) && (
            <p>图像默认保留原光。勾选受光可增加对应灯光。开启接影可叠加物件投下的影子。</p>
          )}
        </>
      )}
    </>
  )
}
const previews = new WeakMap<HTMLCanvasElement, string>()
function thumbnail(pixels: HTMLCanvasElement) {
  let url = previews.get(pixels)
  if (!url) {
    const thumb = document.createElement('canvas')
    thumb.width = Math.max(1, Math.round((80 * pixels.width) / Math.max(pixels.width, pixels.height)))
    thumb.height = Math.max(1, Math.round((80 * pixels.height) / Math.max(pixels.width, pixels.height)))
    thumb.getContext('2d')!.drawImage(pixels, 0, 0, thumb.width, thumb.height)
    url = thumb.toDataURL()
    previews.set(pixels, url)
  }
  return url
}
export function Inspector({
  c,
  workspace,
  native,
}: {
  c: CompositionTools
  workspace: ShotWorkspace
  native: (tab: 'data' | 'object') => void
}) {
  const o = c.active
  const { ids, lights } = selection(c)
  const subjects = ids.filter((id) => c.doc.entries[id]?.image)
  const detail =
    c.subjectTab &&
    subjects.length > 0 &&
    c.jobs &&
    c.scene &&
    (c.subjectTab === 'assistant' || (c.entry?.image && subjects.length === 1))
  return (
    <div
      key={(c.work ? 'work' : detail ? c.subjectTab : 'main') + c.selected.join(',')}
      className="cc-scene-props-content cx cx-inspector"
      onPointerUp={(e) => {
        // Pointer controls give G/R/S back to the scene. Leave inputs used for
        // typing or keyboard navigation alone.
        if (e.target instanceof HTMLInputElement && ['checkbox', 'range'].includes(e.target.type)) c.focus()
      }}
    >
      {c.editing && !c.entry?.image ? (
        <ProxyPanel c={c} />
      ) : c.work ? (
        <ProxyInspector c={c} />
      ) : detail ? (
        <SubjectPanel c={c} ids={subjects} />
      ) : (
        <>
          <div className="cx-row cx-head">
            <Layers />
            <strong>合成属性</strong>
            <button disabled={!o} onClick={() => native('object')}>
              变换
            </button>
            <button disabled={!o} onClick={() => native('data')}>
              {o?.light ? '灯光' : '数据'}
            </button>
          </div>
          {o && (ids.length > 0 || lights.length > 0) ? (
            <section inert={c.locked(o.id) && c.selected.length === 1}>
              {ids.length > 0 ? (
                <ObjectPanel c={c} workspace={workspace} ids={ids} />
              ) : o.light && lights.length === 1 ? (
                <Lamp c={c} o={o} />
              ) : (
                <LightGroup c={c} lights={lights} />
              )}
              {c.locked(o.id) && <p>物件已锁定，可在大纲解锁。</p>}
            </section>
          ) : (
            <section>
              <strong>{o?.name ?? '场景合成'}</strong>
              <p>选择图像、几何体或灯光可调整其合成属性。图像可共享来源，每个物件单独编辑。</p>
            </section>
          )}
          <section>
            <h4>
              <Sun />
              场景投影{' '}
              <button
                aria-label="还原阴影外观"
                onClick={() => c.modify({ strength: 0.82, tint: '#151725' }, '还原阴影外观')}
              >
                <RotateCcw />
              </button>
            </h4>
            <div className="cx-row">
              <Value
                label="浓度"
                value={Math.round(c.doc.strength * 100)}
                max={100}
                unit="%"
                onChange={(v) => c.modify({ strength: v / 100 }, '阴影浓度', 'strength')}
              />
              <input
                type="color"
                aria-label="阴影色调"
                value={c.doc.tint}
                onChange={(e) => c.modify({ tint: e.target.value }, '阴影色调', 'tint')}
              />
            </div>
            <div className="cx-row cx-equal">
              <button onClick={() => c.start('protect')}>
                <PenLine />
                保护旧影
              </button>
              <button onClick={() => c.show('shadows')}>检查阴影</button>
            </div>
            <label className="cx-select">
              背景来源
              <select
                value={c.doc.background}
                onChange={(e) =>
                  c.modify({ background: e.target.value === 'sky' ? 'sky' : 'plate' }, '切换背景')
                }
              >
                <option value="plate">2D 底图</option>
                <option value="sky">场景底色</option>
              </select>
            </label>
          </section>
        </>
      )}
    </div>
  )
}
