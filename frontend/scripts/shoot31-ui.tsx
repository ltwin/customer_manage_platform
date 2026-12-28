// Mounted only inside the Playwright harness, with the real demo's logged-in API client.
import { createRoot } from 'react-dom/client'
import { Inspiration } from '../src/inspiration/Inspiration.tsx'
import { collect } from '../src/shootsearch/picker.ts'
export function topics(canvas: string) {
  const plan = ['服装轮廓', '材质', '配色'].map((label, i) => ({ label, id: 'g' + i }))
  const channels = Array.from({ length: 10 }, (_, i) => ({
    query: 'study ' + i,
    platform: i === 0 ? 'xiaohongshu' : 'pinterest',
    groups: [plan[i % 3].id],
    purpose: '检查轮廓 ' + i,
    id: String(i),
  }))
  const pages = channels.slice(0, 3).map((ch, i) => ({
    ...ch,
    search_id: 'study_' + i,
    run: 'demo',
    block: 'block',
    items: [{ title: '参考' + i, image_id: 'p' + i, post_id: 'p' + i, number: 1 }],
  }))
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  root.render(
    <Inspiration
      canvas={canvas}
      close={() => root.unmount()}
      plan={plan}
      channels={channels}
      pages={pages}
      initial={collect(pages, [], [])}
      record="topics-fixture"
    />,
  )
}

import { Manual } from '../src/shootset/Manual.tsx'
import { IntentBoard } from '../src/shootset/IntentBoard.tsx'
import { ChoiceCard } from '../src/shootset/ChoiceCard.tsx'
import { receipt } from '../src/shootset/intent.ts'
export function board(mode: 'free' | 'story' | 'prop' | 'manual') {
  const host = document.body.appendChild(document.createElement('div'))
  host.style.cssText =
    'position:fixed;z-index:1000000;top:0;right:0;bottom:0;width:min(100vw,420px);background:#1f2226;color:white;color-scheme:dark;overflow:auto;padding:12px;box-sizing:border-box'
  host.id = 'test-board'
  const root = createRoot(host)
  if (mode === 'manual') {
    root.render(<Manual canvas="test-framing" />)
    return
  }
  if (mode === 'prop') {
    root.render(
      <ChoiceCard
        storage="prop"
        question={{
          kind: 'choice',
          title: '现场道具',
          options: ['有实物', '后期添加', '不使用'],
          rows: [{ id: 'item', label: '剑' }],
        }}
        submit={(values, _, note) => {
          host.dataset.sent = values.join() + note
        }}
      />,
    )
    return
  }
  const story = mode === 'story'
  const rows = ['察觉', '蓄力', '释放', '收束'].map((v, i) => ({
    id: 's' + (i + 1),
    label: story ? v : String(i + 1),
    action: story ? '右手持剑定格' : '',
    mood: story ? '坚定' : '',
    size_hint: story ? '全身' : '',
    suggest: 'CG 半合成',
  }))
  root.render(
    <IntentBoard
      question={{
        mode,
        kind: 'production',
        title: '逐镜预填',
        options: ['实拍', 'CG 半合成', 'CG 全合成'],
        rows,
      }}
      storage={'test' + mode}
      online={false}
      submit={(b) => {
        host.dataset.sent = receipt(b, 'ccrn_test')
      }}
    />,
  )
}

export function galleryFixture(canvas: string, query: string) {
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const plan = ['大景', '前手', '持剑', '侧身', '近景'].map((label, i) => ({
    id: 's' + i,
    label: '0' + (i + 1) + ' ' + label,
  }))
  root.render(
    <Inspiration
      record="gallery-fixture"
      plan={plan}
      shots={plan}
      canvas={canvas}
      channels={[{ platform: 'xiaohongshu', query, groups: plan.map((x) => x.id) }]}
      close={() => root.unmount()}
    />,
  )
}

import { RoomContext, type Room } from '../src/shootroom/host.ts'
import { Ask } from '../src/shootdirector/studioTools.ts'
import { Choices, type Loaded } from '../src/shootstudio/Auditions.tsx'
import { Camera, type CameraRequest } from '../src/shootcamera/Camera.tsx'
import { fetchCanvas } from '../src/shootexpo/data.ts'
import { useState } from 'react'
export async function choicesFixture(canvas: string, data: Loaded, ref: string) {
  const board = await fetchCanvas(canvas)
  const parent = document.body.appendChild(document.createElement('div'))
  parent.style.cssText =
    'position:fixed;inset:0 0 0 auto;z-index:500;width:370px;background:#222;color:white;overflow:auto'
  const root = createRoot(parent)
  function View() {
    const [request, set] = useState<CameraRequest>()
    const room = {
      host: { canvas: board, setAgent: () => {}, refresh: () => {} },
      camera: set,
    } as unknown as Room
    return (
      <RoomContext.Provider value={{ current: room }}>
        <Ask.Provider
          value={(text, _, skill) => {
            document.body.dataset.job = skill + ' ' + text
          }}
        >
          {request ? (
            <Camera
              request={request}
              host={room.host}
              preventReplace={{ current: false }}
              collect={() => {}}
              close={() => {}}
            />
          ) : (
            <Choices data={data} imageRefs={[ref]} readOnly={false} />
          )}
        </Ask.Provider>
      </RoomContext.Provider>
    )
  }
  root.render(<View />)
}

import { Planner } from '../src/shootset/Planner.tsx'
import { currentAccount } from '../src/creative-canvas/editor/api.ts'
export async function scriptFixture(canvas: string) {
  const board = await fetchCanvas(canvas)
  const parent = document.body.appendChild(document.createElement('div'))
  parent.id = 'script-fixture'
  parent.style.cssText =
    'position:fixed;inset:0 0 0 auto;z-index:500;width:min(338px,98vw);background:#222;color:white;color-scheme:dark;overflow:auto'
  const key = 'fixture.' + currentAccount() + '.' + canvas
  const room = {
    host: { canvas: board, refresh: () => {} },
    follow: (text: string, skill: string, submit: boolean) => {
      parent.dataset.job = JSON.stringify({ text, skill, submit })
    },
  } as unknown as Room
  const root = createRoot(parent)
  const shots = ['越过断桥', '抬手', '持剑', '侧身', '近景'].map((title, i) => ({
    id: 's' + i,
    title,
    viewpoint: '低机位',
    prompt: i === 1 ? 'A dancer leaps above a bright city.' : 'A still figure beneath an open arch.',
    beat: '重心移到左脚，保持肩线，目光转回镜头。',
    framing: '全身',
    mood: '战斗',
    aspect: ['21:9', '16:9', '2:3', '3:2', '4:5'][i],
    method: '实拍',
  }))
  localStorage.setItem(
    key,
    JSON.stringify({
      stage: 'pick',
      rows: shots.map((s) => ({ ...s, pictures: [], revision: 1 })),
      subject: '展馆',
    }),
  )
  root.render(
    <RoomContext.Provider value={{ current: room }}>
      <Planner value={{ source: 'test', subject: '展馆', shots }} storage={key} />
    </RoomContext.Provider>,
  )
}

import { fromProposal, type SetDraft } from '../src/shootset/group.ts'
import { restoreSession } from '../src/shootset/materials.ts'
import { Script } from '../src/shootset/Script.tsx'
export async function reviewFixture(canvas: string, record?: SetDraft) {
  const g =
    record ??
    (await restoreSession(
      canvas,
      fromProposal({
        subject: '近卫阿米娅 · 漫展场照 · 历史初稿回放',
        shots: ['冲破封锁', '持剑戒备', '回望'].map((title, i) => ({
          id: 's' + i,
          title,
          beat: ['侧向跨步，剑锋延伸至留白', '前后脚承重，手臂与腰线错开', '肩线微斜，目光转向镜头'][i],
          framing: ['大景全身', '全身', '半身'][i],
          method: ['CG 全合成', 'CG 半合成', '实拍'][i],
          aspect: ['21:9', '2:3', '16:9'][i],
          mood: '坚定',
        })),
      }),
    ))
  const board = await fetchCanvas(canvas)
  const parent = document.body.appendChild(document.createElement('div'))
  parent.id = 'draft-fixture'
  parent.style.cssText =
    'position:fixed;inset:0 0 0 auto;z-index:500;width:340px;background:#222;color:white;color-scheme:dark;overflow:auto'
  const room = {
    host: {
      canvas: board,
      refresh: () => {},
      open: () => {
        parent.dataset.done = 'yes'
      },
    },
    follow: (text: string, skill: string, submit: boolean, refs: typeof board.nodes) => {
      parent.dataset.job = JSON.stringify({ text, skill, submit, count: refs.length })
    },
  } as unknown as Room
  function Test() {
    const [current, update] = useState(g)
    return (
      <RoomContext.Provider value={{ current: room }}>
        <Script
          g={current}
          update={(next) => {
            update(next)
            parent.dataset.saved = JSON.stringify(next)
          }}
          storage="test"
          edit={() => {}}
        />
      </RoomContext.Provider>
    )
  }
  createRoot(parent).render(<Test />)
  return g
}
