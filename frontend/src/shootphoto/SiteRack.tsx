import { shotStudio } from '../shootbinding/version.ts'
import { useState } from 'react'
import { Eye, EyeOff, RotateCw, Trash2 } from 'lucide-react'
import { Choice } from '../shootpose/Choice.tsx'
import { useServices, useStudio } from './session.ts'
import { Place } from './ResourceRack.tsx'
import { useAssets } from './audition.ts'
import { dimensions, sites, type SiteID, type SiteChoice, isGroup, removableSet } from './sites.ts'
import { turnObject } from './spatial.ts'
import { subtree } from '../creative-scene/state/apply.ts'
import type { SceneObject } from '../creative-scene/api.ts'

// The miniature is an index into the six rooms. The large audition uses the
// same editable geometry and the actual current camera as the final placement.
function Elevation({ id }: { id: SiteID }) {
  const stage = id.startsWith('studio')
  const ratio = id === 'studio_small' ? 0.74 : id === 'studio_medium' ? 0.89 : 1
  return (
    <svg aria-hidden="true" className="ph-site-icon" viewBox="0 0 120 72" fill="none">
      <ellipse cx="60" cy="60" rx="47" ry="7" fill="#15161a" opacity=".7" />
      {stage ? (
        <g transform={'translate(60 62) scale(' + ratio + ') translate(-60 -62)'}>
          <path fill="#8f9bab" d="M10 47V12L52 3L110 19V54L65 69Z" />
          <path fill="#d4dbe4" d="M52 3L110 19V43Q110 51 100 54L65 66L13 47L42 40Q52 38 52 30Z" />
          <path fill="#bac6d4" d="M46 36L107 50L65 66L13 47Z" />
          <path fill="#aab5c2" d="M10 47L10 12L52 3L52 31Q52 37 43 40Z" />
          <path fill="#657385" d="M110 19L65 31V67L110 54Z" opacity=".44" />
          <path d="M10 12L52 3L110 19L65 31" stroke="#eff4fc" strokeWidth="1.2" />
          <path d="M18 50L59 64M65 66L105 53" stroke="#f3c587" strokeWidth="2" />
        </g>
      ) : (
        <>
          <path d="M9 62L46 34H74L111 62Z" fill="#747e8c" />
          <path d="M30 62L53 35M90 62L67 35" stroke="#b6c0cf" />
          {id === 'glass' ? (
            <g stroke="#e2edf9">
              <path d="M12 9L90 16V43L12 61Z" fill="#83abc4" />
              {[12, 29, 44, 57, 69, 80, 90].map((x) => (
                <path key={x} d={'M' + x + ' ' + (8 + x * 0.085) + 'V' + (64 - x * 0.23)} />
              ))}
              <path d="M12 23L90 25M12 41L90 34M12 52L90 40" />
              <path fill="#abb5c6" d="M92 8H103V61H92Z" />
            </g>
          ) : (
            [3, 2, 1, 0].map((i) => (
              <g key={i} transform={'translate(60 31) scale(' + Math.pow(0.68, i) + ') translate(-60 -31)'}>
                {id === 'hall' ? (
                  <>
                    <path fill="#7e8ca0" d="M5 7H115V13H5Z" />
                    {[17, 93].map((x) => (
                      <g key={x}>
                        <rect fill="#c3cddd" x={x} y="10" width="10" height="50" rx="2" />
                        <rect fill="#808ca1" x={x + 6} y="10" width="4" height="50" rx="2" />
                      </g>
                    ))}
                  </>
                ) : (
                  <>
                    <path fill="#ced5de" d="M7 19L36 22V51L7 60ZM113 19L84 22V51L113 60Z" />
                    <path stroke="#c9924d" strokeWidth="4" d="M7 20L36 23M84 23L113 20" />
                    <path fill="#98a8bc" d="M10 42L29 39V52L10 57ZM110 42L91 39V52L110 57Z" />
                  </>
                )}
              </g>
            ))
          )}
        </>
      )}
      <g transform="translate(57 45)" fill="#ffbd69" stroke="#8d5725" strokeWidth=".5">
        <ellipse rx="4" ry="1.5" />
        <circle cy="-15" r="2.2" />
        <path d="M-2.8 -12H2.8L1.5 0H-1.5Z" />
      </g>
    </svg>
  )
}
export function SiteRack() {
  const { b, scene, focus } = useStudio()
  const canLocate = scene.objects.some((o) => o.id === focus.id)
  const a = useAssets()
  const existing = b.doc.scene.objects.filter((o) => isGroup(o) && !removableSet(b.doc.scene.objects, o.id))
  const [settings, change] = useState<Omit<SiteChoice, 'kind' | 'id'>>({
    anchor: canLocate ? 'actor' : 'origin',
    environment: false,
    lights: false,
  })
  function set(patch: Partial<typeof settings>) {
    const next = { ...settings, ...patch }
    change(next)
    if (a.trial?.asset.kind === 'site') a.preview({ ...a.trial.asset, ...next }, a.trial.name, focus.id)
  }
  return (
    <>
      <div className="ph-small-options ph-sources ph-room">
        {existing.length > 0 ? (
          <Choice
            name="布景方式"
            value={settings.replace ?? ''}
            change={(replace) => set({ replace, anchor: replace ? 'same' : canLocate ? 'actor' : 'origin' })}
            options={[
              { value: '', label: '新增场地' },
              ...existing.map((o, i) => ({
                value: o.id,
                label: '替换 ' + (i + 1) + ' · ' + o.name.replace(/^场地 · /, ''),
              })),
            ]}
          />
        ) : (
          <strong>新增场地</strong>
        )}
        <Choice
          name="场地定位"
          value={settings.anchor}
          change={(anchor) => set({ anchor })}
          options={[
            ...(settings.replace ? [{ value: 'same' as const, label: '沿用原位置' }] : []),
            { value: 'actor', label: '对齐当前人物', disabled: !canLocate },
            { value: 'origin', label: '世界原点' },
          ]}
        />
        <div className="ph-line">
          <label title="影棚关闭世界照明，展馆使用冷色环境光">
            <input
              type="checkbox"
              checked={settings.environment}
              onChange={(e) => set({ environment: e.target.checked })}
            />
            推荐环境
          </label>
          <label title="增设主光与轮廓光，不关闭原灯">
            <input
              type="checkbox"
              checked={settings.lights}
              onChange={(e) => set({ lights: e.target.checked })}
            />
            双灯
          </label>
        </div>
      </div>
      <div className="ph-rack ph-sites">
        {sites.map(([id, name, hint]) => (
          <Place key={id} title={name} detail={dimensions(id, hint)} item={{ kind: 'site', id, ...settings }}>
            <Elevation id={id} />
          </Place>
        ))}
      </div>
    </>
  )
}
export function SetTools({ object: o }: { object: SceneObject }) {
  const { b, message } = useStudio()
  const services = useServices()
  const [confirm, ask] = useState(false)
  if (!services) return null
  const group = subtree(b.doc.scene.objects, [o.id])
  const issue = removableSet(b.doc.scene.objects, o.id, b.doc.scene)
  const edit = (value: Partial<Pick<SceneObject, 'transform' | 'visible'>>, label: string) =>
    services.write({
      ops: [{ op: 'update_objects', updates: [{ object_id: o.id, ...value }] }],
      label,
      id: o.id,
      tab: 'prop',
    })
  return (
    <section className="ph-site-tools">
      <div className="ph-line">
        <strong>组合 · {group.size - 1} 件</strong>
        <span className="ph-fill" />
        <small>{shotStudio ? '当前现场' : '整场共享'}</small>
      </div>
      <div className="ph-line ph-more">
        <button
          disabled={o.locked}
          onClick={() => edit({ visible: !o.visible }, o.visible ? '隐藏组合' : '显示组合')}
        >
          {o.visible ? <EyeOff /> : <Eye />}
          {o.visible ? '隐藏' : '显示'}
        </button>
        <button
          disabled={o.locked || !o.visible}
          onClick={() => edit({ transform: turnObject(o, 90).transform }, '旋转组合')}
        >
          <RotateCw />转 90°
        </button>
      </div>
      <div className="ph-site-position">
        {['X', 'Y', 'Z'].map((axis, i) => (
          <label key={axis}>
            {axis} (m)
            <input
              type="number"
              step={0.1}
              disabled={o.locked}
              aria-label={'组合位置 ' + axis}
              defaultValue={+o.transform.position[i].toFixed(3)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.currentTarget.value = String(o.transform.position[i])
                  e.currentTarget.blur()
                }
              }}
              onBlur={(e) => {
                const n = e.target.valueAsNumber
                if (!Number.isFinite(n) || Math.abs(n - o.transform.position[i]) <= 0.0005) {
                  e.target.value = String(+o.transform.position[i].toFixed(3))
                  return
                }
                const position = [...o.transform.position]
                position[i] = n
                edit({ transform: { ...o.transform, position } }, '移动组合')
              }}
            />
          </label>
        ))}
      </div>
      <button
        className="pr-full"
        onClick={() => {
          const issue = services.library?.saveAssembly([o.id])
          if (issue) message(issue)
        }}
      >
        存为组合资产
      </button>
      {confirm ? (
        <>
          <p>移除整组 {group.size - 1} 件，{shotStudio?'仅修改当前现场':'影响该场景所有分镜'}。</p>
          <div className="ph-more">
            <button onClick={() => ask(false)}>取消</button>
            <button
              disabled={!!issue}
              onClick={() =>
                services.write({ ops: [{ op: 'remove_objects', object_ids: [o.id] }], label: '移除组合' })
              }
            >
              确认移除
            </button>
          </div>
        </>
      ) : (
        <button className="pr-full" onClick={() => (issue ? message(issue) : ask(true))}>
          <Trash2 />
          移除组合
        </button>
      )}
    </section>
  )
}
