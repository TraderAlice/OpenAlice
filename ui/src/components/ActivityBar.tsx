import { ChevronDown, X } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { type Page } from '../App'
import { useWorkspace } from '../tabs/store'
import type { ActivitySection } from '../tabs/types'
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
import { ChatWorkspaceSection } from './workspace/ChatWorkspaceSection'
import { useOptionalWorkspaces } from '../contexts/workspaces-context'
import { useUpdateLifecycle } from '../hooks/useUpdateLifecycle'
import { focusVersionOverviewAfterNavigation } from '../lib/updates/focusVersionOverview'

/**
 * Map ActivityBar page enum (visual layout grouping) to the ActivitySection
 * used by the workspace store. Names are 1:1.
 */
function activitySectionFor(page: Page): ActivitySection {
  switch (page) {
    case 'chat':                 return 'chat'
    case 'commander':            return 'commander'
    case 'auto-quant':           return 'auto-quant'
    case 'prediction':           return 'prediction'
    case 'inbox':                return 'inbox'
    case 'tracked':              return 'tracked'
    case 'workspaces':           return 'workspaces'
    case 'connectors':           return 'connectors'
    case 'settings':             return 'settings'
    case 'market':               return 'market'
    case 'canvas':               return 'canvas'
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

const HOVER_PEEK_ENTER_MS = 150
const HOVER_PEEK_LEAVE_MS = 110
const HOVER_SUPPRESS_AFTER_DISMISS_MS = 320

function hasActivePopupInsideRail(railEl: HTMLElement | null): boolean {
  if (!railEl) return false
  if (
    railEl.querySelector(
      '[data-popup-open], [data-open], [data-slot="dropdown-menu-trigger"][aria-expanded="true"]',
    )
  ) {
    return true
  }
  if (typeof document !== 'undefined') {
    if (
      document.querySelector(
        '[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"], [data-slot="dialog-content"], [data-slot="alert-dialog-content"]',
      )
    ) {
      return true
    }
  }
  return false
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
  const commanderNav = useBetaFeatures((s) => s.commander)
  const { layout } = useUiLayout()
  const navSections = useMemo(
    () => joinNavLayout(NAV_SECTIONS, layout, {
      product: project?.product,
      office: officeNav,
      autoPrediction: autoPredictionNav,
      commander: commanderNav,
    })
      .map(section => ({ ...section, items: section.items.filter(item => item.page !== 'auto-quant' && item.page !== 'prediction') }))
      .filter(section => section.items.length > 0),
    [layout, officeNav, autoPredictionNav, commanderNav, project?.product],
  )
  const selectedSidebar = useWorkspace((state) => state.selectedSidebar)
  const focusedKind = useWorkspace((state) => getFocusedTab(state)?.spec.kind)
  const setSidebar = useWorkspace((state) => state.setSidebar)
  const openOrFocus = useWorkspace((state) => state.openOrFocus)
  const unreadInbox = useUnreadInboxCount()
  const pendingPush = usePendingPushCount()
  const connectorWarnings = useConnectorWarningCount()
  const commanderUnreadReports = useOptionalWorkspaces()?.commander?.unreadReports ?? 0
  const updateGuidance = useUpdateLifecycle({ optional: true })?.guidance
  const updateGuidanceCount = (updateGuidance?.availableCount ?? 0) + (updateGuidance?.needsAttentionCount ?? 0) + (updateGuidance?.setupCount ?? 0)
  const collapsedSections = useActivityBarCollapse((s) => s.collapsedSections)
  const setCollapsed = useActivityBarCollapse((s) => s.setCollapsed)
  const railCollapsed = useActivityBarCollapse((s) => s.railCollapsed)
  const shortRailHeight = useMediaQuery('(max-height: 700px)')
  const isCollapsedSlot = desktopStatic && (collapsed ?? railCollapsed ?? railMode === 'compact')

  // Orca + Chrome Vertical-Tabs style Hover Peek state:
  // Layout slot stays fixed at 40px (`isCollapsedSlot`) below the 36px shell titlebar,
  // while dwelling >= 150ms expands the rail as an elevated 260px floating overlay.
  const [hoverPeekOpen, setHoverPeekOpen] = useState(false)
  const desktopAsideRef = useRef<HTMLElement | null>(null)
  const pointerInsideRef = useRef(false)
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const popupWatchTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const suppressHoverUntilRef = useRef(0)
  const prevCollapsedSlotRef = useRef(isCollapsedSlot)

  const clearHoverTimers = useCallback(() => {
    if (enterTimerRef.current !== null) {
      clearTimeout(enterTimerRef.current)
      enterTimerRef.current = null
    }
    if (leaveTimerRef.current !== null) {
      clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
    if (popupWatchTimerRef.current !== null) {
      clearInterval(popupWatchTimerRef.current)
      popupWatchTimerRef.current = null
    }
  }, [])

  const dismissHoverPeek = useCallback(() => {
    clearHoverTimers()
    suppressHoverUntilRef.current = Date.now() + HOVER_SUPPRESS_AFTER_DISMISS_MS
    setHoverPeekOpen(false)
  }, [clearHoverTimers])

  // Reset hover peek when pinning/unpinning so clicking Collapse immediately shrinks to 50px
  useEffect(() => {
    if (prevCollapsedSlotRef.current !== isCollapsedSlot) {
      prevCollapsedSlotRef.current = isCollapsedSlot
      clearHoverTimers()
      suppressHoverUntilRef.current = Date.now() + HOVER_SUPPRESS_AFTER_DISMISS_MS
      setHoverPeekOpen(false)
    }
  }, [isCollapsedSlot, clearHoverTimers])

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers])

  const scheduleRetractAfterLeave = useCallback(() => {
    if (leaveTimerRef.current !== null) clearTimeout(leaveTimerRef.current)
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null
      if (pointerInsideRef.current) return
      if (hasActivePopupInsideRail(desktopAsideRef.current)) {
        // Keep the floating rail locked open while a portaled dropdown/dialog is active,
        // then automatically retract once the menu closes and the pointer is outside.
        if (popupWatchTimerRef.current === null) {
          popupWatchTimerRef.current = setInterval(() => {
            if (pointerInsideRef.current) {
              if (popupWatchTimerRef.current !== null) {
                clearInterval(popupWatchTimerRef.current)
                popupWatchTimerRef.current = null
              }
              return
            }
            if (!hasActivePopupInsideRail(desktopAsideRef.current)) {
              if (popupWatchTimerRef.current !== null) {
                clearInterval(popupWatchTimerRef.current)
                popupWatchTimerRef.current = null
              }
              setHoverPeekOpen(false)
            }
          }, 120)
        }
        return
      }
      setHoverPeekOpen(false)
    }, HOVER_PEEK_LEAVE_MS)
  }, [])

  const handleDesktopPointerEnter = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch') return
      pointerInsideRef.current = true
      if (leaveTimerRef.current !== null) {
        clearTimeout(leaveTimerRef.current)
        leaveTimerRef.current = null
      }
      if (!isCollapsedSlot || hoverPeekOpen) return
      if (Date.now() < suppressHoverUntilRef.current) return
      if (enterTimerRef.current !== null) clearTimeout(enterTimerRef.current)
      enterTimerRef.current = setTimeout(() => {
        enterTimerRef.current = null
        if (pointerInsideRef.current) {
          setHoverPeekOpen(true)
        }
      }, HOVER_PEEK_ENTER_MS)
    },
    [hoverPeekOpen, isCollapsedSlot],
  )

  const handleDesktopPointerLeave = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch') return
      pointerInsideRef.current = false
      if (enterTimerRef.current !== null) {
        clearTimeout(enterTimerRef.current)
        enterTimerRef.current = null
      }
      if (!isCollapsedSlot || !hoverPeekOpen) return
      scheduleRetractAfterLeave()
    },
    [hoverPeekOpen, isCollapsedSlot, scheduleRetractAfterLeave],
  )

  const isHoverPeeking = isCollapsedSlot && hoverPeekOpen
  const compactRail = isCollapsedSlot && !isHoverPeeking
  const narrowRail = desktopStatic && railMode !== 'full' && !isCollapsedSlot
  const denseRail = desktopStatic && shortRailHeight
  const mobileDrawerRef = useRef<HTMLDivElement>(null)
  const handleNavigateFromRail = useCallback(() => {
    dismissHoverPeek()
    onClose()
  }, [dismissHoverPeek, onClose])
  const harnesses = (['chat', 'auto-quant', 'prediction'] as const)
    .filter(mode => mode === 'chat' || ((mode !== 'prediction' || autoPredictionNav) && !layout.hidden.includes(mode)))
  const showBrandRow = !desktopStatic || (!compactRail && headerAction != null)
  const railContent = (
    <>
        {showBrandRow && (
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
        )}

        {/* Navigation — left-anchored at 6px (`px-1.5`) in both 40px and 260px states so
            a 28px (`w-7`) icon slot stays locked at x = 6..34px (center = 20px) throughout
            rest, hover-peek, and the 150ms width transition without jumping to 50% width. */}
        <nav
          data-dense-rail={denseRail ? 'true' : undefined}
          className={`flex flex-1 flex-col overflow-x-hidden overflow-y-auto px-1.5 ${denseRail ? 'pb-2 pt-1.5 md:pb-1' : 'pb-2 pt-1.5'}`}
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
                    ? `${denseRail ? 'mt-2 pt-2 md:mt-1 md:pt-1 md:w-7' : 'mt-2.5 pt-2.5 md:w-7'} border-t border-sidebar-border/60`
                    : si > 0
                      ? denseRail ? 'mt-2' : 'mt-2.5'
                      : compactRail
                        ? 'md:w-7'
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
                  <div
                    className={`flex flex-col ${
                      desktopStatic
                        ? denseRail ? 'gap-0.5' : 'gap-1'
                        : 'gap-px'
                    }`}
                    id={`activity-section-${section.id}`}
                  >
                    {section.items.map((item) => {
                      const sec = activitySectionFor(item.page)
                      const isActive = item.page === 'chat'
                        ? focusedKind === 'quick-start'
                        : item.page === 'commander'
                          ? focusedKind === 'commander' || selectedSidebar === 'commander'
                          : selectedSidebar === sec
                      const Icon = item.icon
                      let badge: { count: number; label: string; tone: string; dotTone: string } | null = null
                      if (item.page === 'commander' && commanderUnreadReports > 0) {
                        badge = {
                          count: commanderUnreadReports,
                          label: t('commander.pendingReports', { count: commanderUnreadReports }),
                          tone: 'bg-primary text-primary-foreground',
                          dotTone: 'bg-primary',
                        }
                      } else if (item.page === 'inbox' && unreadInbox > 0) {
                        badge = {
                          count: unreadInbox,
                          label: t('nav.unread', { count: unreadInbox }),
                          tone: 'oa-inbox-unread-count',
                          dotTone: 'oa-inbox-unread-dot',
                        }
                      } else if (item.page === 'portfolio' && pendingPush > 0) {
                        badge = {
                          count: pendingPush,
                          label: t('nav.pendingPush', { count: pendingPush }),
                          tone: 'bg-info text-info-foreground',
                          dotTone: 'bg-info',
                        }
                      }
                      const handleClick = () => {
                        setSidebar(item.page === 'chat' ? 'quick-start' : sec)
                        openOrFocus(item.defaultTab)
                        handleNavigateFromRail()
                      }
                      const label = t(item.labelKey)
                      const control = (
                        <button
                          key={compactRail ? undefined : item.page}
                          type="button"
                          onClick={handleClick}
                          aria-label={label}
                          aria-current={isActive ? 'page' : undefined}
                          className={`oa-nav-item relative flex items-center rounded-md text-left transition-colors ${
                            !desktopStatic
                              ? 'min-h-10 gap-2.5 px-2.5 py-1 text-[13px] leading-[18px] md:min-h-8'
                              : compactRail
                                ? denseRail
                                  ? 'md:h-[26px] md:w-7 md:min-h-[26px] md:min-w-7 md:gap-0 md:p-0'
                                  : 'md:size-7 md:min-h-7 md:min-w-7 md:gap-0 md:p-0'
                                : denseRail
                                  ? 'md:h-[26px] md:min-h-[26px] md:w-full md:gap-1.5 md:py-0 md:pl-0 md:pr-2 text-[12px]'
                                  : 'md:h-7 md:min-h-7 md:w-full md:gap-1.5 md:py-0 md:pl-0 md:pr-2 text-[13px] leading-[18px]'
                          } ${
                            compactRail
                              ? isActive
                                ? 'bg-sidebar-foreground/10 text-sidebar-foreground'
                                : 'text-sidebar-foreground/70 hover:bg-sidebar-foreground/6 hover:text-sidebar-foreground'
                              : isActive
                                ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                                : 'text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
                          }`}
                        >
                          {isActive && !compactRail && <SelectionIndicator />}
                          <span
                            className={`oa-nav-icon relative flex shrink-0 items-center justify-center ${
                              desktopStatic
                                ? denseRail ? 'h-[26px] w-7' : 'size-7'
                                : 'h-[18px] w-[18px]'
                            }`}
                          >
                            <Icon size={denseRail ? 14 : 15} strokeWidth={1.75} />
                          </span>
                          <span className={`flex-1 truncate ${compactRail ? 'md:hidden' : ''}`}>{label}</span>
                          {badge !== null && (
                            compactRail ? (
                              <span
                                role="status"
                                aria-label={badge.label}
                                data-testid={`compact-badge-dot-${item.page}`}
                                className={`pointer-events-none absolute right-[4px] top-[4px] size-[7px] rounded-full ring-2 ring-sidebar ${badge.dotTone}`}
                              />
                            ) : (
                              <span
                                aria-label={badge.label}
                                className={`flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1.5 text-[10px] leading-[14px] font-semibold tabular-nums ${badge.tone}`}
                              >
                                {badge.count > 99 ? '99+' : badge.count}
                              </span>
                            )
                          )}
                        </button>
                      )
                      if (compactRail) {
                        return (
                          <Tooltip key={item.page}>
                            <TooltipTrigger render={control} />
                            <TooltipContent side="right" sideOffset={6}>
                              {badge ? `${label} · ${badge.label}` : label}
                            </TooltipContent>
                          </Tooltip>
                        )
                      }
                      return control
                    })}
                  </div>
                )}
              </div>
            )
          })}
          <div className={`mt-2.5 flex flex-col gap-1 border-t border-sidebar-border/60 pt-2.5 ${compactRail ? 'md:w-7' : ''}`}>
            {harnesses.map(mode => (
              <ChatWorkspaceSection key={mode} mode={mode} placement="navigation" compact={compactRail} onNavigate={handleNavigateFromRail} />
            ))}
          </div>
        </nav>

        {/* Application controls pinned to the bottom of the rail. Left-anchored at 6px (`px-1.5`)
            with constant top border + 6px vertical padding so the Alice avatar never shifts
            by even 1px between collapsed, hover-peek, and pinned states. */}
        <div className={`shrink-0 border-t px-1.5 ${denseRail ? 'py-1' : 'py-1.5'} ${compactRail ? 'border-transparent' : 'border-border/55'}`}>
          <ActivityBarUtilityMenu
            compactRail={compactRail}
            denseRail={denseRail}
            connectorWarnings={connectorWarnings}
            connectorsActive={selectedSidebar === 'connectors'}
            onOpenConnectors={() => {
              setSidebar('connectors')
              openOrFocus({ kind: 'connectors', params: {} })
              handleNavigateFromRail()
            }}
            onOpenSettings={() => {
              setSidebar('settings')
              openOrFocus({ kind: 'settings', params: { category: 'general' } })
              handleNavigateFromRail()
              if (updateGuidanceCount > 0) focusVersionOverviewAfterNavigation()
            }}
          />
        </div>
    </>
  )

  const railLayoutMode = isCollapsedSlot ? 'compact' : narrowRail ? 'narrow' : 'full'

  const desktopSlotWidthClass = isCollapsedSlot
    ? 'md:w-[var(--oa-rail-compact-width,40px)]'
    : narrowRail
      ? 'md:w-[232px]'
      : 'md:w-[260px]'

  const desktopAsideWidthClass = isHoverPeeking
    ? 'md:w-[260px]'
    : compactRail
      ? 'md:w-[var(--oa-rail-compact-width,40px)]'
      : narrowRail
        ? 'md:w-[232px]'
        : 'md:w-[260px]'

  const mobileRailClassName = `
    w-[280px] h-full flex flex-col shrink-0
    bg-sidebar border-r border-sidebar-border/70
  `

  if (desktopStatic) {
    return (
      <div
        data-testid="activity-bar-slot"
        data-rail-slot={railLayoutMode}
        className={`relative h-full shrink-0 ${desktopSlotWidthClass} ${
          isHoverPeeking ? 'z-50' : 'z-20'
        } transition-[width] duration-150 [transition-timing-function:var(--motion-ease-out)] motion-reduce:transition-none`}
      >
        <aside
          ref={desktopAsideRef}
          id="activity-bar"
          data-testid="activity-bar"
          data-rail-layout={railLayoutMode}
          data-rail-peek={isHoverPeeking ? 'true' : undefined}
          onPointerEnter={handleDesktopPointerEnter}
          onPointerLeave={handleDesktopPointerLeave}
          onKeyDown={(e) => {
            if (
              e.key === 'Escape' &&
              isHoverPeeking &&
              !hasActivePopupInsideRail(desktopAsideRef.current)
            ) {
              e.stopPropagation()
              dismissHoverPeek()
            }
          }}
          className={`w-[280px] ${desktopAsideWidthClass} md:absolute md:top-0 md:bottom-[var(--oa-shell-card-inset,6px)] md:left-0 md:h-auto flex flex-col overflow-x-clip border-r-0 bg-sidebar ${
            isHoverPeeking
              ? 'md:rounded-r-[var(--oa-shell-card-radius,10px)] ring-1 ring-sidebar-border shadow-[14px_0_36px_-8px_rgba(0,0,0,0.45)]'
              : ''
          } transition-[width,box-shadow] duration-150 [transition-timing-function:var(--motion-ease-out)] motion-reduce:transition-none`}
        >
          {railContent}
        </aside>
      </div>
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
        style={window.openAlice?.windowChrome?.platform === 'darwin' ? { paddingTop: 36 } : undefined}
        className={`${mobileRailClassName} max-w-[85vw] gap-0 overflow-hidden rounded-r-[20px] p-0 motion-reduce:animate-none motion-reduce:transition-none data-[side=left]:w-[280px] data-[side=left]:max-w-[85vw] sm:max-w-[85vw]`}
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
