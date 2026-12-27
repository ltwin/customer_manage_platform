// Individual local previews of run 3, in supplier order. No submit endpoint.
export const replay = [
  { group: 'A', aspect: '21:9', pixels: [3376, 1440], pick: 1 },
  { group: 'B', aspect: '2:3', pixels: [1361, 2044], pick: 3 },
  { group: 'C', aspect: '16:9', pixels: [2944, 1648], pick: 1 },
] as const
export const sampleURL = (name: string) => new URL('./examples/' + name + '.jpg', import.meta.url).href
export function replayResults<T extends { id: string; revision: number }>(rows: T[], fail = '') {
  if (rows.length !== replay.length) throw Error('历史回放需要三镜')
  const tasks = rows.map(({ id, revision }, i) => {
    const item = replay[i]
    return {
      id,
      revision,
      ...item,
      urls: id === fail ? [] : Array.from({ length: 4 }, (_, n) => sampleURL(item.group + (n + 1))),
    }
  })
  return [tasks[2], tasks[0], tasks[1]]
}
