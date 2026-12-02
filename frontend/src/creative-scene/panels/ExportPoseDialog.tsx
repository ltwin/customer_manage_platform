import { useState } from 'react'
import { DarkroomSelect } from '../components/DarkroomSelect.tsx'
import { builtinPoseCategories } from '../pose/builtin.ts'
import { formatBuiltinPoseJSON, type PoseSnapshot } from '../pose/library.ts'
import { PoseDialog } from './PoseDialog.tsx'

export function ExportPoseDialog({ pose, title, onClose }: { pose: PoseSnapshot; title: string; onClose(): void }) {
  const [id, setID] = useState('new_pose@1')
  const [label, setLabel] = useState(title.slice(0, 80))
  const [category, setCategory] = useState(builtinPoseCategories[0]?.id ?? 'stand')
  const [author, setAuthor] = useState('')
  const [license, setLicense] = useState('')
  const [status, setStatus] = useState('')
  let json = ''
  let validation = ''
  try {
    json = formatBuiltinPoseJSON(pose, { id, label, category, source: { author, license } })
  } catch (err) { validation = err instanceof Error ? err.message : '无法导出姿态' }

  return <PoseDialog title="导出为内置姿态 JSON" onClose={onClose}>
    <div className="cc-pose-export">
      <div className="cc-pose-export-fields">
        <label className="cc-pose-form-field">内置 ID<input data-autofocus value={id} onChange={(e) => setID(e.target.value)} /></label>
        <label className="cc-pose-form-field">名称<input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} /></label>
        <div className="cc-pose-form-field">品类<DarkroomSelect ariaLabel="内置品类" value={category} options={builtinPoseCategories.map(({ id, label }) => ({ value: id, label }))} onChange={setCategory} /></div>
        <label className="cc-pose-form-field">作者<input value={author} onChange={(e) => setAuthor(e.target.value)} /></label>
        <label className="cc-pose-form-field">许可<input value={license} onChange={(e) => setLicense(e.target.value)} /></label>
      </div>
      <textarea className="cc-pose-json" aria-label="JSON 预览" spellCheck={false} readOnly value={json} placeholder={validation} rows={10} />
      <small role="status">{status || validation}</small>
      <footer>
        <button type="button" className="btn" disabled={!json} onClick={() => {
          if (!navigator.clipboard) return setStatus('无法访问剪贴板，可下载 JSON')
          void navigator.clipboard.writeText(json).then(() => setStatus('已复制 JSON'), () => setStatus('无法访问剪贴板，可下载 JSON'))
        }}>复制 JSON</button>
        <button type="button" className="btn btn-primary" disabled={!json} onClick={() => {
          const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
          const link = document.createElement('a')
          link.href = url
          link.download = `${id.replace('@', '_')}.json`
          link.click()
          window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        }}>下载 JSON</button>
      </footer>
    </div>
  </PoseDialog>
}
