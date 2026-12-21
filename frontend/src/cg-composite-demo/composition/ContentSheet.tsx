import { useState } from 'react'
import { Paintbrush, Copy, Unlink2, Layers } from 'lucide-react'
import type { ImageLayer } from '../../creative-image/api.ts'
import { Sheet } from '../ReferenceTray.tsx'
import { editLabels, type EditAction, type EditPrompt } from './layerNodes.ts'

export function ContentSheet({
  layer,
  kind,
  automatic,
  canHide,
  remembered,
  disabled,
  close,
  apply,
}: {
  layer: ImageLayer
  kind: EditPrompt
  automatic: boolean
  canHide: boolean
  remembered: boolean
  disabled: boolean
  close: () => void
  apply: (action: EditAction | 'reissue', option: boolean) => void
}) {
  const [confirm, setConfirm] = useState(kind === 'rasterize')
  const [remember, setRemember] = useState(remembered)
  const [hide, setHide] = useState(layer.visible && canHide)
  const reissue = kind === 'reissue'
  const title = reissue ? editLabels.reissue : confirm ? '原地栅格化？' : '编辑 3D 渲染图层'
  return (
    <Sheet title={title} close={close}>
      <div className="lk-content">
        <strong title={layer.name}>{layer.name}</strong>
        {reissue ? (
          <>
            <p>
              {automatic
                ? '按当前场景重新计算这一通道。新图层会关联场景，这一层的手绘和蒙版保留在原处。'
                : '这是单件渲染的像素快照。回场景选择物件后，用「渲染为图层」另存一份。'}
            </p>
            {automatic && layer.visible && !canHide && (
              <p>原层已锁定或用作剪贴基底，将保留显示。请检查叠加效果。</p>
            )}
            {automatic && layer.visible && canHide && (
              <label>
                <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
                隐藏原像素层，避免重复叠加
              </label>
            )}
          </>
        ) : confirm ? (
          <p>
            转换后会切断此层与 3D
            场景的关联。当前像素、蒙版和图层设置会保留。之后更新场景不会覆盖此层，仍可另存新渲染。
          </p>
        ) : (
          <>
            <p>
              这层像素由场景生成。可以直接调整位置、蒙版和混合设置。
              {kind === 'paint'
                ? '选好绘画层后，请重新落笔。'
                : '要修改已有像素，请先栅格化，再执行刚才的操作。'}
            </p>
            {kind === 'paint' && (
              <>
                <button className="lk-preferred" disabled={disabled} onClick={() => apply('paint', remember)}>
                  <Paintbrush />
                  {editLabels.paint}
                  <small aria-hidden="true">保留渲染关联</small>
                </button>
                <button disabled={disabled} onClick={() => apply('clip', remember)}>
                  <Layers />
                  {editLabels.clip}
                  <small aria-hidden="true">限制在基底范围内</small>
                </button>
                <label>
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                  本次会话中，画笔落在渲染层时沿用所选的新建方式
                </label>
              </>
            )}
            <button disabled={disabled} onClick={() => apply('copy', false)}>
              <Copy />
              {editLabels.copy}
              <small aria-hidden="true">保留原渲染层</small>
            </button>
            <button disabled={disabled} onClick={() => setConfirm(true)}>
              <Unlink2 />
              {editLabels.rasterize}…<small aria-hidden="true">切断此层关联</small>
            </button>
          </>
        )}
        <div className="lk-foot">
          <button onClick={close}>取消</button>
          {confirm && (
            <button className="vf-primary" disabled={disabled} onClick={() => apply('rasterize', false)}>
              切断关联并栅格化
            </button>
          )}
          {reissue && (
            <button className="vf-primary" disabled={disabled} onClick={() => apply('reissue', hide)}>
              {automatic ? '渲染到新图层' : '回到 3D 场景'}
            </button>
          )}
        </div>
      </div>
    </Sheet>
  )
}
