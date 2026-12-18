import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  ArrowUpRight,
  Folder,
  Home,
  Library,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  X,
} from 'lucide-react'
import { BrandWordmark } from '../../components/BrandLockup'
import { GlideScope } from '../../components/ui/GlideScope'
import { ThemeGlyph } from '../../theme/ThemeGlyph'
import { useTheme } from '../../theme/ThemeProvider'
import './sidebar.css'

export type SidebarView = 'none' | 'home' | 'projects' | 'library' | 'agents'

const storageKey = 'creative-side-collapsed'
const navItems = [
  { view: 'home', label: '首页', to: '/creative', icon: Home },
  { view: 'projects', label: '项目', to: '/creative/projects', icon: Folder },
  { view: 'library', label: '资产库', to: '/creative/library', icon: Library },
  { view: 'agents', label: '外部助手', to: '/creative/agents', icon: Plug },
] as const

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(storageKey) === '1'
  } catch {
    return false
  }
}

function writeCollapsed(value: boolean) {
  try {
    localStorage.setItem(storageKey, value ? '1' : '0')
  } catch {
    // 无痕窗口等情况下存不了，只影响下次打开时的默认状态
  }
}

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    notify => {
      const media = matchMedia(query)
      media.addEventListener('change', notify)
      return () => media.removeEventListener('change', notify)
    },
    () => matchMedia(query).matches,
  )
}

type Tip = { text: string; left: number; top: number }

export default function CreativeSidebarChrome({
  current,
  children,
  onPrivate,
  account,
}: {
  current: SidebarView
  children?: ReactNode
  onPrivate?: (path: string) => void
  account: (slot: 'creative-sidebar' | 'drawer', closeDrawer: () => void) => ReactNode
}) {
  const drawer = useRef<HTMLDialogElement>(null)
  const location = useLocation()
  useEffect(() => {
    drawer.current?.close()
  }, [location.key])

  const { theme, toggleTheme } = useTheme()
  const narrow = useMedia('(max-width: 1100px) and (min-width: 761px)')
  const phone = useMedia('(max-width: 760px)')
  const [preference, setPreference] = useState(readCollapsed)
  // 中等宽度自动折叠，手机上改成顶栏；这两种情况都不改动记下的偏好。
  const collapsed = !phone && (preference || narrow)
  const forced = narrow || phone
  const [tip, setTip] = useState<Tip | null>(null)

  // 折叠时名字藏起来了，悬停或聚焦时显示在图标右侧。提示层是 fixed，不会被侧栏裁掉。
  function showTip(target: EventTarget) {
    if (!collapsed || !(target instanceof Element)) return
    const anchor = target.closest<HTMLElement>('[data-tip]')
    if (!anchor?.dataset.tip) return
    const rect = anchor.getBoundingClientRect()
    const side = anchor.closest('.cs-side')?.getBoundingClientRect()
    setTip({
      text: anchor.dataset.tip,
      left: (side?.right ?? rect.right) + 8,
      top: rect.top + rect.height / 2,
    })
  }

  function hideTip(target: EventTarget, related: EventTarget | null) {
    const anchor = target instanceof Element ? target.closest('[data-tip]') : null
    if (anchor && related instanceof Node && anchor.contains(related)) return
    setTip(null)
  }

  const navigation = (
    <GlideScope className="cs-side-nav">
      {navItems.map(({ view, label, to, icon: Icon }) => (
        <Link
          key={view}
          to={onPrivate && view === 'home' ? '/' : to}
          data-glide=""
          data-tip={label}
          aria-current={current === view ? 'page' : undefined}
          onClick={event => {
            if (event.defaultPrevented) return
            drawer.current?.close()
            if (onPrivate) {
              event.preventDefault()
              if (view !== 'home') onPrivate(to)
            }
          }}
        >
          <Icon size={16} aria-hidden="true" />
          <span className="cs-side-text">{label}</span>
        </Link>
      ))}
    </GlideScope>
  )

  function footer(slot: 'creative-sidebar' | 'drawer') {
    const themeLabel = theme === 'dark' ? '切换浅色外观' : '切换深色外观'
    return (
      <div className="cs-side-foot">
        <Link
          className="cs-side-link cs-bridge-link"
          data-tip="CRM 经营台"
          to="/crm"
          onClick={event => {
            if (event.defaultPrevented) return
            drawer.current?.close()
            if (onPrivate) {
              event.preventDefault()
              onPrivate('/crm')
            }
          }}
        >
          <ArrowUpRight size={16} aria-hidden="true" />
          <span className="cs-side-text">CRM 经营台</span>
        </Link>
        <div className="cs-foot-row">
          <div className="cs-foot-account" data-tip={onPrivate ? undefined : '账号菜单'}>
            {account(slot, () => drawer.current?.close())}
          </div>
          <button
            className="cs-theme-btn"
            type="button"
            data-tip={themeLabel}
            aria-label={themeLabel}
            title={themeLabel}
            onClick={toggleTheme}
          >
            <ThemeGlyph theme={theme} size={16} />
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      <aside
        className={`cs-side${collapsed ? ' collapsed' : ''}${forced ? ' forced' : ''}`}
        aria-label="创意空间导航"
        onPointerOver={event => showTip(event.target)}
        onPointerOut={event => hideTip(event.target, event.relatedTarget)}
        onFocus={event => showTip(event.target)}
        onBlur={event => hideTip(event.target, event.relatedTarget)}
      >
        <div className="cs-side-top">
          <Link
            className="cs-side-brand"
            to={onPrivate ? '/' : '/creative'}
            aria-label="Eurika"
            data-tip="Eurika"
          >
            <img className="cs-side-mark" src="/brand/mark.svg" alt="" aria-hidden="true" />
            <BrandWordmark className="cs-side-text cs-side-wordmark" strokeWidth={13} />
          </Link>
          <button
            className="cs-side-toggle"
            type="button"
            aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
            aria-expanded={!collapsed}
            data-tip="展开侧栏"
            onClick={() => {
              writeCollapsed(!preference)
              setPreference(!preference)
              setTip(null)
            }}
          >
            {collapsed ? (
              <PanelLeftOpen size={16} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={16} aria-hidden="true" />
            )}
          </button>
        </div>

        {phone ? (
          <div className="cs-mobile-actions">
            <button
              type="button"
              className="cs-mobile-icon"
              aria-label={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
              onClick={toggleTheme}
            >
              <ThemeGlyph theme={theme} size={17} />
            </button>
            {onPrivate && (
              <button
                type="button"
                className="cs-mobile-login"
                onClick={() => onPrivate('/creative')}
              >
                登录
              </button>
            )}
            <button
              type="button"
              className="cs-mobile-icon"
              aria-label="展开导航"
              onClick={() => drawer.current?.showModal()}
            >
              <Menu size={19} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <>
            <div className="cs-side-body">
              {navigation}
              {children}
            </div>
            {footer('creative-sidebar')}
          </>
        )}
      </aside>

      {phone && (
        <dialog
          ref={drawer}
          className="cs-drawer"
          aria-label="创意空间导航"
          onClick={event => {
            if (event.target === drawer.current) drawer.current?.close()
          }}
        >
          <div className="cs-drawer-inner">
            <div className="cs-drawer-head">
              <Link
                className="cs-side-brand"
                to={onPrivate ? '/' : '/creative'}
                aria-label="Eurika"
                onClick={() => drawer.current?.close()}
              >
                <img className="cs-side-mark" src="/brand/mark.svg" alt="" aria-hidden="true" />
                <BrandWordmark className="cs-side-wordmark" strokeWidth={13} />
              </Link>
              <button
                type="button"
                className="cs-drawer-close"
                aria-label="收起导航"
                onClick={() => drawer.current?.close()}
              >
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="cs-side-body">
              {navigation}
              {children}
            </div>
            {footer('drawer')}
          </div>
        </dialog>
      )}

      {collapsed && tip && (
        <div
          className="cs-side-tip"
          role="tooltip"
          style={{ left: tip.left, top: tip.top }}
        >
          {tip.text}
        </div>
      )}
    </>
  )
}
