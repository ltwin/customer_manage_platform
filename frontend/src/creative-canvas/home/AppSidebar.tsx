import { GlideScope } from '../../components/ui/GlideScope'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import AccountMenu from '../../account/AccountMenu'
import CreativeSidebarChrome, { type SidebarView } from './CreativeSidebarChrome'
import type * as api from '../editor/api.ts'
import {
  cachedCoverMedia,
  cachedRecentProjects,
  canvasPath,
  coverMedia,
  firstImage,
  projectState,
  readRecentProjects,
  recentLimit,
  type ProjectState,
} from './projectList.ts'

export type { SidebarView } from './CreativeSidebarChrome'

function useOwnRecent(enabled: boolean, refresh: number): api.Project[] {
  const [items, setItems] = useState(cachedRecentProjects)
  useEffect(() => {
    if (!enabled) return
    let controller = new AbortController()
    const load = () => {
      controller.abort()
      controller = new AbortController()
      readRecentProjects(controller.signal)
        .then((page) => setItems(page.items))
        .catch(() => {})
    }
    const visible = () => {
      if (document.visibilityState === 'visible') load()
    }
    load()
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [enabled, refresh])
  return items
}

export default function AppSidebar({
  current,
  recent,
  refresh = 0,
}: {
  current: SidebarView
  // 页面改动了项目（改名、归档、恢复）后加一，侧栏随之重读。
  refresh?: number
  // 首页与「继续创作」共用同一次请求，传进来；不传时侧栏自己读。
  recent?: api.Project[]
}) {
  const own = useOwnRecent(recent === undefined, refresh)
  const projects = (recent ?? own).slice(0, recentLimit)
  return (
    <CreativeSidebarChrome current={current} account={(slot) => <AccountMenu slot={slot} />}>
      {/* 最近打开排在导航后面：导航加条目时它整体下移，放不下就在自己的区域里滚动 */}
      <section className="cs-side-recent">
        <div className="cs-side-label">
          <span className="cs-side-text">最近打开</span>
        </div>
        <GlideScope role="navigation" aria-label="最近打开的项目">
          {projects.map((project) => (
            <Link
              key={project.id}
              to={canvasPath(project)}
              data-tip={project.name} data-glide
            >
              <RecentThumb
                revision={firstImage(project)}
                state={projectState(project)}
              />
              <span className="cs-side-text">{project.name}</span>
            </Link>
          ))}
        </GlideScope>
      </section>
    </CreativeSidebarChrome>
  )
}
function RecentThumb({
  revision,
  state,
}: {
  revision: string | undefined
  state: ProjectState
}) {
  const [image, setImage] = useState(() => {
    const ticket = revision ? cachedCoverMedia(revision) : undefined
    return revision && ticket ? { revision, url: ticket.url } : undefined
  })
  useEffect(() => {
    if (!revision) return
    let active = true
    coverMedia(revision)
      .then((ticket) => {
        if (active) setImage({ revision, url: ticket.url })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [revision])
  return (
    <span className="cs-side-thumb">
      {image && image.revision === revision && (
        <img src={image.url} alt="" draggable={false} />
      )}
      {state && (
        <i
          className={`cs-side-dot ${state}`}
          role="img"
          aria-label={state === 'wait' ? '等你确认' : '运行中'}
        />
      )}
    </span>
  )
}
