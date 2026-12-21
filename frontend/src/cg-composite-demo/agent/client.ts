import { ApiError } from '../../api/transport.ts'
import { attachEditorAgent } from '../../creative-canvas/editor/api.ts'
import { forgetConsent } from '../../creative-canvas/editor/egressConsent.ts'
import type { Call, Receipt } from './host.ts'

export const demoAccount = 'acct_cg_demo'

export function editorClient(doc: string, onRevoke: () => void) {
  const session = crypto.randomUUID()
  const stream = (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    headers.set('Content-Type', 'application/json')
    headers.set('X-CG-Session', session)
    headers.set('X-CG-Document', doc)
    return fetch('/__cg-demo/assistant' + path, {
      ...init,
      headers,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    })
  }
  async function request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await stream(path, init)
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new ApiError(
        response.status,
        body?.error?.code ?? 'editor',
        body?.error?.message ?? '助手工作区不可用，请重新打开。',
        body?.error?.details,
      )
    }
    if (path === '/creative/egress-consent/revoke') onRevoke()
    if (response.status === 204) return undefined as T
    return response.json()
  }
  return {
    connect(signal: AbortSignal) {
      return request<{ canvasID: string }>('/session', { method: 'POST', signal, body: '{}' })
    },
    close() {
      void stream('/close', { method: 'POST', body: '{}', keepalive: true }).catch(() => undefined)
    },
    mount() {
      forgetConsent(demoAccount)
      const detach = attachEditorAgent({ account: demoAccount, stream, request })
      return () => {
        forgetConsent(demoAccount)
        detach()
      }
    },
    forget: (ids: string[]) => request<void>('/forget', { method: 'POST', body: JSON.stringify(ids) }),
    take: (signal: AbortSignal) => request<Call | undefined>('/take', { signal }),
    pending: (id: string, signal: AbortSignal) =>
      request<{ pending: boolean }>('/pending?id=' + encodeURIComponent(id), { signal }).then((r) => r.pending),
    reply: (id: string, receipt: Receipt, signal: AbortSignal) =>
      request<void>('/reply', { method: 'POST', body: JSON.stringify({ id, ...receipt }), signal }),
  }
}
export type Client = ReturnType<typeof editorClient>
