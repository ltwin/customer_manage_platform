import { Image, Film } from 'lucide-react'
import type { CanvasNode } from '../creative-canvas/editor/api.ts'
import { CharacterImage } from '../creative-canvas/assets/CharacterFields.tsx'
import { useGenerationCatalog } from '../creative-canvas/editor/generationCatalog.ts'
import { generationSummary } from '../creative-canvas/editor/generation.ts'

export function DraftPreview({ node }: { node: CanvasNode }) {
  const { catalog } = useGenerationCatalog()
  const p = node.prompt!
  const icon = node.metadata.type_key === 'core.video' ? <Film size={16} /> : <Image size={16} />
  const m = catalog?.models.find((x) => x.key === p.model_key)
  const refs = p.references
    .flatMap((r) => (r.content_revision_id ? [r.content_revision_id] : []))
    .slice(0, 3)
  return (
    <div className="sg-preview" aria-label="生成草稿">
      <div className="sg-preview-inner">
        <div className="sg-preview-label">
          {icon}
          {refs.length ? '参考素材 · ' + p.references.length : '提示词草稿'}
        </div>
        {!!refs.length && (
          <div className="sg-preview-photos">
            {refs.map((id, i) => (
              <CharacterImage id={id} key={id + '-' + i} label={'参考 ' + (i + 1)} />
            ))}
          </div>
        )}
        <p>{p.text}</p>
        <div className="sg-preview-foot">
          {m?.label ?? p.model_key}
          <small>{m ? generationSummary(m.parameters, p.parameters) : ''}</small>
        </div>
      </div>
    </div>
  )
}
