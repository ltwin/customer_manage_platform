import { Suspense } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { useAccountCenter } from './AccountCenterContext'
import { resolveAccountBackTarget } from '../routing/routes'
import { SegmentedNavigation } from '../components/ui/SegmentedControl'
import './account-center.css'

const nav = [
	{ to: '/account', label: '总览', end: true },
	{ to: '/account/profile', label: '账号资料', end: false },
	{ to: '/account/security', label: '隐私与安全', end: false },
	{ to: '/account/settings', label: '系统设置', end: false },
]

export default function AccountCenterLayout() {
	const location = useLocation()
	const { origin } = useAccountCenter()

	return (
		<div className="account-center">
			<header className="topbar">
				<div>
					<Link to={resolveAccountBackTarget(origin)}>← 返回{origin.app === 'crm' ? 'CRM 经营台' : '创意空间'}</Link>
					<h1>账号中心</h1>
					<p className="sub">资料、隐私与安全、系统设置</p>
				</div>
			</header>
			<nav className="account-center-nav" aria-label="账号中心">
				<SegmentedNavigation path={location.pathname}>
				{nav.map((item) => (
					<NavLink
						key={item.to}
						to={item.to}
						end={item.end}
						className={({ isActive }) => (isActive ? 'account-center-nav-link active' : 'account-center-nav-link')}
					>
						{item.label}
					</NavLink>
				))}
				</SegmentedNavigation>
			</nav>
			<div className="account-center-body">
				<Suspense key={location.pathname} fallback={<p role="status">正在打开账号页面…</p>}>
					<Outlet />
				</Suspense>
			</div>
		</div>
	)
}
