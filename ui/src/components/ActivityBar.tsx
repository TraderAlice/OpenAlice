import { ChevronDown, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { type Page } from '../App'
import { useWorkspace } from '../tabs/store'
import type { ActivitySection, ViewKind } from '../tabs/types'
import { getFocusedTab } from '../tabs/types'
import { useUnreadInboxCount } from '../live/inbox-read'
import { usePendingPushCount } from '../live/trading-push'
import { useConnectorWarningCount } from '../live/connector-health'
import { useActivityBarCollapse } from '../live/activity-bar-collapse'
import { useTranslation } from 'react-i18next'
import { ActivityBarUtilityMenu } from './ActivityBarUtilityMenu'
import { useAliceProject } from '../hooks/useAliceProject'
import { useBetaFeatures } from '../live/beta-features'
import { joinNavLayout, NAV_SECTIONS } from './activity-navigation'
import { useUiLayout } from '../hooks/useUiLayout'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { SelectionIndicator } from './SelectionIndicator'
import { Button } from '@/components/ui/button'
import { COMMANDER_WORKSPACE_ID } from './workspace/api'
import { useOptionalWorkspaces } from '../contexts/workspaces-context'
import { useUpdateLifecycle } from '../hooks/useUpdateLifecycle'
import { focusVersionOverviewAfterNavigation } from '../lib/updates/focusVersionOverview'

const THREADS_SIDEBAR_SECTIONS = new Set<ActivitySection>([
  'threads',
  'chat',
  'auto-quant',
  'prediction',
])

const THREADS_FOCUSED_KINDS = new Set<ViewKind>([
  'threads',
  'chat-landing',
  'auto-quant-landing',
  'auto-prediction-landing',
  'workspace',
  'harness-surface',
  'workspace-details',
  'file-viewer',
])

const EXCLUDED_THREAD_WORKSPACE_IDS = new Set([
  COMMANDER_WORKSPACE_ID,
  'workspace-manager',
  'manager',
])

/**
 * Map ActivityBar page enum (visual layout grouping) to the ActivitySection
 * used by the workspace store. Names are 1:1.
 */
function activitySectionFor(page: Page): ActivitySection {
  switch (page) {
    case 'chat':                 return 'chat'
    case 'commander':            return 'commander'
    case 'threads':              return 'threads'
    case 'auto-quant':           return 'auto-quant'
    case 'prediction':           return 'prediction'
    case 'inbox':                return 'inbox'
    case 'tracked':              return 'tracked'
    case 'workspaces':           return 'workspaces'
    case 'connectors':           return 'connectors'
    case 'settings':             return 'settings'
    case 'market':               return 'market'
    case 'portfolio':            return 'portfolio'
    case 'issue':                return 'issue'
    case 'automation':           return 'automation'
    case 'office':               return 'office'
  }
}

interface ActivityBarProps {
  open: boolean
  onClose: () => void
  /** True once the rail is static (>= md). The compact rail is desktop-only. */
  desktopStatic?: boolean
  /** Static desktop rail width chosen by App's shell breakpoints. */
  railMode?: 'compact' | 'narrow' | 'full'
  /** Effective shell state, including temporary workbench expansion. */
  collapsed?: boolean
  /** Shell-owned collapse control, shown beside the expanded brand only. */
  headerAction?: ReactNode
  /** Mobile drawer trigger that receives focus again when the drawer closes. */
  returnFocusRef?: RefObject<HTMLElement | null>
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : false,
  )
  useEffect(() => {
    const mq = window.matchMedia(query)
    const handler = () => setMatches(mq.matches)
    setMatches(mq.matches)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [query])
  return matches
}

// ==================== ActivityBar ====================

/**
 * Linear-style left nav. Mobile uses a drawer; desktop keeps a compact
 * text rail. The recessed-rail look comes from bg-tertiary
 * (one elevation step up from the secondary Sidebar and the base main
 * pane) — rail → sidebar → main read as three distinct tiers. Top
 * section (no header) is the pinned product-navigation block — Chat, Inbox,
 * Issues, etc. — always visible. User-arranged labeled sections
 * get collapsible chevron headers; collapse state persists to
 * localStorage.
 *
 * The ActivityBar owns only top-level area selection. Business navigation
 * lives inside each page so surfaces can have their own layout and responsive
 * behavior.
 */
export function ActivityBar({
  open,
  onClose,
  desktopStatic = true,
  railMode = 'full',
  collapsed,
  headerAction,
  returnFocusRef,
}: ActivityBarProps) {
  const { t } = useTranslation()
  const { project } = useAliceProject()
  const officeNav = useBetaFeatures((s) => s.office)
  const autoPredictionNav = useBetaFeatures((s) => s.autoPrediction)
  const { layout } = useUiLayout()
  const navSections = useMemo(
    () => joinNavLayout(NAV_SECTIONS, layout, {
      product: project?.product,
      office: officeNav,
      autoPrediction: autoPredictionNav,
    })
      .map(section => ({ ...section, items: section.items.filter(item => item.page !== 'auto-quant' && item.page !== 'prediction') }))
      .filter(section => section.items.length > 0),
    [layout, officeNav, autoPredictionNav, project?.product],
  )
  const selectedSidebar = useWorkspace((state) => state.selectedSidebar)
  const focusedKind = useWorkspace((state) => getFocusedTab(state)?.spec.kind)
  const setSidebar = useWorkspace((state) => state.setSidebar)
  const openOrFocus = useWorkspace((state) => state.openOrFocus)
  const unreadInbox = useUnreadInboxCount()
  const pendingPush = usePendingPushCount()
  const connectorWarnings = useConnectorWarningCount()
  const workspacesCtx = useOptionalWorkspaces()
  const commanderUnreadReports = workspacesCtx?.commander?.unreadReports ?? 0
  const runningThreadsCount = useMemo(() => {
    const workspaces = workspacesCtx?.workspaces
    if (!workspaces) return 0
    let count = 0
    for (const workspace of workspaces) {
      if (
        EXCLUDED_THREAD_WORKSPACE_IDS.has(workspace.id)
        || workspace.template === 'commander'
        || workspace.template === 'workspace-manager'
      ) {
        continue
      }
      for (const session of workspace.sessions) {
        if (session.state === 'running') count += 1
      }
    }
    return count
  }, [workspacesCtx?.workspaces])
  const updateGuidance = useUpdateLifecycle({ optional: true })?.guidance
  const updateGuidanceCount = (updateGuidance?.availableCount ?? 0) + (updateGuidance?.needsAttentionCount ?? 0) + (updateGuidance?.setupCount ?? 0)
  const collapsedSections = useActivityBarCollapse((s) => s.collapsedSections)
  const setCollapsed = useActivityBarCollapse((s) => s.setCollapsed)
  const railCollapsed = useActivityBarCollapse((s) => s.railCollapsed)
  const shortRailHeight = useMediaQuery('(max-height: 700px)')
  const compactRail = desktopStatic && (collapsed ?? railCollapsed ?? railMode === 'compact')
  const narrowRail = desktopStatic && railMode !== 'full' && !compactRail
  const denseRail = desktopStatic && shortRailHeight
  const mobileDrawerRef = useRef<HTMLDivElement>(null)
  const isQuickStartOrCommander =
    focusedKind === 'quick-start'
    || focusedKind === 'commander'
    || selectedSidebar === 'quick-start'
    || selectedSidebar === 'commander'
  const isTrackedFileViewer = focusedKind === 'file-viewer' && selectedSidebar === 'tracked'
  const isThreadsActive = !isQuickStartOrCommander && !isTrackedFileViewer && (
    (selectedSidebar != null && THREADS_SIDEBAR_SECTIONS.has(selectedSidebar))
    || (focusedKind != null && THREADS_FOCUSED_KINDS.has(focusedKind))
  )
  const railContent = (
    <>
        <div className={`oa-activity-brand ${denseRail ? 'h-10 md:h-8' : 'h-10'} flex shrink-0 items-center ${compactRail ? 'justify-center px-0' : narrowRail ? 'gap-1.5 px-2.5' : 'gap-2.5 px-3.5'}`}>
              <h1 className={`min-w-0 flex-1 truncate text-[13px] font-semibold leading-[18px] tracking-[-0.01em] text-foreground ${compactRail ? 'md:hidden' : ''}`}>OpenAlice</h1>
              {!desktopStatic ? (
                <Button
                  type="button"
                  onClick={onClose}
                  aria-label={t('common.closePanel', { title: t('nav.primaryNavigation') })}
                  className="-mr-1 shrink-0 text-muted-foreground"
                  variant="ghost"
                  size="icon"
                >
                  <X size={15} strokeWidth={1.75} aria-hidden />
                </Button>
              ) : !compactRail ? headerAction : null}
        </div>

        {/* Navigation */}
        <nav
          className={`flex flex-1 flex-col overflow-x-hidden overflow-y-auto ${denseRail ? 'pb-3 md:pb-1' : 'pb-3 pt-1'} ${compactRail ? 'px-2 md:items-center' : 'px-2'}`}
        >
          {navSections.map((section, si) => {
            const labeled = section.id !== 'primary'
            // User toggle wins over default. The collapse store stores
            // user's explicit preference (true/false); absence means
            // "fall back to defaultCollapsed". Once the user touches a
            // section, their preference is sticky.
            const stored = labeled ? collapsedSections[section.id] : undefined
            const isCollapsed = labeled && (
              stored !== undefined ? stored : Boolean(section.defaultCollapsed)
            )
            const showItems = compactRail ? true : !isCollapsed
            return (
              <div
                key={section.id}
                className={
                  compactRail && si > 0
                    ? `${denseRail ? 'mt-3 pt-3 md:mt-0.5 md:pt-0.5 md:w-8' : 'mt-3 pt-3 md:w-8'} border-t border-sidebar-border/70`
                    : si > 0
                      ? denseRail ? 'mt-2' : 'mt-3'
                      : compactRail
                        ? 'md:w-8'
                        : ''
                }
              >
                {labeled && !compactRail && (
                  <SectionHeader
                    label={section.labelKey ? t(section.labelKey) : section.sectionLabel}
                    description={section.descriptionKey ? t(section.descriptionKey) : undefined}
                    isCollapsed={isCollapsed}
                    onToggleCollapse={() => setCollapsed(
                      section.id,
                      !isCollapsed,
                      section.defaultCollapsed,
                    )}
                    controlsId={`activity-section-${section.id}`}
                  />
                )}
                {showItems && (
                  <div className={`flex flex-col ${denseRail ? 'gap-1 md:gap-px' : 'gap-px'}`} id={`activity-section-${section.id}`}>
                    {section.items.map((item, itemIndex) => {
                      const sec = activitySectionFor(item.page)
                      const isActive = item.page === 'chat'
                        ? focusedKind === 'quick-start'
                        : item.page === 'commander'
                          ? focusedKind === 'commander' || selectedSidebar === 'commander'
                          : item.page === 'threads'
                            ? isThreadsActive
                            : selectedSidebar === sec
                      const Icon = item.icon
                      let badge: { count: number; label: string; tone: string } | null = null
                      if (item.page === 'commander' && commanderUnreadReports > 0) {
                        badge = {
                          count: commanderUnreadReports,
                          label: t('commander.pendingReports', { count: commanderUnreadReports }),
                          tone: 'bg-primary text-primary-foreground',
                        }
                      } else if (item.page === 'inbox' && unreadInbox > 0) {
                        badge = {
                          count: unreadInbox,
                          label: t('nav.unread', { count: unreadInbox }),
                          tone: 'oa-inbox-unread-count',
                        }
                      } else if (item.page === 'portfolio' && pendingPush > 0) {
                        badge = {
                          count: pendingPush,
                          label: t('nav.pendingPush', { count: pendingPush }),
                          tone: 'bg-info text-info-foreground',
                        }
                      }
                      const handleClick = () => {
                        setSidebar(item.page === 'chat' ? 'quick-start' : sec)
                        openOrFocus(item.defaultTab)
                        onClose()
                      }
                      const label = t(item.labelKey)
                      const isSeparatedThreads =
                        item.page === 'threads' && section.id === 'primary' && itemIndex > 0
                      const control = (
                        <button
                          key={isSeparatedThreads ? undefined : item.page}
                          type="button"
                          onClick={handleClick}
                          aria-label={label}
                          aria-current={isActive ? 'page' : undefined}
                          className={`oa-nav-item relative flex items-center rounded-md text-left ${
                            compactRail
                              ? denseRail
                                ? 'md:h-[26px] md:w-8 md:min-h-[26px] md:justify-center md:gap-0 md:px-0 md:py-0'
                                : 'md:h-8 md:w-8 md:min-h-8 md:justify-center md:gap-0 md:px-0 md:py-0'
                              : denseRail
                                ? `min-h-[28px] ${narrowRail ? 'gap-2 px-2' : 'gap-2.5 px-2.5'} py-1 text-[12px]`
                                : 'min-h-10 gap-2.5 px-2.5 py-1 text-[13px] leading-[18px] md:min-h-8'
                          } ${
                            isActive
                              ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                              : 'text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                          }`}
                        >
                          {isActive && <SelectionIndicator />}
                          <span className={`oa-nav-icon relative flex h-[18px] w-[18px] shrink-0 items-center justify-center ${denseRail ? 'md:h-3.5 md:w-3.5' : ''}`}>
                            <Icon size={denseRail ? 14 : 15} strokeWidth={1.75} />
                          </span>
                          <span className={`flex-1 truncate ${compactRail ? 'md:hidden' : ''}`}>{label}</span>
                          {item.page === 'threads' && runningThreadsCount > 0 && (
                            <span
                              aria-label={t('threads.runningCount', { count: runningThreadsCount })}
                              className={`flex shrink-0 items-center justify-center rounded-full font-semibold tabular-nums ${
                                compactRail
                                  ? 'md:absolute md:-right-1 md:-top-1 md:h-4 md:min-w-4 md:bg-emerald-500/15 md:px-1 md:text-[9px] md:text-emerald-600 dark:md:text-emerald-400'
                                  : 'h-[18px] min-w-[18px] gap-1 bg-emerald-500/15 px-1.5 text-[10px] leading-[14px] text-emerald-600 dark:text-emerald-400'
                              }`}
                            >
                              <span className={`h-1.5 w-1.5 rounded-full bg-emerald-500 ${compactRail ? 'md:hidden' : ''}`} aria-hidden />
                              <span>{runningThreadsCount > 99 ? '99+' : runningThreadsCount}</span>
                            </span>
                          )}
                          {badge !== null && (
                            <span
                              aria-label={badge.label}
                              className={`flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 text-[10px] leading-[14px] font-semibold tabular-nums ${badge.tone} ${
                                compactRail ? 'md:absolute md:-right-1 md:-top-1 md:h-4 md:min-w-4 md:px-1 md:text-[9px]' : ''
                              }`}
                            >
                              {badge.count > 99 ? '99+' : badge.count}
                            </span>
                          )}
                        </button>
                      )
                      const rendered = !compactRail || !desktopStatic ? control : (
                        <Tooltip key={isSeparatedThreads ? undefined : item.page}>
                          <TooltipTrigger render={control} />
                          <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>
                        </Tooltip>
                      )
                      if (!isSeparatedThreads) return rendered
                      return (
                        <div
                          key={item.page}
                          data-testid="activity-threads-divider"
                          className="mt-2 flex flex-col border-t border-sidebar-border/60 pt-2"
                        >
                          {rendered}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </nav>

        {/* Application controls pinned to the bottom of the rail. */}
        <div className={`shrink-0 border-t border-border/55 ${compactRail ? `flex justify-center ${denseRail ? 'py-0.5' : 'py-2'}` : 'p-1.5'}`}>
          <ActivityBarUtilityMenu
            compactRail={compactRail}
            denseRail={denseRail}
            connectorWarnings={connectorWarnings}
            connectorsActive={selectedSidebar === 'connectors'}
            onOpenConnectors={() => {
              setSidebar('connectors')
              openOrFocus({ kind: 'connectors', params: {} })
              onClose()
            }}
            onOpenSettings={() => {
              setSidebar('settings')
              openOrFocus({ kind: 'settings', params: { category: 'general' } })
              onClose()
              if (updateGuidanceCount > 0) focusVersionOverviewAfterNavigation()
            }}
          />
        </div>
    </>
  )

  const railClassName = `
    w-[280px] ${compactRail ? 'md:w-[50px]' : narrowRail ? 'md:w-[184px]' : 'md:w-[200px]'} h-full flex flex-col shrink-0
    bg-sidebar border-r border-sidebar-border/70
  `

  if (desktopStatic) {
    return (
      <aside
        id="activity-bar"
        data-testid="activity-bar"
        data-rail-layout={compactRail ? 'compact' : narrowRail ? 'narrow' : 'full'}
        className={`${railClassName} static z-auto transition-[width] duration-[var(--motion-standard)] [transition-timing-function:var(--motion-ease-out)] motion-reduce:transition-none`}
      >
        {railContent}
      </aside>
    )
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose()
      }}
    >
      <SheetContent
        ref={mobileDrawerRef}
        id="activity-bar"
        data-testid="activity-bar"
        data-rail-layout="drawer"
        side="left"
        aria-modal="true"
        aria-describedby={undefined}
        showCloseButton={false}
        style={window.openAlice?.windowChrome?.platform === 'darwin' ? { paddingTop: 44 } : undefined}
        className={`${railClassName} max-w-[85vw] gap-0 overflow-hidden rounded-r-[20px] p-0 motion-reduce:animate-none motion-reduce:transition-none data-[side=left]:w-[280px] data-[side=left]:max-w-[85vw] sm:max-w-[85vw]`}
        initialFocus={() => {
          const drawer = mobileDrawerRef.current
          const current = drawer?.querySelector<HTMLElement>('[aria-current="page"]')
          const firstAction = drawer?.querySelector<HTMLElement>('button:not([disabled])')
          return current ?? firstAction ?? drawer
        }}
        finalFocus={returnFocusRef ?? undefined}
      >
        <SheetTitle className="sr-only">{t('nav.primaryNavigation')}</SheetTitle>
        {railContent}
      </SheetContent>
    </Sheet>
  )
}

// ==================== SectionHeader ====================

function SectionHeader({
  label,
  description,
  isCollapsed,
  onToggleCollapse,
  controlsId,
}: {
  label: string
  description?: string
  isCollapsed: boolean
  onToggleCollapse: () => void
  controlsId: string
}) {
  const control = (
    <button
      type="button"
      onClick={onToggleCollapse}
      className="mb-0.5 flex min-h-10 w-full items-center gap-1.5 px-2.5 py-1 text-left text-[12px] font-medium leading-4 text-muted-foreground/75 transition-colors hover:text-foreground md:min-h-6"
      aria-expanded={!isCollapsed}
      aria-controls={controlsId}
      aria-label={label}
    >
      <ChevronDown
        size={11}
        strokeWidth={2.25}
        className={`shrink-0 transition-transform duration-[var(--motion-fast)] ${
          isCollapsed ? '-rotate-90' : 'rotate-0'
        }`}
        aria-hidden
      />
      <span className="truncate">{label}</span>
    </button>
  )
  if (!description) return control
  return (
    <Tooltip>
      <TooltipTrigger render={control} />
      <TooltipContent side="right" sideOffset={8}>{description}</TooltipContent>
    </Tooltip>
  )
}
