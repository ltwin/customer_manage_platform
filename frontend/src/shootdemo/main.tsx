import { createRoot } from 'react-dom/client'
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import { establishSession, getAccessToken, restoreSession } from '../auth/session.ts'
import { ThemeProvider } from '../theme/ThemeProvider'
import '../index.css'
import '../v1-hardening.css'
import WorkspacePage from '../creative-canvas/editor/WorkspacePage.tsx'
import { Studio } from './App.tsx'
import { openProject } from './data.ts'

const root = createRoot(document.getElementById('root')!)
function status(message: string, retry = false) {
  root.render(
    <div
      style={{
        height: '100dvh',
        display: 'grid',
        placeItems: 'center',
        background: '#191c21',
        color: 'white',
      }}
    >
      <section>
        <h2>联合分镜预演　/　V8</h2>
        <p role="status">{message}</p>
        {retry && <button onClick={() => location.reload()}>重新打开</button>}
      </section>
    </div>,
  )
}
async function boot() {
  status('正在连接本机演示库…')
  await restoreSession()
  if (!getAccessToken())
    await establishSession(async () => {
      const r = await fetch('/api/v8/session', { method: 'POST', headers: { 'X-Shoot-Demo': 'v8' } })
      if (!r.ok) throw Error('演示账号暂不可用，请检查本机服务')
      return r.json()
    })
  status('正在打开画布与场景…')
  const id = location.hash.match(/^#\/creative\/canvases\/(cccv_[a-z0-9-]+)$/)?.[1] ?? (await openProject())
  const path = '/creative/canvases/' + id
  root.render(
    <ThemeProvider>
      <HashRouter>
        <Routes>
          <Route
            path="/creative/canvases/:canvasID"
            element={
              <Studio>
                <WorkspacePage />
              </Studio>
            }
          />
          <Route path="*" element={<Navigate replace to={path} />} />
        </Routes>
      </HashRouter>
    </ThemeProvider>,
  )
}
boot().catch((e) => {
  console.error(e)
  status(e.message || '打开失败', true)
})
