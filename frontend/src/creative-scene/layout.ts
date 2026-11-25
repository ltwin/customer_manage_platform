export type WidthTier = 'wide' | 'medium' | 'narrow'
export type DrawerKind = 'code' | 'history' | null
export type CompetingPanel = 'agent' | 'drawer' | 'left'

export const MIN_VIEWPORT_WIDTH = 520
export const TINY_SCREEN_MAX = 620
export const WIDE_DEFAULT_VIEWPORT_MIN = 688
export const AGENT_WIDTH: Record<WidthTier, number> = { wide: 392, medium: 368, narrow: 360 }
export const DRAWER_WIDTH = { code: 360, history: 280 } as const
export const TPANEL_WIDTH: Record<WidthTier, number> = { wide: 40, medium: 36, narrow: 0 }
export const LEFT_WIDTH_DEFAULT = 312
export const LEFT_WIDTH_MIN = 260
export const LEFT_WIDTH_MAX = 440
export const LEFT_WIDTH_MEDIUM_COMPACT = 256
export const LEFT_WIDTH_NARROW = 280
export const OUTLINER_RATIO_DEFAULT = 0.36
export const OUTLINER_RATIO_MIN = 0.18
export const OUTLINER_RATIO_MAX = 0.68
export const BOTTOM_HEIGHT_DEFAULT = 248
export const BOTTOM_HEIGHT_MIN = 150
export const BOTTOM_HEIGHT_MAX = 440
export const LAYOUT_STORAGE_KEY = 'creative-scene-layout:v1'

export type WorkspaceLayoutInput = {
  windowWidth: number
  toolbarWant: boolean
  sidebarWant: boolean
  leftWidthWant: number
  agentWant: boolean
  drawerKind: DrawerKind
  lastOpened?: CompetingPanel
  panelOrder?: readonly CompetingPanel[]
}

export type WorkspaceLayout = {
  tier: WidthTier
  agentWidth: number
  tpanelWidth: number
  leftWidth: number
  drawerWidth: number
  viewportWidth: number
  agentParked: boolean
  drawerAutoHidden: boolean
  leftAutoCollapsed: boolean
  tpanelAutoCollapsed: boolean
  compactHeader: boolean
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const defaultPanelOrder: readonly CompetingPanel[] = ['left', 'agent', 'drawer']
const legacyPanelOrder: Record<CompetingPanel, readonly CompetingPanel[]> = {
  left: defaultPanelOrder,
  agent: ['agent', 'drawer', 'left'],
  drawer: ['drawer', 'agent', 'left'],
}

export function promotePanel(order: readonly CompetingPanel[], panel: CompetingPanel): CompetingPanel[] {
  return [panel, ...order.filter((other) => other !== panel)]
}

export function resolveWorkspaceLayout({
  windowWidth, toolbarWant, sidebarWant, leftWidthWant, agentWant, drawerKind, lastOpened = 'left', panelOrder,
}: WorkspaceLayoutInput): WorkspaceLayout {
  const tier = windowWidth >= 1440 ? 'wide' : windowWidth >= 1200 ? 'medium' : 'narrow'
  const agentWantW = agentWant && windowWidth > 760 ? AGENT_WIDTH[tier] : 0
  const drawerWantW = drawerKind ? DRAWER_WIDTH[drawerKind] : 0
  const tpanelWantW = toolbarWant ? TPANEL_WIDTH[tier] : 0
  const mediumCompact = tier === 'medium' && (agentWantW > 0 || drawerWantW > 0)
  const leftWantW = !sidebarWant ? 0 : mediumCompact ? LEFT_WIDTH_MEDIUM_COMPACT
    : clamp(leftWidthWant, LEFT_WIDTH_MIN, tier === 'narrow' ? LEFT_WIDTH_NARROW : LEFT_WIDTH_MAX)

  const widths: Record<CompetingPanel, number> = { agent: 0, drawer: 0, left: 0 }
  const wanted = { agent: agentWantW, drawer: drawerWantW, left: leftWantW }
  const order = panelOrder ? new Set([...panelOrder, ...defaultPanelOrder]) : legacyPanelOrder[lastOpened]
  const minLeft = tier === 'narrow' ? leftWantW : LEFT_WIDTH_MEDIUM_COMPACT
  const tiny = windowWidth <= TINY_SCREEN_MAX
  if (!tiny) {
    // Fit higher-priority panels first. Try each lower-priority panel against
    // the smallest dock widths before deciding whether it has to yield.
    for (const panel of order) {
      widths[panel] = wanted[panel]
      const occupied = widths.agent + widths.drawer + Math.min(widths.left, minLeft)
      if (occupied + MIN_VIEWPORT_WIDTH > windowWidth || (tier === 'narrow' && widths.agent && widths.left)) widths[panel] = 0
    }
  }
  const { agent: agentWidth, drawer: drawerWidth } = widths
  const dockBudget = windowWidth - agentWidth - drawerWidth - MIN_VIEWPORT_WIDTH
  const leftWidth = Math.min(widths.left, Math.max(minLeft, dockBudget - tpanelWantW))
  const tpanelWidth = !tiny && dockBudget - leftWidth >= tpanelWantW ? tpanelWantW : 0
  const viewportWidth = windowWidth - agentWidth - drawerWidth - leftWidth - tpanelWidth
  return {
    tier, agentWidth, tpanelWidth, leftWidth, drawerWidth, viewportWidth,
    agentParked: agentWantW > 0 && agentWidth === 0,
    drawerAutoHidden: drawerWantW > 0 && drawerWidth === 0,
    leftAutoCollapsed: leftWantW > 0 && leftWidth === 0,
    tpanelAutoCollapsed: tpanelWantW > 0 && tpanelWidth === 0,
    compactHeader: viewportWidth < 760,
  }
}

export type SavedLayout = { leftWidth: number; outlinerRatio: number; bottomHeight: number }

export const defaultLayout = (): SavedLayout => ({
  leftWidth: LEFT_WIDTH_DEFAULT,
  outlinerRatio: OUTLINER_RATIO_DEFAULT,
  bottomHeight: BOTTOM_HEIGHT_DEFAULT,
})

function dimension(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback
}

export function clampLayout(layout: Partial<Record<keyof SavedLayout, unknown>>): SavedLayout {
  return {
    leftWidth: dimension(layout.leftWidth, LEFT_WIDTH_DEFAULT, LEFT_WIDTH_MIN, LEFT_WIDTH_MAX),
    outlinerRatio: dimension(layout.outlinerRatio, OUTLINER_RATIO_DEFAULT, OUTLINER_RATIO_MIN, OUTLINER_RATIO_MAX),
    bottomHeight: dimension(layout.bottomHeight, BOTTOM_HEIGHT_DEFAULT, BOTTOM_HEIGHT_MIN, BOTTOM_HEIGHT_MAX),
  }
}

export function readLayout(storage?: Pick<Storage, 'getItem'>): SavedLayout {
  try {
    const raw = storage?.getItem(LAYOUT_STORAGE_KEY)
    const layout: unknown = raw ? JSON.parse(raw) : null
    if (layout && typeof layout === 'object') return clampLayout(layout)
  } catch {
    // The layout is a local preference.
  }
  return defaultLayout()
}

export function writeLayout(storage: Pick<Storage, 'setItem'> | undefined, layout: SavedLayout): void {
  try {
    storage?.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(clampLayout(layout)))
  } catch {
    // Storage can be blocked or full.
  }
}
