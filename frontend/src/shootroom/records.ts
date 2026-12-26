import { version } from '../shootbinding/version.ts'
import { finishedDetail, type Detail } from '../creative-canvas/editor/agentScene.ts'
import { read } from '../creative-canvas/editor/api.ts'
import type { AgentBlock } from '../creative-canvas/editor/agentBlocks.ts'
import { result } from './takes.ts'

// Normal turns use the editor's detail cache. Long results are stored
// separately from the text preview, including large groups of markers.
export async function roomRecord(block: AgentBlock): Promise<Detail> {
  const d = await finishedDetail(block)
  const hint = result(d)
  if (!hint.item_id || hint.read_tool !== 'read_run_result') return d
  const query = new URLSearchParams({ run: block.run_id, block: block.id })
  const detail = await read<{ result: string }>('/' + version + '/reference-choice?' + query)
  return { ...d, result: detail.result }
}
