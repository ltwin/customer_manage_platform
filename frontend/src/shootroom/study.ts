import { inspectionOf, type Inspection } from '../shootgeneration/artDirection.ts'
import { parseSketch, type Sketch } from '../shootvisual/visual.ts'
import { parseCheck, type Review } from '../shootgeneration/review.ts'
import { fromOffer, type Offer } from '../shootgeneration/parameters.ts'
import type { Asset, CanvasNode } from '../creative-canvas/editor/api.ts'
import { styleNames, type Character, type CharacterStyle } from '../creative-canvas/assets/character.ts'
import { result, type RecordDetail } from './takes.ts'

export type StudyRecord = RecordDetail & { run: string; block: string }
export type Source = { title: string; url: string; read: boolean }
export type Candidate = {
  title: string
  image: string
  url: string
  number: number
  size: string
  pick: boolean
}
export type Batch = { block: string; run: string; hits: Candidate[] }
export type Research = {
  inspection?: Inspection
  resume?: boolean
  after?: 'idea' | 'compose'
  question?: string
  referenceIds?: string[]
  selection?: string
  noMatch?: string
  turnaround?: string
  originalCard?: string
  reuse?: { asset: string; revision: string }
  referenceUses?: Record<string, string>
  referenceURLs?: Record<string, string>
  webInputs?: Record<string, string>
  selectionInputs?: string[]
  directions?: string[]
  cardNode?: string
  turn?: string
  name: string
  variant: string
  ip: string
  facts: string
  appearance: string
  performance: string
  missing: string
  style: CharacterStyle
  sources: Source[]
  batches: Batch[]
  imported: string[]
  attempted: boolean
  failed: boolean
}
export function emptyStudy(): Research {
  return {
    name: '',
    ip: '',
    variant: '',
    facts: '',
    appearance: '',
    performance: '',
    missing: '',
    style: 'unclassified',
    sources: [],
    batches: [],
    imported: [],
    attempted: false,
    failed: false,
  }
}
const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const rows = (v: unknown) => (Array.isArray(v) ? v.map(record) : [])
export function linkTo(value: unknown) {
  try {
    const u = new URL(text(value))
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.href.length > 2048)
      return ''
    return u.href
  } catch {
    return ''
  }
}
export function studyFrom(records: StudyRecord[]) {
  const sketches: Sketch[] = []
  const out = emptyStudy()
  let offer: Offer | undefined
  let check: Review | undefined
  const sources = new Map<string, Source>()
  const nodes = new Set<string>()
  const importedPages: Record<string, string> = {}
  const choices = new Map<string, Record<string, unknown>[]>()
  const webInputs: Record<string, string> = {}
  const imports = new Map<string, string[]>()
  const source = (raw: unknown, title: unknown, read: boolean) => {
    const url = linkTo(raw)
    if (!url) return
    const old = sources.get(url)
    sources.set(url, {
      title: text(title) || old?.title || new URL(url).hostname,
      url,
      read: read || !!old?.read,
    })
  }
  for (const { tool, detail, run, block } of records) {
    const obj = result(detail)
    const args = record(detail.arguments)
    if (tool === 'present_visual') {
      const v = parseSketch(obj)
      if (v) sketches.push(v)
    } else if (tool === 'review_generation') {
      check = parseCheck(obj) ?? check
    } else if (tool === 'propose_generation') {
      offer = fromOffer(obj, run, block) ?? offer
    } else if (tool === 'edit_canvas') {
      const added = record(obj.created)
      for (const a of rows(args.actions)) {
        const value = text(added[text(a.key)]) || (a.type === 'set_content' ? text(a.node_id) : '')
        if (value) nodes.add(value)
      }
      for (const id of Object.values(added)) if (text(id)) nodes.add(text(id))
    } else if (tool === 'search_web') {
      out.attempted = true
      for (const hit of rows(obj.results)) source(hit.url, hit.title, false)
      if (!Array.isArray(obj.results)) out.failed = true
    } else if (tool === 'read_webpage') {
      out.attempted = true
      if (obj.success === true && (text(obj.markdown) || obj.has_body === true))
        source(args.url || obj.url, obj.title, true)
      else out.failed = true
    } else if (tool === 'search_images') {
      out.attempted = true
      const hits = rows(obj.items).flatMap((hit, i) => {
        const image = linkTo(hit.image_url)
        const url = linkTo(hit.page_url)
        if (!image) return []
        const size =
          Number(hit.width) > 0 && Number(hit.height) > 0
            ? String(Number(hit.width)) + ' × ' + Number(hit.height)
            : ''
        return [
          { title: text(hit.title) || new URL(image).hostname, image, url, number: i + 1, size, pick: false },
        ]
      })
      if (!Array.isArray(obj.items)) out.failed = true
      if (hits.length) out.batches.push({ run, block, hits })
    } else if (tool === 'select_references' && obj.purpose === 'character') {
      choices.set(text(obj.selection_id), rows(obj.items))
    } else if (tool === 'import_web_images') {
      if (text(args.selection_id))
        imports.set(
          text(args.selection_id),
          rows(obj.items).map((x) => (x.status === 'imported' ? text(x.content_revision_id) : '')),
        )
      for (const [i, x] of rows(obj.items).entries())
        if (x.status === 'imported' && text(x.content_revision_id)) {
          out.imported.push(text(x.content_revision_id))
          const picked = choices.get(text(args.selection_id))?.[i]
          if (picked?.block && Number.isInteger(picked.number))
            webInputs[text(picked.block) + '/' + String(picked.number)] = text(x.content_revision_id)
          else
            for (const batch of out.batches) {
              const link = linkTo(x.image_url)
              const hit = batch.hits.find(
                (h) => h.image === link || h.image.split('?image_process=')[0] === link,
              )
              if (hit) webInputs[batch.block + '/' + hit.number] = text(x.content_revision_id)
            }
          const page = linkTo(x.page_url)
          if (page) importedPages[text(x.content_revision_id)] = page
        }
    } else if (tool === 'propose_character' && text(obj.name) && !offer?.art) {
      for (const k of ['name', 'variant', 'ip', 'facts', 'appearance', 'performance', 'missing'] as const)
        out[k] = text(obj[k])
      out.turn = run
      out.inspection = inspectionOf(record(obj.inspection))
      out.selection = text(obj.selection_id) || undefined
      out.noMatch = text(obj.no_match) || undefined
      out.selectionInputs = imports.get(out.selection ?? '')
      // A corrected proposal replaces earlier sources in the same turn.
      out.referenceIds = undefined
      out.referenceUses = undefined
      out.question = undefined
      out.turnaround = undefined
      out.originalCard = undefined
      out.reuse = undefined
      if (obj.after_confirm === 'compose') out.resume = true
      if (obj.after_confirm === 'idea' || obj.after_confirm === 'compose') out.after = obj.after_confirm
      if (text(obj.question)) out.question = text(obj.question)
      if (Array.isArray(obj.references)) out.referenceIds = obj.references.map(text).filter(Boolean)
      if (Array.isArray(obj.uses) && out.referenceIds?.length === obj.uses.length) {
        const labels = obj.uses.map(text)
        out.referenceUses = Object.fromEntries(out.referenceIds.map((id, i) => [id, labels[i]]))
      }
      if (text(obj.turnaround)) out.turnaround = text(obj.turnaround)
      if (text(obj.base_revision)) out.originalCard = text(obj.base_revision)
      if (text(obj.asset_id) && text(obj.asset_revision))
        out.reuse = { asset: text(obj.asset_id), revision: text(obj.asset_revision) }
      const style = text(obj.style)
      if (Object.hasOwn(styleNames, style)) out.style = style as CharacterStyle
      const picks = obj.picks
      if (Array.isArray(picks))
        for (const hit of out.batches.at(-1)?.hits ?? []) hit.pick = picks.includes(hit.number)
    }
  }
  if (Object.keys(webInputs).length) out.webInputs = webInputs
  if (Object.keys(importedPages).length) out.referenceURLs = importedPages
  out.sources = Array.from(sources.values()).sort((a, b) => Number(b.read) - Number(a.read))
  return {
    ...(sketches.length ? { sketches } : {}),
    ...(offer ? { offer } : {}),
    ...(check ? { check } : {}),
    research: out.name || out.attempted || out.imported.length ? out : undefined,
    nodes: [...nodes],
  }
}

export const roleTitle = (r: Research) => [r.ip, r.name, r.variant].filter(Boolean).join(' · ')
export const researchBrief = (r: Research) =>
  [
    roleTitle(r),
    r.facts && '资料要点　' + r.facts,
    r.appearance && '造型　' + r.appearance,
    r.performance && '本次演绎　' + r.performance,
    r.missing && '待核　' + r.missing,
  ]
    .filter(Boolean)
    .join('\n')

export function suggestedCard(r: Research, urls: string[] = []): Character {
  return {
    name: r.name,
    variant: r.variant,
    // A model can mix the shooter's on-site constraints into its description.
    // Only the sentences explicitly chosen in the editor belong on the card.
    appearance: '',
    views: [],
    sources: [],
    ip: r.ip ? { name: r.ip } : undefined,
    view_style: r.style === 'unclassified' ? undefined : r.style,
    source_urls: [...new Set([...urls, ...r.sources.filter((x) => x.read).map((x) => x.url)])]
      .map(linkTo)
      .filter(Boolean)
      .slice(0, 10),
  }
}
export function canvasImages(nodes: CanvasNode[]) {
  const images = new Map<string, { id: string; title: string }>()
  for (const node of nodes)
    if (node.content?.kind === 'image' && node.data.content_revision_id) {
      const id = node.data.content_revision_id
      images.set(id, { id, title: node.metadata.title || '画布参考图' })
    }
  return [...images.values()]
}

const normal = (s?: string) => s?.normalize('NFKC').trim().toLowerCase() ?? ''
export function sameOutfit(r: Research, card: Asset['character']) {
  if (!card || !r.name || !r.variant) return false
  return (
    [card.name, ...(card.aliases ?? [])].some((name) => normal(name) === normal(r.name)) &&
    normal(card.variant) === normal(r.variant) &&
    normal(card.ip?.name) === normal(r.ip)
  )
}
