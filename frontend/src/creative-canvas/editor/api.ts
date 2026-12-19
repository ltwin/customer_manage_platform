import type { components } from '../../api/schema'
import { request } from '../../api/transport.ts'
import { authorizedFetch, getAuthSnapshot } from '../../auth/session.ts'
import { invalidateReads } from './readCache.ts'

export type Canvas = components['schemas']['CreativeCanvasSnapshot']
export type CanvasNode = components['schemas']['CreativeCanvasNode']
export type Asset = components['schemas']['CreativeLibraryAsset']
export type Project = components['schemas']['CreativeProject']
export type Command = components['schemas']['CreativeCanvasCommandPayload']
export type ContentDraft = components['schemas']['CreativeContentDraft']
export type Content = components['schemas']['CreativeContentRevision']
export type Capabilities =
  components['schemas']['CreativeFoundationCapabilities']
export type Receipt = components['schemas']['CreativeOperationReceipt']
export type AssetPage = components['schemas']['CreativeAssetPage']
export type ProjectPage = components['schemas']['CreativeProjectPage']
export type Envelope = components['schemas']['CommandCreativeCanvasRequest']

// Standalone editors can host the same conversation API in a private session.
// Never route canvas documents, ordinary account traffic or uploads through it.
type AgentTransport = {
  account: string
  request: <T>(path: string, init: RequestInit) => Promise<T>
  stream: (path: string, init: RequestInit) => Promise<Response>
}
let localAgent: AgentTransport | undefined
export function attachEditorAgent(port: AgentTransport) {
  localAgent = port
  return () => {
    if (localAgent === port) localAgent = undefined
  }
}
function editorAgent(path: string) {
  return localAgent && currentAccount() === localAgent.account &&
    /^\/(agent\/|agent-runs\/|agent-tool-tasks\/|conversations\/|canvases\/[^/]+\/conversations|egress-consent)/.test(path)
    ? localAgent : undefined
}

// Queue identity includes the account; never send an old account's draft after login changes.
export function currentAccount(): string | null {
  const s = getAuthSnapshot()
  return s.status === 'authenticated' ? s.account.id : null
}
export function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const port = editorAgent(path)
  if (port) return port.request<T>('/creative' + path, { signal })
  const before = getAuthSnapshot()
  return request<T>(`/creative${path}`, {
    signal,
    cache: 'no-store',
  }).then((value) => {
    if (getAuthSnapshot().sessionEpoch !== before.sessionEpoch)
      throw new Error('登录会话已变化，请重新打开创作台')
    return value
  })
}
export function send<T = unknown>(
  account: string,
  path: string,
  body: string,
  operation: string,
  signal?: AbortSignal,
): Promise<T> {
  if (currentAccount() !== account)
    return Promise.reject(new Error('账号已变化，请重新登录原账号恢复草稿'))
  const port = editorAgent(path)
  if (port) return port.request<T>('/creative' + path, {
    method: 'POST', signal, headers: { 'Idempotency-Key': operation }, body,
  })
  const before = getAuthSnapshot()
  return request<T>(`/creative${path}`, {
    method: 'POST',
    signal,
    headers: { 'Idempotency-Key': operation },
    body,
  }).then((value) => {
    if (
      currentAccount() !== account ||
      getAuthSnapshot().sessionEpoch !== before.sessionEpoch
    )
      throw new Error('登录会话已变化；原操作仍需确认')
    invalidateReads()
    return value
  })
}
export type Group = components['schemas']['CreativeAssetGroup']
export type Tag = components['schemas']['CreativeLibraryTag']
export type Category = components['schemas']['CreativeTagCategory']
export type GroupPage = components['schemas']['CreativeGroupPage']
export type TagPage = components['schemas']['CreativeTagPage']
export type CategoryPage = components['schemas']['CreativeCategoryPage']
export type LibrarySettings = components['schemas']['CreativeLibrarySettings']
export type NewTag = components['schemas']['CreativeNewTag']
export type GraphAction = components['schemas']['CreativeGraphAction']
export type GraphRead = components['schemas']['CreativeGraphRead']
export type ChangeResult = components['schemas']['CreativeChangeResult']
export type CreativeDocument = components['schemas']['CreativeDocument']

export function connectCanvasEvents(id: string, signal: AbortSignal): Promise<Response> {
  return authorizedFetch(`/api/v1/creative/canvases/${encodeURIComponent(id)}/events`, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'text/event-stream' },
  })
}

// after is the last seq already held; the server replays what follows it.
export function connectRunEvents(
  id: string,
  after: string | undefined,
  signal: AbortSignal,
): Promise<Response> {
  const query = after ? `?after_seq=${encodeURIComponent(after)}` : ''
  const path = `/agent-runs/${encodeURIComponent(id)}/events${query}`
  const port = editorAgent(path)
  if (port) return port.stream('/creative' + path, { signal, headers: { Accept: 'text/event-stream' } })
  return authorizedFetch(
    `/api/v1/creative/agent-runs/${encodeURIComponent(id)}/events${query}`,
    { signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } },
  )
}
