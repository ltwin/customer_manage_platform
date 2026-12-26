import { StyledCards } from '../creative-canvas/assets/cardContext.ts'
import { createRoot } from 'react-dom/client'
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import { establishSession, getAccessToken, restoreSession } from '../auth/session.ts'
import { ThemeProvider } from '../theme/ThemeProvider'
import '../index.css'
import '../v1-hardening.css'
import '../creative-canvas/home/sidebar.css'
import WorkspacePage from '../creative-canvas/editor/WorkspacePage.tsx'
import { Studio } from '../shootdirector/App.tsx'
import { create, fetchCanvas, projectList } from '../shootexpo/data.ts'
import { ApiError } from '../api/transport.ts'
import { demoURL } from '../shootdemo/entry.ts'
import { recent } from '../shootpose/bridge.ts'
import { Rehearsal } from '../shootpose/Desk.tsx'
import { Collect, Rehearse, Save } from '../shootpose/Save.tsx'
import { Adopt } from '../shootpose/Adopt.tsx'
import { Catalog } from '../shootpose/Catalog.tsx'
import { badge, version, bindingDemo, productionDemo, roomDemo } from '../shootbinding/version.ts'
import './ui/tokens.css'
import './ui/ui.css'
import './plan.css'
import '../shootbinding/style.css'
import PlanApp from './App.tsx'

const tools = { Collect, Adopt, SceneAction: Save, Rehearse }
const root = createRoot(document.getElementById('root')!)
function status(msg: string, retry = false) {
  root.render(
    <div className="pr pr-loading">
      <strong>拍摄策划 · {badge}</strong>
      <span role="status">{msg}</span>
      {retry && (
        <button className="pr-action" onClick={() => location.reload()}>
          重试
        </button>
      )}
    </div>,
  )
}
async function boot() {
  // The general workspace dev server can also serve this HTML. Never reuse
  // its session or write a demo project there, even when already signed in.
  const entry = demoURL(version)
  if (location.origin + location.pathname !== entry) {
    location.replace(entry + location.search + location.hash)
    return
  }
  status('正在连接本机演示库…')
  await restoreSession()
  if (!getAccessToken())
    await establishSession(async () => {
      const r = await fetch('/api/' + version + '/session', {
        method: 'POST',
        headers: { 'X-Shoot-Demo': version },
      })
      if (!r.ok) throw Error('无法连接 ' + badge + ' 本地演示库，请检查服务')
      return r.json()
    })
  const list = await projectList()
  const requested = location.hash.match(/^#\/creative\/canvases\/(cccv_[a-z0-9-]+)(?:[/?]|$)/)?.[1]
  if (requested && !list.some((p) => p.default_canvas_id === requested)) {
    // A valid deep link may be outside the first page of projects. Check
    // the canvas itself before offering to leave an old version's bookmark.
    try {
      await fetchCanvas(requested)
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 404) throw err
      root.render(
        <div className="pr pr-loading">
          <section className="pr-missing">
            <strong>{badge} 中找不到这张画布</strong>
            <p>各版演示的项目分别保存。请核对原项目的版本，或返回本版继续策划。</p>
            <a className="pr-key" href={entry}>
              进入 {badge} 拍摄策划
            </a>
          </section>
        </div>,
      )
      return
    }
  }
  if (bindingDemo) (await import('../shootbinding/setup.ts')).install()
  const home = productionDemo ? '我的第一组分镜' : bindingDemo ? '漫展场照 · 持剑分镜' : '漫展场照 · 试镜'
  const id =
    requested ??
    list.find((p) => p.default_canvas_id === recent())?.default_canvas_id ??
    list.find((p) => p.name === home)?.default_canvas_id ??
    (await create(home))
  localStorage.setItem('director.recent', id)
  root.render(
    <ThemeProvider>
      <StyledCards.Provider value={roomDemo}>
        <HashRouter>
          <Routes>
            <Route path="/creative/canvases/:canvasID/rehearse" element={<Rehearsal />}>
              <Route path="assets" element={<Catalog home={id} />} />
            </Route>
            <Route
              path="/creative/canvases/:canvasID/canvas"
              element={
                <Studio tools={tools}>
                  <WorkspacePage />
                </Studio>
              }
            />
            <Route path="/creative/canvases/:canvasID" element={<PlanApp />} />
            <Route path="/creative/assets" element={<Catalog home={id} />} />
            <Route path="/creative/library" element={<Catalog home={id} />} />
            <Route path="*" element={<Navigate replace to={'/creative/canvases/' + id} />} />
          </Routes>
        </HashRouter>
      </StyledCards.Provider>
    </ThemeProvider>,
  )
}
boot().catch((e) => status(e.message, true))
