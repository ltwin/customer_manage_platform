import { useState } from 'react'
import { Eye, Layers, Plus, Sun, Trash2 } from 'lucide-react'
import { assignGroup, lampWeight } from './lightGroups.ts'
import { entryFor, isLit } from './document.ts'
import { setLamp } from './subject/tools.ts'
import { Adjust } from './subject/Controls.tsx'
import type { CompositionTools } from './useComposition.ts'
import './multilight.css'

export function Solo({ c, id, label }: { c: CompositionTools; id: string; label: string }) {
  const active = c.solo?.id === id
  return (
    <button
      className="ml-icon"
      title={active ? '恢复全部灯光' : '独看 · ' + label}
      aria-label={'独看 · ' + label}
      aria-pressed={active}
      onClick={() => c.inspectLight(active ? undefined : id, c.mode === 'lights')}
    >
      <Eye />
    </button>
  )
}

export function LampStrength({
  c,
  ids,
  lights,
  label,
}: {
  c: CompositionTools
  ids: string[]
  lights: string[]
  label: string
}) {
  const valid = ids.filter((id) => !c.locked(id))
  const values = valid.flatMap((id) =>
    lights.flatMap((light) => {
      const e = entryFor(c.doc, id)
      return isLit(e, light) ? [lampWeight(e, light)] : []
    }),
  )
  if (!values.length) return null
  const mixed = values.some((v) => v !== values[0])
  return (
    <label className="ml-weight">
      <span>贡献</span>
      <input
        type="range"
        aria-label={label + ' · 贡献强度'}
        min="0"
        max="400"
        value={Math.round(values[0] * 100)}
        onChange={(ev) => {
          const weight = +ev.target.value / 100
          c.patch(
            valid,
            (e) => lights.reduce((acc, l) => (isLit(acc, l) ? setLamp(acc, l, { weight }) : acc), e),
            '调整逐灯贡献',
            'lamps:' + JSON.stringify([ids, lights]),
          )
        }}
      />
      <output>{mixed ? '混合' : Math.round(values[0] * 100) + '%'}</output>
    </label>
  )
}
export function GroupControls({ c, ids }: { c: CompositionTools; ids: string[] }) {
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<string>()
  const [error, setError] = useState('')
  const groups = c.doc.groups ?? []
  const chosen = ids.filter((id) => !c.locked(id))
  const group = groups.find((g) => ids.every((id) => g.lights.includes(id)))
  const mixed = !group && groups.some((g) => ids.some((id) => g.lights.includes(id)))
  function assign(id: string, create = false) {
    try {
      const next = assignGroup(groups, chosen, id, create ? name : undefined)
      c.modify({ groups: next }, create ? '创建灯组' : id ? '加入灯组' : '移出灯组')
      setName('')
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const members = c.objects.filter((o) => group?.lights.includes(o.id))
  const groupLocked = members.some((o) => c.locked(o.id))
  const rename = group && renaming === group.id
  function submit() {
    if (!rename) return assign('group-' + crypto.randomUUID(), true)
    if (!name.trim() || groups.some((g) => g !== group && g.name === name.trim()))
      return setError('请填写不同的灯组名称')
    if (groupLocked) return setError('组内有锁定灯具')
    c.modify({ groups: groups.map((g) => (g === group ? { ...g, name: name.trim() } : g)) }, '重命名灯组')
    setRenaming(undefined)
    setName('')
    setError('')
  }
  const canSolo = group?.lights.some((id) => c.emitters.some((l) => l.id === id))
  return (
    <div className="ml-group">
      <div className="ml-row">
        <Layers />
        <strong>灯组</strong>
        {ids.length === 1 && c.emitters.some((l) => l.id === ids[0]) && (
          <Solo c={c} id={ids[0]} label={c.active!.name} />
        )}
        <select
          aria-label="灯组归属"
          disabled={!chosen.length}
          value={mixed ? 'mixed' : (group?.id ?? '')}
          onChange={(ev) => assign(ev.target.value)}
        >
          {mixed && (
            <option value="mixed" disabled>
              多个灯组
            </option>
          )}
          <option value="">不编组</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name} · {g.lights.length} 盏
            </option>
          ))}
        </select>
      </div>
      <div className="ml-row">
        <input
          type="text"
          placeholder={rename ? '灯组名称' : '新灯组名称'}
          aria-label={rename ? '修改灯组名称' : '新灯组名称'}
          value={name}
          maxLength={40}
          onChange={(ev) => setName(ev.target.value)}
          onKeyDown={(ev) => {
            ev.stopPropagation()
            if (ev.key === 'Escape') {
              setName('')
              setRenaming(undefined)
              setError('')
            }
            if (ev.key === 'Enter' && !ev.nativeEvent.isComposing && name.trim()) submit()
          }}
        />
        <button disabled={!chosen.length || !name.trim()} onClick={submit}>
          {rename ? (
            '保存名称'
          ) : (
            <>
              <Plus />
              新建组
            </>
          )}
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
      {group && (
        <>
          <div className="ml-row">
            <button
              className="ml-title"
              title={group.name + ' · 重命名'}
              aria-label="重命名灯组"
              disabled={groupLocked}
              onClick={() => {
                setError('')
                setName(rename ? '' : group.name)
                setRenaming(rename ? undefined : group.id)
              }}
            >
              {rename ? '取消' : group.name}
            </button>
            <button onClick={() => c.choose(members.map((o) => o.id))} disabled={!members.length}>
              选中整组
            </button>
            {canSolo && <Solo c={c} id={group.id} label={group.name} />}
            <button
              title="解散灯组并保留灯具"
              aria-label="解散灯组"
              disabled={groupLocked}
              onClick={() => c.modify({ groups: groups.filter((g) => g.id !== group.id) }, '解散灯组')}
            >
              <Trash2 />
            </button>
          </div>
          <div inert={groupLocked}>
            <Adjust
              label="灯组增益"
              value={group.gain}
              max={400}
              change={(gain) =>
                c.modify(
                  { groups: groups.map((g) => (g === group ? { ...g, gain } : g)) },
                  '灯组增益',
                  group.id,
                )
              }
            />
          </div>
          {groupLocked && <small>组内有锁定灯具，解锁后可调组增益。</small>}
          <small>
            {c.objects
              .filter((o) => group.lights.includes(o.id))
              .map((o) => o.name)
              .join(' · ')}
          </small>
        </>
      )}
    </div>
  )
}
export function GroupLinks({ c, ids }: { c: CompositionTools; ids: string[] }) {
  const groups = c.doc.groups?.filter((g) => g.lights.some((id) => c.emitters.some((l) => l.id === id)))
  if (!groups?.length) return null
  return (
    <details className="ml-groups">
      <summary>按组关联 · {groups.length}</summary>
      {groups.map((g) => {
        const lights = g.lights.filter((id) => c.emitters.some((l) => l.id === id))
        const states = ids.flatMap((id) => lights.map((l) => isLit(entryFor(c.doc, id), l)))
        const on = states.every(Boolean)
        const mixed = !on && states.some(Boolean)
        return (
          <div key={g.id} className="ml-link">
            <div className="ml-row">
              <Solo c={c} id={g.id} label={g.name} />
              <label className="cx-check">
                <input
                  type="checkbox"
                  aria-label={g.name + ' · 整组受光'}
                  ref={(el) => {
                    if (el) el.indeterminate = mixed
                  }}
                  checked={on}
                  onChange={() =>
                    c.patch(
                      ids,
                      (e) => lights.reduce((next, l) => setLamp(next, l, { lit: !on }), e),
                      '整组受光',
                    )
                  }
                />
                <span className="ml-title">
                  {g.name} · {lights.length} 盏
                </span>
              </label>
            </div>
            <LampStrength c={c} lights={lights} ids={ids} label={g.name + ' · 整组'} />
          </div>
        )
      })}
    </details>
  )
}

export function OutputScope({ c }: { c: CompositionTools }) {
  const target = c.target
  const plan = c.deliveryPlan
  const prior = c.link?.previous?.find((p) => p.key === c.link?.focusPass)
  const channel = c.channels.find((ch) => ch.id === target?.channelId)
  const layered = c.split === 'light' || c.split === 'group'
  const hasFocus =
    prior?.key.startsWith('illumination:') &&
    prior.channelId &&
    c.channels.some((ch) => ch.id === prior.channelId)
  return (
    <div className="ml-output">
      {c.onlyLights &&
        (layered ? (
          <>
            <strong>更新范围</strong>
            <label>
              光源
              <select
                aria-label="回传光源"
                value={target?.channelId ?? ''}
                onChange={(ev) =>
                  c.selectTarget(ev.target.value ? { channelId: ev.target.value } : undefined)
                }
              >
                <option value="">全部补光</option>
                {c.channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.grouped ? '灯组 · ' : ''}
                    {ch.name}
                  </option>
                ))}
              </select>
            </label>
            {channel && (
              <label>
                主体
                <select
                  aria-label="回传主体"
                  value={target?.objectId ?? ''}
                  onChange={(ev) =>
                    c.selectTarget({ channelId: channel.id, objectId: ev.target.value || undefined })
                  }
                >
                  <option value="">全部主体</option>
                  {c.objects
                    .filter((o) => c.doc.entries[o.id]?.image)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {prior && hasFocus && (
              <button
                onClick={() => c.selectTarget({ channelId: prior.channelId!, objectId: prior.objectId })}
              >
                仅更新「{prior.name}」
              </button>
            )}
          </>
        ) : (
          <small>选择按灯光或灯组拆分，可指定某盏灯和主体。</small>
        ))}
      {c.solo && <small>独看仅用于检查，不限制回传。</small>}
      {target && <small>这次单独回传所选补光。要一并更新关联的本体和阴影，请使用「联动」。</small>}
      {plan.replace.length > 0 && (
        <details>
          <summary>将隐藏旧版 · {plan.replace.length} 层</summary>
          {plan.replace.map((p) => (
            <small key={p.id}>
              {p.name}
              {p.edited ? ' · 有手修' : ''}
            </small>
          ))}
        </details>
      )}
      {plan.issue ? (
        <small role="alert">{plan.issue}</small>
      ) : (
        plan.edited.length > 0 && (
          <label className="cx-check">
            <input
              type="checkbox"
              checked={c.allowEdited}
              onChange={(ev) => c.setAllowEdited(ev.target.checked)}
            />
            保留并隐藏手修旧版，写入新版（{plan.edited.length} 层）
          </label>
        )
      )}
    </div>
  )
}
export function CheckLights({ c }: { c: CompositionTools }) {
  return (
    <div className="cx-row cx-equal ml-checks">
      <button
        aria-pressed={c.mode === 'lights'}
        onClick={() => c.inspectLight(c.solo?.id, c.mode !== 'lights')}
      >
        <Sun />
        仅看补光
      </button>
      <button disabled={!c.solo && c.mode !== 'lights'} onClick={() => c.inspectLight()}>
        恢复全部
      </button>
    </div>
  )
}
