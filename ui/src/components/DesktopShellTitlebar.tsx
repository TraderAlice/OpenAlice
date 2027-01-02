import { ArrowLeft, ArrowRight } from 'lucide-react'
import { useEffect, useState, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { PrimaryNavigationToggle } from './PrimaryNavigationToggle'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

interface DesktopShellTitlebarProps {
  readonly macDesktop: boolean
  readonly railCollapsed: boolean
  readonly onToggleRail: () => void
  readonly toggleRef?: Ref<HTMLButtonElement>
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly onGoBack: () => void
  readonly onGoForward: () => void
  readonly rightSlot?: ReactNode
}

/**
 * Orca-style 36px desktop shell titlebar.
 *
 * Shares `--sidebar` seamlessly with the left 40px/260px ActivityBar and the
 * 6px outer frame around the rounded content card. On macOS, native traffic
 * lights sit at `{ x: 16, y: 12 }` inside the leading 80px zone so the
 * collapsed left icon rail stays 40px slim below `y = 36px` and clicking window
 * controls never triggers rail hover-peek.
 */
export function DesktopShellTitlebar({
  macDesktop,
  railCollapsed,
  onToggleRail,
  toggleRef,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  rightSlot,
}: DesktopShellTitlebarProps) {
  const { t } = useTranslation()
  const [macFullScreen, setMacFullScreen] = useState(false)

  useEffect(() => {
    if (!macDesktop) {
      setMacFullScreen(false)
      return
    }
    const unsubscribe = window.openAlice?.windowChrome?.onFullScreenChange?.(setMacFullScreen)
    return () => unsubscribe?.()
  }, [macDesktop])

  const showMacTrafficLightSpacer = macDesktop && !macFullScreen

  return (
    <header
      data-testid="desktop-shell-titlebar"
      className="oa-shell-titlebar hidden h-9 min-h-9 shrink-0 select-none items-center justify-between gap-2 bg-sidebar px-1.5 text-sidebar-foreground md:flex"
    >
      <div className="oa-shell-titlebar-controls flex h-full shrink-0 items-center gap-1">
        {showMacTrafficLightSpacer && (
          <div
            data-testid="mac-traffic-lights-spacer"
            aria-hidden="true"
            className="w-[74px] shrink-0"
          />
        )}

        <PrimaryNavigationToggle
          ref={toggleRef}
          collapsed={railCollapsed}
          onToggle={onToggleRail}
        />

        <div className="flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={onGoBack}
                  disabled={!canGoBack}
                  aria-label={t('nav.goBack')}
                  className="inline-flex size-6 min-h-6 min-w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 disabled:pointer-events-none disabled:opacity-35"
                />
              }
            >
              <ArrowLeft size={13} strokeWidth={1.85} aria-hidden />
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('nav.goBack')}
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={onGoForward}
                  disabled={!canGoForward}
                  aria-label={t('nav.goForward')}
                  className="inline-flex size-6 min-h-6 min-w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 disabled:pointer-events-none disabled:opacity-35"
                />
              }
            >
              <ArrowRight size={13} strokeWidth={1.85} aria-hidden />
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('nav.goForward')}
            </TooltipContent>
          </Tooltip>
        </div>

        {!railCollapsed && (
          <span
            data-testid="shell-titlebar-app-name"
            className="ml-0.5 px-1 text-[13px] font-semibold leading-none tracking-[-0.01em] text-sidebar-foreground/90"
          >
            OpenAlice
          </span>
        )}
      </div>

      {rightSlot ? (
        <div className="oa-shell-titlebar-controls flex min-w-0 items-center gap-1.5">
          {rightSlot}
        </div>
      ) : null}
    </header>
  )
}
