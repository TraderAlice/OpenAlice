import { SessionTakeoverProvider } from './hooks/useSessionTakeovers'
import { SessionTakeoverDialogHost } from './components/workspace/SessionTakeoverDialog'
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { SessionDetailsDialogHost } from './components/workspace/SessionDetailsDialog'
import { SessionBusyDialogHost } from './components/workspace/SessionBusyPanel'
import { ActivityBar } from './components/ActivityBar'
import { ActivityToasts } from './components/ActivityToasts'
import { MobileContextBar } from './components/MobileContextBar'
import { TabHost } from './components/TabHost'
import { DesktopUpdatePrompt } from './components/DesktopUpdatePrompt'
import { UpdateBanner } from './components/UpdateBanner'
import { DemoBanner } from './demo/DemoBanner'
import { DemoAnalytics } from './demo/DemoAnalytics'
import { WorkspacesProvider } from './contexts/WorkspacesContext'
import { ProjectWorkspaceSetupProvider } from './hooks/useProjectWorkspaceSetup'
import { UpdateLifecycleProvider } from './hooks/useUpdateLifecycle'
import {
  MobilePageNavigationProvider,
  useMobilePageNavigation,
} from './contexts/MobilePageNavigationContext'
import { UrlAdopter } from './tabs/UrlAdopter'
import { useWorkspace } from './tabs/store'
import { getFocusedTab, type ViewSpec } from './tabs/types'
import { useLocale } from './i18n/useLocale'
import { useGlobalResourcePrefetch } from './live/prefetch'
import { useActivityRailState } from './hooks/useActivityRailState'
import { useShellNavigationHistory } from './hooks/useShellNavigationHistory'
import { PrimaryNavigationContext } from './contexts/PrimaryNavigationContext'
import { useNavigationToggleFocus } from './components/PrimaryNavigationToggle'
import { DesktopShellTitlebar } from './components/DesktopShellTitlebar'

/**
 * Activity-bar pages — only items that appear as icons in the ActivityBar.
 * Each maps to one or more tab kinds via tabs/registry.ts (defaultSpecForActivity).
 */
export type Page =
  | 'chat' | 'commander' | 'auto-quant' | 'prediction' | 'inbox' | 'tracked' | 'workspaces' | 'portfolio' | 'office' | 'automation' | 'market' | 'canvas'
  | 'issue'
  | 'connectors'
  | 'settings'

/** Subscribe to a CSS media query, SSR-safe (defaults to matched). */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : true,
  )
  useEffect(() => {
    const mq = window.matchMedia(query)
    const handler = () => setMatches(mq.matches)
    setMatches(mq.matches) // re-sync in case the query changed between renders
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [query])
  return matches
}

/**
 * Three breakpoints drive the responsive shell:
 *  - <768  (phone):  rail = drawer (hamburger), sidebar = drawer (drill-in)
 *  - 768–959 (small desktop): rail defaults to a compact static icon column.
 *    Page-owned sidebars stay static here, so the business navigator does not
 *    disappear just because the app is in a partial-width browser window.
 *  - 960–1279 (narrow desktop): rail keeps text labels in a slimmer column.
 *  - ≥1280 (roomy desktop): rail gets its full text width.
 * Explicit expanded/collapsed preference overrides the desktop default.
 */
const useIsDesktop = () => useMediaQuery('(min-width: 768px)') // rail static
const useHasRailText = () => useMediaQuery('(min-width: 960px)') // text rail allowed
const useHasFullRail = () => useMediaQuery('(min-width: 1280px)') // full rail width

/**
 * Surfaces that mount their own secondary left navigator (Market, Canvas,
 * Portfolio/Trading, Settings, Tracked). On these surfaces the outer
 * ActivityBar defaults to the 50px Chrome-style collapsed icon rail with
 * hover-peek overlay so two expanded sidebars never squeeze the main pane.
 */
function surfaceHasSecondarySidebar(spec: ViewSpec | undefined, pathname: string): boolean {
  if (spec) {
    switch (spec.kind) {
      case 'canvas':
      case 'news':
      case 'market-list':
      case 'market-datafeeds':
      case 'market-newsfeeds':
      case 'market-rotation':
      case 'market-board':
      case 'market-detail':
      case 'portfolio':
      case 'trading-as-git':
      case 'uta-detail':
      case 'settings':
      case 'dev':
      case 'automation':
      case 'tracked':
      case 'tracked-issue-detail':
        return true
      case 'file-viewer':
        return spec.params.source === 'tracked'
      default:
        return false
    }
  }
  return (
    pathname === '/canvas' || pathname.startsWith('/canvas/') ||
    pathname === '/market' || pathname.startsWith('/market/') ||
    pathname === '/portfolio' || pathname.startsWith('/portfolio/') ||
    pathname === '/trading-as-git' || pathname.startsWith('/trading-as-git/') ||
    pathname === '/settings' || pathname.startsWith('/settings/') ||
    pathname === '/tracked' || pathname.startsWith('/tracked/')
  )
}

export function App() {
  return (
    <WorkspacesProvider renderContent={content => (
      <ProjectWorkspaceSetupProvider>
        <UpdateLifecycleProvider>{content}</UpdateLifecycleProvider>
      </ProjectWorkspaceSetupProvider>
    )}>
      <SessionTakeoverProvider>
        <AppShell />
        <SessionTakeoverDialogHost />
        <SessionBusyDialogHost />
        <SessionDetailsDialogHost />
      </SessionTakeoverProvider>
    </WorkspacesProvider>
  )
}

function AppShell() {
  return (
    <MobilePageNavigationProvider>
      <AppShellContent />
    </MobilePageNavigationProvider>
  )
}

function AppShellContent() {
  const macDesktop = window.openAlice?.windowChrome?.platform === 'darwin'
  // Re-render the shell on a language switch so formatter-only subtrees
  // (charts, money/date labels that don't call t()) refresh too.
  useLocale()
  // Warm high-frequency tabs (Issues, Dispatch) at low priority after initial paint.
  useGlobalResourcePrefetch()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const mobileRailMenuButtonRef = useRef<HTMLButtonElement>(null)
  const isDesktop = useIsDesktop() // ≥768 — rail is a static column
  const hasRailText = useHasRailText() // ≥960 — text rail is allowed
  const hasFullRail = useHasFullRail() // ≥1280 — full rail width
  const railMode = !isDesktop ? 'full' : hasFullRail ? 'full' : hasRailText ? 'narrow' : 'compact'
  const location = useLocation()
  const focusedSpec = useWorkspace((state) => getFocusedTab(state)?.spec)
  // Pages with their own secondary left sidebar (including Canvas, Market,
  // Portfolio, Settings, Tracked) automatically default the outer ActivityBar
  // into the 40px Orca-style collapsed icon rail + Hover Peek without
  // overwriting the user's saved pinned preference on single-pane surfaces,
  // while still allowing explicit toggling from the 36px shell titlebar.
  const hasSecondarySidebar = isDesktop && surfaceHasSecondarySidebar(focusedSpec, location.pathname)
  const { collapsed: railCollapsed, toggle: toggleRail } = useActivityRailState(
    railMode === 'compact',
    hasSecondarySidebar,
  )
  const toggleFocus = useNavigationToggleFocus()
  const shellHistory = useShellNavigationHistory(isDesktop)
  const mobilePageNavigation = useMobilePageNavigation()

  // When the rail becomes a static column, drop its mobile drawer state.
  useEffect(() => {
    if (isDesktop) setSidebarOpen(false)
  }, [isDesktop])

  const mainContent = (
    <main className="flex flex-1 flex-col min-w-0 min-h-0 bg-background h-full">
      {/* Mobile header — visible only below md */}
      <MobileContextBar
        railOpen={sidebarOpen}
        railTriggerRef={mobileRailMenuButtonRef}
        pageNavigation={mobilePageNavigation}
        openRail={() => setSidebarOpen(true)}
        closeRail={() => setSidebarOpen(false)}
      />
      {!isDesktop && <UpdateBanner />}

      <PrimaryNavigationContext.Provider value={null}>
        <TabHost />
      </PrimaryNavigationContext.Provider>
    </main>
  )

  return (
    <div
      data-shell-frame=""
      className={`flex flex-col h-full bg-background md:bg-sidebar ${macDesktop ? 'oa-desktop-mac' : ''}`}
    >
      {import.meta.env.VITE_DEMO_MODE && window.location.protocol !== 'app:' && <DemoBanner />}
      {import.meta.env.VITE_DEMO_MODE && window.location.protocol !== 'app:' && <DemoAnalytics />}
      <DesktopShellTitlebar
        macDesktop={macDesktop}
        railCollapsed={railCollapsed}
        onToggleRail={() => {
          toggleFocus.requestFocus()
          toggleRail()
        }}
        toggleRef={toggleFocus.ref}
        canGoBack={shellHistory.canGoBack}
        canGoForward={shellHistory.canGoForward}
        onGoBack={shellHistory.goBack}
        onGoForward={shellHistory.goForward}
      />
      {isDesktop && <UpdateBanner />}
      <DesktopUpdatePrompt />
      <div className="flex flex-1 min-h-0 min-w-0">
        <ActivityBar
          open={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
          desktopStatic={isDesktop}
          railMode={railMode}
          collapsed={railCollapsed}
          headerAction={null}
          returnFocusRef={mobileRailMenuButtonRef}
        />
        <div
          data-testid="workspace-shell-card"
          data-shell-card-content=""
          aria-hidden={!isDesktop && sidebarOpen ? true : undefined}
          inert={!isDesktop && sidebarOpen ? true : undefined}
          className="flex flex-1 min-h-0 min-w-0 flex-col bg-background md:mr-[var(--oa-shell-card-inset,6px)] md:mb-[var(--oa-shell-card-inset,6px)] md:overflow-clip md:rounded-[var(--oa-shell-card-radius,10px)] md:border md:border-sidebar-border/80"
        >
          {mainContent}
        </div>
        <UrlAdopter />
        <ActivityToasts />
      </div>
    </div>
  )
}
