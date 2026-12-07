import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, ArrowUpRight, MessagesSquare, Pause } from 'lucide-react'
import { PageTopBar } from '../components/PageTopBar'
import { Skeleton } from '../components/StateViews'
import { Button } from '../components/ui/button'
import type { SessionRecord, Workspace } from '../components/workspace/api'
import { workspaceDisplayTitle } from '../components/workspace/display'
import { useWorkspaces } from '../contexts/workspaces-context'
import { AgentRuntimeIcon } from '../lib/agentRuntimeIcon'
import { useBetaFeatures } from '../live/beta-features'
import { useThreadsState } from '../live/threads-state'
import { useWorkspace } from '../tabs/store'
import type { ViewSpec, WorkspaceSource } from '../tabs/types'

const TEMPLATE_SOURCE: Readonly<Record<string, WorkspaceSource>> = {
  chat: 'chat',
  'auto-quant-v2': 'auto-quant',
  'auto-prediction': 'prediction',
}

export interface ManagedThreadRow {
  readonly wsId: string
  readonly workspaceLabel: string
  readonly source: WorkspaceSource
  readonly session: SessionRecord
  readonly title: string
  readonly running: boolean
  readonly activityAt: number
}

function parseTimestamp(value: string | undefined): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function normalizeQuery(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase()
}

export function collectManagedThreads(
  workspaces: readonly Workspace[],
  includeAutoPrediction: boolean,
): ManagedThreadRow[] {
  const rows: ManagedThreadRow[] = []
  for (const workspace of workspaces) {
    if (!workspace.template) continue
    if (workspace.template === 'auto-prediction' && !includeAutoPrediction) continue
    const source = TEMPLATE_SOURCE[workspace.template]
    if (!source) continue
    const workspaceLabel = workspaceDisplayTitle(workspace)
    for (const session of workspace.sessions) {
      if ((session.presence ?? 'active') !== 'active') continue
      const title = session.displayName?.trim() || session.title?.trim() || session.name
      rows.push({
        wsId: workspace.id,
        workspaceLabel,
        source,
        session,
        title,
        running: session.state === 'running',
        activityAt: Math.max(
          parseTimestamp(session.lastActiveAt),
          parseTimestamp(session.createdAt),
        ),
      })
    }
  }
  rows.sort((left, right) => {
    if (left.running !== right.running) return left.running ? -1 : 1
    if (left.activityAt !== right.activityAt) return right.activityAt - left.activityAt
    return left.wsId.localeCompare(right.wsId) || left.session.id.localeCompare(right.session.id)
  })
  return rows
}

function formatActivity(timestamp: number): string {
  if (!timestamp) return ''
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp))
  } catch {
    return ''
  }
}

export function ThreadsEntryPage({
  visible: _visible = true,
}: {
  spec?: Extract<ViewSpec, { kind: 'threads' }> | ViewSpec
  visible?: boolean
}) {
  const { t } = useTranslation()
  const ctx = useWorkspaces()
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const setSidebar = useWorkspace((s) => s.setSidebar)
  const autoPrediction = useBetaFeatures((s) => s.autoPrediction)
  const filter = useThreadsState((s) => s.filter)
  const searchQuery = useThreadsState((s) => s.searchQuery)
  const isLoading = !ctx.hasLoaded && ctx.listError === null

  const allThreads = useMemo(
    () => collectManagedThreads(ctx.workspaces, autoPrediction),
    [autoPrediction, ctx.workspaces],
  )
  const effectiveFilter = !autoPrediction && filter === 'prediction' ? 'all' : filter
  const normalizedQuery = normalizeQuery(searchQuery)

  const visibleThreads = useMemo(() => {
    return allThreads.filter((row) => {
      if (effectiveFilter !== 'all' && row.source !== effectiveFilter) return false
      if (!normalizedQuery) return true
      return [
        row.title,
        row.session.title,
        row.session.displayName,
        row.session.name,
        row.session.agent,
        row.session.resumeId,
        row.workspaceLabel,
      ].some((field) => field?.normalize('NFKC').toLocaleLowerCase().includes(normalizedQuery))
    })
  }, [allThreads, effectiveFilter, normalizedQuery])

  const runningCount = useMemo(
    () => allThreads.filter((row) => row.running).length,
    [allThreads],
  )

  const openThread = (row: ManagedThreadRow) => {
    setSidebar('threads')
    openOrFocus({
      kind: 'workspace',
      params: { wsId: row.wsId, sessionId: row.session.id, source: row.source },
    })
  }

  const openQuickStart = () => {
    setSidebar('quick-start')
    openOrFocus({ kind: 'quick-start', params: {} })
  }

  const sourceLabel = (source: WorkspaceSource): string => {
    if (source === 'auto-quant') return t('nav.item.autoQuant')
    if (source === 'prediction') return t('nav.item.autoPrediction')
    return t('nav.generalChat')
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <PageTopBar
        title={t('threads.title')}
        actions={
          <div className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground tabular-nums">
            <span>{t('threads.totalCount', { count: allThreads.length })}</span>
            {runningCount > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-emerald-600 dark:text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
                {t('threads.runningCount', { count: runningCount })}
              </span>
            )}
          </div>
        }
      />

      {isLoading ? (
        <div
          role="status"
          aria-label={t('common.loading')}
          className="flex min-h-0 flex-1 flex-col gap-3 p-6"
        >
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-12 w-full max-w-2xl" />
          <Skeleton className="h-12 w-full max-w-2xl" />
        </div>
      ) : allThreads.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="flex max-w-md flex-col items-center gap-3 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-border/70 bg-secondary/60 text-muted-foreground">
              <MessagesSquare size={18} strokeWidth={1.75} aria-hidden />
            </div>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-foreground">{t('threads.emptyTitle')}</h2>
              <p className="text-xs leading-5 text-muted-foreground">
                {t('threads.emptyDescription')}
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-1 gap-1.5"
              onClick={openQuickStart}
            >
              <span>{t('threads.openQuickStart')}</span>
              <ArrowUpRight size={13} aria-hidden />
            </Button>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="mx-auto max-w-4xl space-y-3">
            <p className="text-xs text-muted-foreground">{t('threads.managementSubtitle')}</p>

            {visibleThreads.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/70 px-4 py-8 text-center text-xs text-muted-foreground">
                {normalizedQuery
                  ? t('threads.noMatchingThreads', { query: searchQuery.trim() })
                  : t('threads.emptyTitle')}
              </div>
            ) : (
              <ul className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-card/40">
                {visibleThreads.map((row) => {
                  const formattedTime = formatActivity(row.activityAt)
                  return (
                    <li
                      key={`${row.wsId}:${row.session.id}`}
                      className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-accent/40"
                    >
                      <button
                        type="button"
                        onClick={() => openThread(row)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            row.running ? 'bg-emerald-500' : 'bg-muted-foreground/35'
                          }`}
                          aria-hidden
                        />
                        <AgentRuntimeIcon agentId={row.session.agent} className="h-4 w-4 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium text-foreground">
                            {row.title}
                          </span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span>{sourceLabel(row.source)}</span>
                            <span aria-hidden>·</span>
                            <span className="truncate">{row.workspaceLabel}</span>
                            {formattedTime && (
                              <>
                                <span aria-hidden>·</span>
                                <span className="tabular-nums">{formattedTime}</span>
                              </>
                            )}
                          </span>
                        </span>
                      </button>

                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          row.running
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : 'bg-secondary text-muted-foreground'
                        }`}
                      >
                        {row.running ? t('threads.statusRunning') : t('threads.statusPaused')}
                      </span>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => openThread(row)}
                        >
                          {t('threads.openThread')}
                        </Button>
                        {row.running ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`${t('threads.pauseThread')}: ${row.title}`}
                            title={t('threads.pauseThread')}
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() => void ctx.pauseSession(row.wsId, row.session.id)}
                          >
                            <Pause size={13} aria-hidden />
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`${t('threads.archiveThread')}: ${row.title}`}
                            title={t('threads.archiveThread')}
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() => void ctx.setSessionPresence(row.wsId, row.session.resumeId, 'archived')}
                          >
                            <Archive size={13} aria-hidden />
                          </Button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
