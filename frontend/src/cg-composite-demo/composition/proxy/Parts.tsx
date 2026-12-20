import { useRef, useState } from 'react'
import { Download, FileInput } from 'lucide-react'
import type { CompositionTools } from '../useComposition.ts'
import { exportPart } from './repair.ts'
import { reason } from '../../agent/args.ts'

export function Exchange({ c, index }: { c: CompositionTools; index: number }) {
  const [error, report] = useState('')
  const [busy, working] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const e = c.entry!,
    part = e.subject!.rig!.parts[index],
    id = c.active!.id
  async function save() {
    working(true)
    report('')
    try {
      const file = await exportPart(part, e.image!)
      const url = URL.createObjectURL(file)
      const a = document.createElement('a')
      a.download = part.asset.label.replace(/\.glb$/i, '') + '-修形.glb'
      a.href = url
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      report(reason(err))
    } finally {
      working(false)
    }
  }
  return (
    <details className="px-block">
      <summary>外部精修 · 部件 {index + 1}</summary>
      <small>
        导出当前部件的形状与局部变形。裁片中心为原点，短边为 1，Y
        向上。请保持原点、比例和裁片范围。回装先试看，原部件存为停用版本。
      </small>
      <div className="cx-row cx-equal">
        <button disabled={busy} onClick={() => void save()}>
          <Download />
          导出修形
        </button>
        <button disabled={busy || part.locked} onClick={() => input.current?.click()}>
          <FileInput />
          回装 GLB
        </button>
      </div>
      <input
        ref={input}
        hidden
        type="file"
        accept=".glb,model/gltf-binary"
        aria-label="回装修形 GLB"
        onChange={(ev) => {
          const file = ev.target.files?.[0]
          ev.target.value = ''
          if (file)
            void c.proxies!.execute(id, e, { file, returnPart: index }).catch((err) => report(reason(err)))
        }}
      />
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
