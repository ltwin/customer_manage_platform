import { lensLabel, ratios, type Lens } from '../shootset/optics.ts'
export { ratios }
export type ShotResearch = {
  basis?: 'selected' | 'provided' | 'offline' | 'no_match' | 'skip'
  inspiration?: string
  pick_numbers?: number[]
  pick_revisions?: string[]
  selection_ids?: string[]
  sources?: {
    purpose: 'pose' | 'composition' | 'lighting' | 'location'
    run?: string
    block?: string
    host: string
    number: number
    use: string
  }[]
}
export type ShotDirection = Lens &
  ShotResearch & {
    id?: string
    method?: string
    camera?: string
    light?: string
    practical?: string
    post?: string
    projection?: string
    prompt?: string
    title: string
    story?: string
    mood: string
    framing: string
    aspect: string
    beat: string
  }
export type DirectionBrief = { source?: string; subject: string; shots: ShotDirection[] }
export function directionMessage(d: DirectionBrief, skip = false) {
  const field = (s: string, max: number) => {
    if (!s?.trim() || [...s].length > max || /[｜|<>\r\n\t]|@\[/.test(s))
      throw Error('请补齐各镜内容，去掉换行和竖线，并检查字数。')
    return s.trim()
  }
  if (!d.shots.length || d.shots.length > 8) throw Error('一组请保留 1 至 8 镜')
  return [
    '确认分镜方向，现在请执行白模试摆并给我看候选图 · ' + (skip ? '跳过审片' : '独立审片'),
    field(d.subject, 240),
    ...d.shots.map((s, i) => {
      if (!ratios.includes(s.aspect)) throw Error('请选择画幅')
      return [
        String(i + 1).padStart(2, '0'),
        s.story?.trim() ? field(s.story, 28) : '独立',
        field(s.title, 32),
        field(s.mood, 42),
        field(s.framing, 20),
        s.aspect,
        field(s.beat, 90),
        ...(lensLabel(s) ? [field(lensLabel(s), 48)] : []),
      ].join('｜')
    }),
  ].join('\n')
}
