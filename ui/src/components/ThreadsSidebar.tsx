import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, X } from 'lucide-react'
import { useBetaFeatures } from '../live/beta-features'
import { useThreadsState, type ThreadsHarnessFilter } from '../live/threads-state'
import { ChatWorkspaceSection } from './workspace/ChatWorkspaceSection'
import { Button } from './ui/button'
import { inputClass } from './form'

type ThreadsHarnessMode = 'chat' | 'auto-quant' | 'prediction'

export function ThreadsSidebar({ onNavigate }: { onNavigate?: () => void } = {}) {
  const { t } = useTranslation()
  const autoPrediction = useBetaFeatures((s) => s.autoPrediction)
  const filter = useThreadsState((s) => s.filter)
  const searchQuery = useThreadsState((s) => s.searchQuery)
  const setFilter = useThreadsState((s) => s.setFilter)
  const setSearchQuery = useThreadsState((s) => s.setSearchQuery)

  const effectiveFilter: ThreadsHarnessFilter = !autoPrediction && filter === 'prediction'
    ? 'all'
    : filter

  useEffect(() => {
    if (!autoPrediction && filter === 'prediction') {
      setFilter('all')
    }
  }, [autoPrediction, filter, setFilter])

  const filterOptions: readonly { value: ThreadsHarnessFilter; label: string }[] = [
    { value: 'all', label: t('threads.filterAll' as never, { defaultValue: 'All' }) },
    { value: 'chat', label: t('nav.generalChat') },
    { value: 'auto-quant', label: t('nav.item.autoQuant') },
    ...(autoPrediction
      ? [{ value: 'prediction' as const, label: t('nav.item.autoPrediction') }]
      : []),
  ]

  const activeModes: readonly ThreadsHarnessMode[] = effectiveFilter === 'all'
    ? (autoPrediction ? ['chat', 'auto-quant', 'prediction'] : ['chat', 'auto-quant'])
    : [effectiveFilter]

  const searchPlaceholder = t('threads.searchPlaceholder' as never, {
    defaultValue: 'Search threads…',
  })

  return (
    <div className="flex h-full min-h-0 flex-col py-1">
      <div className="shrink-0 space-y-1.5 px-2 pb-2 pt-1">
        <div
          role="group"
          aria-label={t('threads.filterLabel' as never, { defaultValue: 'Filter threads' })}
          className="flex flex-wrap items-center gap-1"
        >
          {filterOptions.map((option) => {
            const active = effectiveFilter === option.value
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(option.value)}
                className={`min-h-6 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-foreground'
                }`}
              >
                {option.label}
              </button>
            )
          })}
        </div>

        <div className="relative">
          <Search
            size={13}
            strokeWidth={1.8}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/55"
          />
          <input
            type="text"
            role="searchbox"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className={`${inputClass} bg-background/65 pl-7.5 pr-7 text-[11px]`}
          />
          {searchQuery && (
            <Button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label={t('threads.clearSearch' as never, { defaultValue: 'Clear search' })}
              variant="ghost"
              size="icon-xs"
              className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground/55"
            >
              <X size={12} strokeWidth={1.8} aria-hidden />
            </Button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-border/50">
        {activeModes.map((mode) => (
          <div
            key={mode}
            data-threads-section={mode}
            className={activeModes.length === 1
              ? 'flex h-full min-h-0 flex-col'
              : 'min-w-0 border-b border-border/60 last:border-b-0'}
          >
            <ChatWorkspaceSection
              mode={mode}
              placement="sidebar"
              searchQuery={searchQuery}
              onNavigate={onNavigate}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
