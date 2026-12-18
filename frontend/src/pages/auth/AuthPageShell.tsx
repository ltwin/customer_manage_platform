import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { BrandLockupStacked } from '../../components/BrandLockup'
import { ThemeGlyph } from '../../theme/ThemeGlyph'
import { useTheme } from '../../theme/ThemeProvider'

type AuthPageShellProps = {
  eyebrow: string
  title: string
  subtitle: string
  children: ReactNode
  footer?: ReactNode
  // pitch 替换左栏标题下的介绍与要点（授权外部助手时用）；legal 替换卡片底部的说明。
  pitch?: ReactNode
  legal?: ReactNode
}

export default function AuthPageShell({
  eyebrow,
  title,
  subtitle,
  children,
  footer,
  pitch,
  legal = '客户资料仅存于你的账号内，不做跨账号共享，可随时整包导出。',
}: AuthPageShellProps) {
  const { theme, toggleTheme } = useTheme()

  return (
    <div className="auth-shell">
      <aside className="auth-aside" data-od-id="auth-aside">
        <img className="auth-aside-photo" src="/marketing/hero-studio.jpg" alt="柔光影棚一角" />
        <div className="auth-aside-veil" />

        <Link className="auth-brand" to="/" data-od-id="brand-home">
          <BrandLockupStacked />
        </Link>

        <div className="auth-pitch" data-od-id="aside-pitch">
          <span className="auth-eyebrow">{eyebrow}</span>
          {pitch ?? (
            <>
              <h1>让想法成为画面</h1>
              <p>在创意空间整理参考素材，开启影像创作与作品统筹。</p>
            </>
          )}
        </div>
      </aside>

      <main className="auth-main" data-od-id="auth-main">
        <button
          type="button"
          className="auth-theme-btn"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
        >
          <ThemeGlyph theme={theme} size={16} />
        </button>

        <div className="auth-card">
          <header>
            <h2>{title}</h2>
            <p>{subtitle}</p>
          </header>
          {children}
          {footer}
          <p className="auth-legal">{legal}</p>
        </div>
      </main>
    </div>
  )
}
