import { useState } from 'react'
import { Box, Link2, Unlink, Plus } from 'lucide-react'
import type { CompositionTools } from '../useComposition.ts'
import { appliesToImage, entryFor } from '../document.ts'
import { solids, type Solid } from './repair.ts'

export function Reference({ c }: { c: CompositionTools }) {
  const owner = c.active!,
    e = c.entry!
  const [chosen, choose] = useState('')
  const choices = c.objects.filter(
    (o) =>
      o.id !== owner.id &&
      o.visible &&
      appliesToImage(o) &&
      !c.locked(o.id) &&
      !c.doc.entries[o.id]?.image &&
      !c.doc.entries[o.id]?.proxyFor &&
      !c.objects.some((p) => c.doc.entries[p.id]?.proxyFor === o.id) &&
      o.primitive?.builtin !== 'ground@1',
  )
  const mode = e.subject?.proxyMode ?? 'linked'
  const selected = choices.find((o) => o.id === chosen)
  const linked = c.linked
  return (
    <div className="px-block px-references">
      {e.subject?.shape && mode === 'volume' && (
        <button onClick={c.addFitted}>
          <Box />
          编辑拟合体积
        </button>
      )}
      {c.links.map((o) => {
        const entry = entryFor(c.doc, o.id)
        return (
          <div key={o.id} className="cx-row">
            <button
              aria-pressed={linked?.id === o.id}
              onClick={() => {
                c.chooseLink(o.id)
                c.inspect('guides')
              }}
            >
              <Link2 />
              {o.name}
            </button>
            {!entry.fittedProxy && (
              <button aria-label={'解除引用 ' + o.name} onClick={() => c.unlinkReference(o.id)}>
                <Unlink />
              </button>
            )}
          </div>
        )
      })}
      {linked && (
        <small>
          {c.locked(linked.id)
            ? '引用物件已锁定'
            : !linked.visible
              ? '物件已隐藏'
              : mode !== (c.doc.entries[linked.id].fittedProxy ? 'volume' : 'linked')
                ? '当前投影来源未使用此部件'
                : 'G / R / S 直接调整场景物件'}
          {!e.flags.cast ? ' · 主体投影已关闭' : ''}
        </small>
      )}
      <details>
        <summary>引用已有物件投影</summary>
        {choices.length ? (
          <>
            <label className="cx-select">
              物件
              <select
                aria-label="场景代理来源"
                value={selected?.id ?? ''}
                onChange={(ev) => choose(ev.target.value)}
              >
                <option value="">选择场景模型</option>
                {choices.map((o) => (
                  <option value={o.id} key={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
            <small>
              保留来源物件的层级与动画，切换为仅投影。解除时恢复原有入镜、遮挡和投影设置。
              {!e.flags.cast ? '主体投影目前关闭。' : ''}
            </small>
            <button
              className="cx-wide"
              disabled={!selected}
              onClick={() => {
                c.bindReference(chosen)
                choose('')
              }}
            >
              绑定并切换投影来源
            </button>
          </>
        ) : (
          <small>没有可引用的独立模型。可在物体模式添加或导入，已绑定的物件请先解除引用。</small>
        )}
      </details>
    </div>
  )
}
export function ProxyPanel({ c }: { c: CompositionTools }) {
  return (
    <>
      <div className="sx-head">
        <strong>
          <Box /> {c.active?.name} · 投影代理
        </strong>
        <button onClick={c.exitProxy}>退出代理</button>
      </div>
      <section className="sx-body px-mesh">
        <small>用简化形体替代原模型的投影。添加的部件跟随主体，引用的模型保留原层级。</small>
        <label className="cx-check">
          <input
            type="checkbox"
            checked={c.entry!.flags.cast}
            onChange={() =>
              c.patch(
                [c.active!.id],
                (e) => ({ ...e, flags: { ...e.flags, cast: !e.flags.cast } }),
                '切换主体投影',
              )
            }
          />
          向外投影
        </label>
        <div className="px-solids">
          {(Object.keys(solids) as Solid[])
            .filter((k) => k !== 'cone')
            .map((k) => (
              <button key={k} onClick={() => c.addSolid(k)}>
                <Plus />
                {solids[k]}
              </button>
            ))}
        </div>
        <Reference c={c} />
      </section>
    </>
  )
}
