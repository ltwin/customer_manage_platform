import { readFileSync } from 'node:fs'
// Replay anonymous ranks only. No provider responses or real media travel with the demo.
const study = JSON.parse(
  readFileSync(
    new URL(
      '../../.lti/features/2026-12-23-shoot-planning-collaboration/discovery/v30-evidence.json',
      import.meta.url,
    ),
  ),
)
export const sets = study.pinterest.groups.map(
  ({ group, query, silentflow, filtered, sameImageSameRank, boardLinksPerFirstPage }) => {
    const ranks = Array.from({ length: 40 }, (_, i) => i + 1)
    const row = (n, i, source = silentflow) => ({
      number: i + 1,
      image_id: group + n,
      post_id: group + n,
      width: 400,
      height: 600,
      title: '',
      board_only: !source.pinLinkRanks.includes(i + 1),
      ai: source.aiFlagRanks.includes(i + 1),
    })
    return {
      group,
      query,
      old: ranks
        .slice(0, sameImageSameRank)
        .map((n, i) => ({ ...row(n, i), board_only: n <= boardLinksPerFirstPage, ai: undefined })),
      batch: ranks.map((n, i) => row(n, i)),
      filtered: filtered.unfilteredRanksInOrder.map((n, i) => row(n, i, filtered)),
    }
  },
)
export const edge = {
  empty: [],
  missing: [{ ...sets[0].old[0], missing_source: true, board_only: false }],
  expired: [{ ...sets[1].old[0], title: '预览过期' }],
  video: { isVideo: true },
}
