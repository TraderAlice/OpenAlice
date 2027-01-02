import { type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

/** One office in the primary navigation, not a tree of all Workspaces. */
export function HarnessNavigationGroup({ title, compact, compactIcon, active, newLabel, showNewAction = true, onOpen, menu, children }: {
  title: string
  compact: boolean
  compactIcon: ReactNode
  active: boolean
  newLabel: string
  showNewAction?: boolean
  onOpen: () => void
  menu: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const label = t('nav.harnessLabel', { name: title })
  if (compact) {
    return (
      <Tooltip>
        <TooltipTrigger render={<button type="button" aria-label={label} aria-current={active ? 'page' : undefined} onClick={onOpen}
          className={`oa-nav-item flex size-7 min-h-7 min-w-7 items-center justify-center rounded-md transition-colors ${active ? 'bg-sidebar-foreground/10 text-sidebar-foreground' : 'text-sidebar-foreground/70 hover:bg-sidebar-foreground/6 hover:text-sidebar-foreground'}`} />}>
          {compactIcon}
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={6}>{label}</TooltipContent>
      </Tooltip>
    )
  }
  return (
    <section aria-label={label} className="min-w-0">
      <div className={`oa-harness-nav-header flex min-h-10 items-center rounded-md md:h-7 md:min-h-7 ${active ? 'bg-sidebar-accent' : 'hover:bg-sidebar-accent/60'}`}>
        <button type="button" aria-label={label} aria-current={active ? 'page' : undefined} onClick={onOpen}
          className={`oa-nav-item flex min-h-10 min-w-0 flex-1 items-center gap-1.5 rounded-md pl-0 pr-2 text-left text-[13px] leading-[18px] md:h-7 md:min-h-7 ${active ? 'text-foreground' : 'text-sidebar-foreground/75 hover:text-foreground'}`}>
          <span className="oa-nav-icon flex size-7 shrink-0 items-center justify-center">{compactIcon}</span>
          <span className="truncate">{title}</span>
        </button>
        <div className="oa-harness-nav-actions flex shrink-0 items-center pr-0.5">
          {menu}
          {showNewAction && <button type="button" aria-label={`${title}: ${newLabel}`} title={newLabel} onClick={onOpen}
            className="oa-icon-action flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground">
            <Plus size={14} aria-hidden />
          </button>}
        </div>
      </div>
      <div className="oa-harness-nav-children ml-3.5 min-w-0 pb-1.5 pt-0.5">{children}</div>
    </section>
  )
}
