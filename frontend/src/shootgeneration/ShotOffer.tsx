import { useContext, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, ScanLine } from 'lucide-react'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { prepare, readProof, saveProof, type Frame, type Proof } from '../shootdirector/data.ts'
import { RoomContext } from '../shootroom/host.ts'
import { useWardrobe } from '../shootstudio/wardrobe.ts'
import { lightStatus } from '../shootstudio/light.ts'
import { GenerationCard, type OptionsProps } from './GenerationCard.tsx'
import { Photo } from './RoleDetails.tsx'
import {
  checkShot,
  assertProof,
  targetOn,
  loadFrame,
  proofTarget,
  sameShot,
  requestedLook,
  defaultLook,
} from './storyboard.ts'

export function ConfirmShot({ proof, ...options }: OptionsProps & { proof: Proof }) {
  const { node, offer } = options
  try {
    assertProof(node, proof, offer.shot)
  } catch (e) {
    return (
      <section className="sr-sheet sg-card">
        <small role="alert">{(e as Error).message}</small>
      </section>
    )
  }
  return (
    <GenerationCard
      {...options}
      fixedAspect={proof.aspect}
      inputLabels={['结构', lightStatus(proof.lighting).label, ...(proof.reference ? ['造型'] : [])]}
      check={checkShot}
    />
  )
}

export function ShotOffer(options: OptionsProps) {
  const { canvas, node: n, offer } = options
  const room = useContext(RoomContext)
  const [error, fail] = useState('')
  const [attempt, again] = useState(0)
  const [frame, select] = useState<Frame>()
  const [proof, set] = useState<Proof>()
  const [busy, save] = useState(false)
  const ownReceipt = useRef<Proof | undefined>(undefined)
  const [choice, choose] = useState<string>()
  const lock = useRef(false)
  const refKey = n.prompt?.references.map((r) => r.content_revision_id).join('/') ?? ''
  const target = offer.shot
  const source = canvas.nodes.find((x) => x.data.document_id === target?.document)
  const live = useRef({ canvas, n, target })
  live.current = { canvas, n, target }
  useEffect(() => {
    let active = true
    const { canvas: c, n: output, target: x } = live.current
    async function check() {
      if (!x || !sameShot(targetOn(output), x)) throw Error('无法确认这个草稿的分镜。')
      let stored = await readProof(c.id, output.id)
      if (!stored && refKey && !lock.current) {
        let pending: Proof | undefined
        try {
          pending = JSON.parse(sessionStorage.getItem('shoot16-proof/' + c.id + '/' + output.id) ?? 'null')
        } catch {
          /* Never infer receipts from an unrelated image. */
        }
        if (pending && sameShot(x, proofTarget(pending))) {
          assertProof(output, pending, x)
          await saveProof(c.id, pending)
          stored = await readProof(c.id, output.id)
        }
        if (!stored) throw Error('这份草稿已有其他输入，未覆盖。请在画布核对后重新读取。')
      }
      if (stored && !sameShot(x, proofTarget(stored))) throw Error('本稿已有不同的分镜来源。')
      const frame = await loadFrame(c, x)
      if (active) {
        select(frame)
        set(stored ?? ownReceipt.current)
      }
    }
    fail('')
    select(undefined)
    set(undefined)
    void check().catch((e: unknown) => {
      if (active) fail(e instanceof Error ? e.message : '请重新核对草稿。')
    })
    return () => {
      active = false
    }
  }, [canvas.id, n.id, source?.id, source?.data_revision, refKey, attempt])
  const wardrobe = useWardrobe(canvas, frame?.marker)
  const { choices, changed, restricted } = wardrobe
  const key =
    choice ??
    (target && requestedLook(canvas.id, target)) ??
    (restricted ? defaultLook(choices, changed) : '')
  const selected = choices.find((x) => x.key === key)
  const image =
    selected?.image ||
    canvas.nodes.find(
      (x) => !restricted && x.metadata.type_key === 'core.image' && x.data.content_revision_id === key,
    )?.data.content_revision_id ||
    undefined
  const missing = (!!key && !image) || (restricted && (!selected || wardrobe.missing))
  const accept = async (f: Frame, output: CanvasNode) => {
    if (lock.current || !output.prompt || missing) return
    lock.current = true
    save(true)
    fail('')
    try {
      const p = await prepare(canvas, f, output.prompt.text, image, selected?.pin, output)
      ownReceipt.current = p
      set(p)
      again((x) => x + 1)
      if (room.current?.host.canvas.id === canvas.id) room.current.host.refresh()
    } catch (e) {
      fail(e instanceof Error ? e.message : '固定预演图失败，请重试。')
    } finally {
      lock.current = false
      save(false)
    }
  }
  if (proof && refKey) return <ConfirmShot {...options} proof={proof} />
  return (
    <section className="sr-sheet sg-card" aria-label="固定分镜">
      <div className="sg-line sg-head">
        <ScanLine size={18} />
        <div>
          <strong>{frame?.marker.name ?? n.metadata.title}</strong>
          <small>{frame ? '分镜 v' + frame.doc.revision + ' · 结构与实时 GI' : '分镜渲染'}</small>
        </div>
        <button aria-label="查看画布草稿" onClick={() => room.current?.host.focus?.([n.id], true)}>
          <ArrowUpRight size={16} />
        </button>
      </div>
      {frame && (
        <>
          {changed && (
            <label className="sg-after">
              <input
                type="checkbox"
                checked={wardrobe.past}
                disabled={busy}
                onChange={(e) => {
                  choose('')
                  wardrobe.select(e.target.checked)
                }}
              />
              造型已变，沿用拍摄时的角色卡
            </label>
          )}
          {(choices.length > 0 || image || restricted) && (
            <div className="sg-line sg-cast">
              {image && <Photo id={image} label="造型参考" />}
              <select
                className="input"
                disabled={busy || wardrobe.loading}
                aria-label="出镜造型"
                value={key}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">{restricted ? '请选择出镜角色的造型' : '不加造型参考'}</option>
                {key && !selected && (
                  <option value={key}>{image ? '选定的画布参考' : '参考已更换，请重选'}</option>
                )}
                {choices.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          {wardrobe.missing && !wardrobe.loading && <small role="alert">请先恢复出镜角色的造型图。</small>}
          <div className="sg-foot">
            <small>先存入画布，不扣费</small>
            <button
              className="sg-go"
              disabled={busy || missing || wardrobe.loading}
              onClick={() => void accept(frame, n)}
            >
              {busy ? '正在固定…' : '固定预演图'}
            </button>
          </div>
        </>
      )}
      {error ? (
        <div role="alert">
          {error}
          <button onClick={() => again((x) => x + 1)}>重新读取</button>
        </div>
      ) : (
        !frame && <small>核对分镜来源…</small>
      )}
    </section>
  )
}
