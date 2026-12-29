// Test surface only. Uses the same job polling, approval and selection queue as the chat.
import { createRoot } from 'react-dom/client'
import { RoomContext, type Room } from '../src/shootroom/host.ts'
import { Questions } from '../src/shootroom/Questions.tsx'
import { Planner } from '../src/shootset/Planner.tsx'
import { currentAccount } from '../src/creative-canvas/editor/api.ts'
import { fetchCanvas } from '../src/shootexpo/data.ts'
import type { ResultProps } from '../src/creative-canvas/editor/documentExtension.ts'

export async function install(id: string, autoRefresh = false) {
  const canvas = await fetchCanvas(id)
  const node = document.createElement('div')
  node.id = 'recovery'
  node.style.cssText =
    'position:fixed;inset:0 0 0 auto;width:min(100vw,346px);z-index:3000;overflow:auto;padding:10px;box-sizing:border-box;background:#202327;color-scheme:dark;color:white'
  const root = createRoot(document.body.appendChild(node))
  const room = {
    host: {
      canvas,
      refresh: () => {
        if (autoRefresh) void refresh()
      },
    },
    follow: (text: string, skill: string, submit: boolean, _: unknown, conversation: string) => {
      node.dataset.answer = JSON.stringify({ text, skill, submit, conversation })
    },
  } as unknown as Room
  const props = {
    canvas,
    readOnly: false,
    latest: true,
    conversation: 'fixture-room',
    request: [{ type: 'skill_ref', skill: { skill_id: 'fixture-light' } }],
    blocks: [
      {
        id: 'fixture-card',
        run_id: 'fixture-run',
        payload: { tool_key: 'ask_user' },
        type: 'tool',
        state: 'succeeded',
      },
    ],
  } as ResultProps
  async function refresh() {
    room.host.canvas = await fetchCanvas(id)
    render()
  }
  function render() {
    root.render(
      <RoomContext.Provider value={{ current: room }}>
        <Questions {...props} />
        <Planner
          canvas={room.host.canvas}
          history
          storage={['shoot26', currentAccount(), id, props.conversation, 'direction', 'fixture-script'].join(
            '.',
          )}
          value={{ source: 'test', subject: '展厅', shots: [] }}
        />
      </RoomContext.Provider>,
    )
  }
  render()
  return refresh
}
