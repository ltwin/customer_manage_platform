export type WidthTier = 'wide' | 'medium' | 'narrow'
export type ImageDrawerKind = 'history' | 'run' | 'materials' | null
export type ImageCompetingPanel = 'dock' | 'agent' | 'drawer'

export const IMAGE_MIN_VIEWPORT_WIDTH = 520
export const IMAGE_TINY_SCREEN_MAX = 620
export const IMAGE_AGENT_WIDTH: Record<WidthTier, number> = { wide: 392, medium: 368, narrow: 360 }
export const IMAGE_TOOL_RAIL_WIDTH: Record<WidthTier, number> = { wide: 40, medium: 36, narrow: 36 }
export const IMAGE_DRAWER_WIDTH = { history: 280, run: 304, materials: 320 } as const
export const IMAGE_DOCK_WIDTH_DEFAULT = 312
export const IMAGE_DOCK_WIDTH_MIN = 260
export const IMAGE_DOCK_WIDTH_MAX = 440
export const IMAGE_DOCK_WIDTH_MEDIUM_COMPACT = 256
export const IMAGE_DOCK_WIDTH_NARROW = 280
export const IMAGE_PROPS_RATIO_DEFAULT = 0.42
export const IMAGE_PROPS_RATIO_MIN = 0.18
export const IMAGE_PROPS_RATIO_MAX = 0.68
export const IMAGE_LAYOUT_STORAGE_KEY = 'creative-image-layout:v1'

export type ImageLayoutInput = {
  windowWidth: number
  dockWant: boolean
  dockWidthWant: number
  agentWant: boolean
  drawerKind: ImageDrawerKind
  panelOrder?: readonly ImageCompetingPanel[]
}

export type ImageLayout = {
  tier: WidthTier
  toolRailWidth: number
  dockWidth: number
  drawerWidth: number
  agentWidth: number
  viewportWidth: number
  dockAutoCollapsed: boolean
  agentParked: boolean
  drawerAutoHidden: boolean
  compactHeader: boolean
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const DEFAULT_ORDER: readonly ImageCompetingPanel[] = ['dock', 'agent', 'drawer']

export function promoteImagePanel(
  order: readonly ImageCompetingPanel[],
  panel: ImageCompetingPanel,
): ImageCompetingPanel[] {
  return [panel, ...order.filter((other) => other !== panel)]
}

/**
 * Locked Layout 01 responsive resolver (design §2 & ui-ux-prototype §4):
 * - wide (>=1440): 40px left rail + 312px right dock + 392px AgentPanel -> 696px viewport
 * - medium (1200..1439): 36px left rail + 256px compact dock + 368px AgentPanel -> 620px viewport at 1280px
 * - narrow (<1200): PERSISTENT 36px left rail; right dock (280px), drawer (280px), and AgentPanel (360px)
 *   are mutually exclusive (last opened wins) -> 628px viewport at 1024px (>= 520px).
 */
export function resolveImageLayout({
  windowWidth,
  dockWant,
  dockWidthWant,
  agentWant,
  drawerKind,
  panelOrder,
}: ImageLayoutInput): ImageLayout {
  const tier: WidthTier = windowWidth >= 1440 ? 'wide' : windowWidth >= 1200 ? 'medium' : 'narrow'
  const tiny = windowWidth <= IMAGE_TINY_SCREEN_MAX
  const toolRailWidth = tiny ? 0 : IMAGE_TOOL_RAIL_WIDTH[tier]
  const agentWantW = agentWant && windowWidth > 760 ? IMAGE_AGENT_WIDTH[tier] : 0
  const drawerWantW = drawerKind ? IMAGE_DRAWER_WIDTH[drawerKind] : 0
  const mediumCompact = tier === 'medium' && (agentWantW > 0 || drawerWantW > 0)
  const dockWantW = !dockWant
    ? 0
    : mediumCompact
      ? IMAGE_DOCK_WIDTH_MEDIUM_COMPACT
      : clamp(
          dockWidthWant,
          IMAGE_DOCK_WIDTH_MIN,
          tier === 'narrow' ? IMAGE_DOCK_WIDTH_NARROW : IMAGE_DOCK_WIDTH_MAX,
        )

  const widths: Record<ImageCompetingPanel, number> = { dock: 0, agent: 0, drawer: 0 }
  const wanted: Record<ImageCompetingPanel, number> = {
    dock: dockWantW,
    agent: agentWantW,
    drawer: drawerWantW,
  }
  const order = new Set<ImageCompetingPanel>([...(panelOrder ?? DEFAULT_ORDER), ...DEFAULT_ORDER])
  const minDock = tier === 'narrow' ? dockWantW : IMAGE_DOCK_WIDTH_MEDIUM_COMPACT

  if (!tiny) {
    for (const panel of order) {
      if (wanted[panel] <= 0) continue
      widths[panel] = wanted[panel]
      const occupied =
        toolRailWidth +
        widths.agent +
        widths.drawer +
        Math.min(widths.dock, minDock)
      const narrowConflict =
        tier === 'narrow' &&
        ((widths.agent > 0 && widths.dock > 0) ||
          (widths.agent > 0 && widths.drawer > 0) ||
          (widths.dock > 0 && widths.drawer > 0))
      if (occupied + IMAGE_MIN_VIEWPORT_WIDTH > windowWidth || narrowConflict) {
        widths[panel] = 0
      }
    }
  }

  const agentWidth = widths.agent
  const drawerWidth = widths.drawer
  const dockBudget = windowWidth - toolRailWidth - agentWidth - drawerWidth - IMAGE_MIN_VIEWPORT_WIDTH
  const dockWidth = widths.dock > 0 ? Math.min(widths.dock, Math.max(minDock, dockBudget)) : 0
  const viewportWidth = windowWidth - toolRailWidth - agentWidth - drawerWidth - dockWidth

  return {
    tier,
    toolRailWidth,
    dockWidth,
    drawerWidth,
    agentWidth,
    viewportWidth,
    dockAutoCollapsed: dockWantW > 0 && dockWidth === 0,
    agentParked: agentWantW > 0 && agentWidth === 0,
    drawerAutoHidden: drawerWantW > 0 && drawerWidth === 0,
    compactHeader: viewportWidth < 760,
  }
}

export type SavedImageLayout = {
  dockWidth: number
  propsRatio: number
}

export const defaultImageLayout = (): SavedImageLayout => ({
  dockWidth: IMAGE_DOCK_WIDTH_DEFAULT,
  propsRatio: IMAGE_PROPS_RATIO_DEFAULT,
})

function finiteClamp(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback
}

export function clampImageLayout(raw: Partial<Record<keyof SavedImageLayout, unknown>>): SavedImageLayout {
  return {
    dockWidth: finiteClamp(raw.dockWidth, IMAGE_DOCK_WIDTH_DEFAULT, IMAGE_DOCK_WIDTH_MIN, IMAGE_DOCK_WIDTH_MAX),
    propsRatio: finiteClamp(raw.propsRatio, IMAGE_PROPS_RATIO_DEFAULT, IMAGE_PROPS_RATIO_MIN, IMAGE_PROPS_RATIO_MAX),
  }
}

export function readImageLayout(storage?: Pick<Storage, 'getItem'>): SavedImageLayout {
  try {
    const raw = storage?.getItem(IMAGE_LAYOUT_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === 'object') {
      return clampImageLayout(parsed as Partial<Record<keyof SavedImageLayout, unknown>>)
    }
  } catch {
    // Local preference fallback.
  }
  return defaultImageLayout()
}

export function writeImageLayout(
  storage: Pick<Storage, 'setItem'> | undefined,
  layout: SavedImageLayout,
): void {
  try {
    storage?.setItem(IMAGE_LAYOUT_STORAGE_KEY, JSON.stringify(clampImageLayout(layout)))
  } catch {
    // Storage may be full or blocked.
  }
}
