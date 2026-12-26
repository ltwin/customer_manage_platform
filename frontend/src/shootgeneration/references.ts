import { shownRun, useAgentRuns } from '../creative-canvas/editor/agentRuns.ts'
import { completed, result } from '../shootroom/takes.ts'
import { roomRecord } from '../shootroom/records.ts'

// Legacy offers can span two runs. Give the assistant handles for a fresh
// look at the old candidates, never a URL or an inferred user selection.
export async function priorOutfitResearch(turn?: string) {
  const state = useAgentRuns.getState()
  const conversation = turn && shownRun(state, turn)?.run.conversation_id
  if (!conversation) return ''
  const previews = Object.keys(state.runs)
    .flatMap((id) => {
      const v = shownRun(state, id)
      return v && !v.outdated && v.run.conversation_id === conversation
        ? completed(v.blocks, ['preview_web_images'])
        : []
    })
    .slice(-12)
  const looked = await Promise.allSettled(previews.map(async (b) => result(await roomRecord(b))))
  const seen = new Map<string, Set<number>>()
  for (const record of looked) {
    if (record.status !== 'fulfilled') continue
    const item = record.value
    if (item.purpose && item.purpose !== 'character') continue
    const run = typeof item.search_run === 'string' ? shownRun(state, item.search_run) : undefined
    const source =
      run &&
      run.run.conversation_id === conversation &&
      completed(run.blocks, ['search_images']).find((b) => b.id === item.search_block)
    if (!source) continue
    const search = (
      await roomRecord(source)
        .then(result)
        .catch(() => undefined)
    )?.search_id
    if (typeof search !== 'string' || !/^ccst_[a-f0-9-]+$/.test(search) || !Array.isArray(item.cells))
      continue
    const numbers = seen.get(search) ?? new Set<number>()
    for (const v of item.cells)
      if (v?.available === true && Number.isInteger(v.number) && v.number >= 1 && v.number <= 10)
        numbers.add(v.number)
    if (numbers.size) seen.set(search, numbers)
  }
  if (!seen.size) return ''
  return (
    '可复看本对话的候选（仅供核对，不代表已选择）。用 preview_web_images 按 character 复看，不重复检索。\n' +
    [...seen]
      .slice(-6)
      .map(([id, nums]) => 'search_id ' + id + '，numbers [' + [...nums].slice(0, 6).join(',') + ']')
      .join('\n')
  )
}
