export const ratios = ['2:3', '3:4', '4:5', '1:1', '3:2', '16:9', '9:16']
export type ShotDirection = {
  title: string
  story?: string
  mood: string
  framing: string
  aspect: string
  beat: string
}
export type DirectionBrief = { subject: string; shots: ShotDirection[] }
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
      ].join('｜')
    }),
  ].join('\n')
}
