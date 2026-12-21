import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  GitFork,
  KeyRound,
  LoaderCircle,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Rss,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import {
  newsfeedApi,
  type PullNewsfeedResponse,
  type UnifiedNewsfeedCatalogItem,
  type UnifiedRssFeedCatalogItem,
  type VerifyNewsScriptReport,
} from '../api/newsfeed'
import { listWorkspaces, type Workspace } from '../components/workspace/api'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { PageHeader } from '../components/PageHeader'
import { SegmentedControl } from '../components/SegmentedControl'
import { Toggle } from '../components/Toggle'
import { CenteredLoading } from '../components/StateViews'
import { Button } from '../components/ui/button'
import { inputClass } from '../components/form'
import { useNewsfeedCatalog } from '../live/newsfeed-catalog'
import { useWorkspace } from '../tabs/store'

function landingKindForWorkspace(ws: Workspace | undefined): 'chat-landing' | 'auto-quant-landing' | 'auto-prediction-landing' {
  if (!ws) return 'chat-landing'
  if (ws.template?.includes('auto-quant')) return 'auto-quant-landing'
  if (ws.template?.includes('prediction')) return 'auto-prediction-landing'
  return 'chat-landing'
}

function buildNewNewsScraperPrompt(topic: string): string {
  const target = topic.trim()
  const headline = target
    ? `Build and register a custom Newsfeed hot scraper for "${target}" in this Workspace.`
    : 'Build and register a custom Newsfeed hot scraper in this Workspace.'
  return [
    headline,
    '',
    'Follow the `market-data` skill (`references/custom-newsfeed.md`):',
    '1. Write a TypeScript (`.ts`) or Python (`.py`) Stdio JSON / NDJSON v1 news scraper under `newsfeeds/` in this Workspace:',
    '   - Default `poll` mode: read `{ protocol: 1, method, params }` from `stdin` and output `{ ok: true, data: { items, cursor?, nextPollMs? } }` with Unix-ms `publishedAt`, `title`, `content`, `url`, `categories`, `symbols`, `importance`, `sentiment`.',
    '   - Or `stream` mode (`getConfig` -> `{ mode: "stream" }`): emit NDJSON `{ type: "items", items, cursor }` frames over `stdout` for WebSocket/SSE push feeds.',
    '2. Verify it with `alice newsfeed verify --entry newsfeeds/<file>`.',
    '3. Register it with `alice newsfeed register --id <sourceId> --entry newsfeeds/<file> --display-name "<Name>"`.',
    '4. Trigger an initial archive ingest with `alice newsfeed pull --id <sourceId>`.',
  ].join('\n')
}

function buildNewsRepairPrompt(item: UnifiedNewsfeedCatalogItem, forkedEntry?: string): string {
  const entry = forkedEntry ?? item.entry ?? `newsfeeds/${item.id}.ts`
  const err = item.health.lastError
  const lines = [
    `Inspect and customize/repair the Newsfeed hot-scraper script "${item.id}" (${item.displayName}).`,
    `- Source ID: ${item.id}`,
    `- Script path (in this Workspace): ${entry}`,
  ]
  if (err?.message) {
    lines.push(`- Last error (${err.method}): ${err.message}`)
  }
  if (err?.stderr) {
    lines.push('', 'Stderr excerpt:', '```', err.stderr.slice(0, 1200), '```')
  }
  lines.push(
    '',
    `Edit \`${entry}\`, verify with \`alice newsfeed verify --entry ${entry}\`, and run \`alice newsfeed pull --id ${item.id}\` once all checks pass.`,
  )
  return lines.join('\n')
}

function formatRelativeAge(iso: string | undefined): string | null {
  if (!iso) return null
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return null
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '<1m'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  return `${Math.floor(diffHr / 24)}d`
}

function isValidHttpFeedUrl(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function HealthBadge({
  enabled,
  active,
  health,
}: {
  enabled: boolean
  active: boolean
  health: UnifiedNewsfeedCatalogItem['health']
}) {
  const { t } = useTranslation()
  if (!enabled) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
        <span className="size-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
        {t('market.datafeedDisabled')}
      </span>
    )
  }
  if (health.status === 'broken') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-[11px] font-medium text-destructive">
        <span className="size-1.5 rounded-full bg-destructive" aria-hidden />
        {t('market.datafeedBroken')}
      </span>
    )
  }
  if (health.status === 'healthy' && active) {
    const age = formatRelativeAge(health.lastSuccessAt)
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-success/12 px-2 py-0.5 text-[11px] font-medium text-success">
        <span className="size-1.5 rounded-full bg-success" aria-hidden />
        {t('market.datafeedHealthy')}
        {age ? ` · ${age}` : ''}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      <span className="size-1.5 rounded-full bg-muted-foreground/60" aria-hidden />
      {t('market.datafeedIdle')}
    </span>
  )
}

function ErrorDetails({ health }: { health: UnifiedNewsfeedCatalogItem['health'] }) {
  const { t } = useTranslation()
  const err = health.lastError
  if (health.status !== 'broken' || !err) return null
  return (
    <details className="mt-2.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px]">
      <summary className="cursor-pointer font-medium text-destructive select-none">
        {t('market.datafeedErrorSummary', { method: err.method, message: err.message })}
      </summary>
      {err.stderr && (
        <div className="mt-2">
          <pre className="max-h-40 overflow-auto rounded bg-background/80 p-2 font-mono text-[11px] leading-relaxed text-foreground/85 whitespace-pre-wrap">
            {err.stderr}
          </pre>
        </div>
      )}
    </details>
  )
}

type ModalMode =
  | { kind: 'new-scraper' }
  | { kind: 'fork'; item: UnifiedNewsfeedCatalogItem }
  | null

type ScriptFilterMode = 'all' | 'builtin' | 'workspace'

export function MarketNewsfeedsPage() {
  const { t } = useTranslation()
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const setSidebar = useWorkspace((s) => s.setSidebar)
  const {
    enabled: masterEnabled,
    intervalMinutes,
    retentionDays,
    sources,
    rssFeeds,
    loading,
    loaded,
    error,
    refresh,
    updateSettings,
    toggleSource,
    forkBuiltin,
    restoreBuiltin,
    unregisterSource,
    pullSource,
    pullAll,
    upsertRss,
    removeRss,
  } = useNewsfeedCatalog()

  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [pullingAll, setPullingAll] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [verifyResults, setVerifyResults] = useState<Record<string, { ok: boolean; report?: VerifyNewsScriptReport; error?: string }>>({})
  const [pullResults, setPullResults] = useState<Record<string, PullNewsfeedResponse>>({})
  const [confirmRemoveScriptId, setConfirmRemoveScriptId] = useState<string | null>(null)
  const [confirmRemoveRss, setConfirmRemoveRss] = useState<UnifiedRssFeedCatalogItem | null>(null)
  const [scriptFilter, setScriptFilter] = useState<ScriptFilterMode>('all')

  // RSS add form
  const [rssName, setRssName] = useState('')
  const [rssSource, setRssSource] = useState('')
  const [rssUrl, setRssUrl] = useState('')
  const [rssUrlTouched, setRssUrlTouched] = useState(false)
  const [addingRss, setAddingRss] = useState(false)

  // Local controlled drafts for retention / interval
  const [retentionInput, setRetentionInput] = useState(String(retentionDays))
  const [intervalInput, setIntervalInput] = useState(String(intervalMinutes))
  useEffect(() => { setRetentionInput(String(retentionDays)) }, [retentionDays])
  useEffect(() => { setIntervalInput(String(intervalMinutes)) }, [intervalMinutes])

  // Native <dialog> modal state
  const [modal, setModal] = useState<ModalMode>(null)
  const [selectedWsId, setSelectedWsId] = useState('')
  const [forkEntry, setForkEntry] = useState('')
  const [newTopic, setNewTopic] = useState('')
  const [modalSubmitting, setModalSubmitting] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const dialogTitleId = useId()
  const baseId = useId()

  useEffect(() => {
    void listWorkspaces()
      .then((list) => {
        setWorkspaces(list)
        setSelectedWsId((prev) => prev || list[0]?.id || '')
      })
      .catch(() => undefined)
  }, [])

  // Synchronize native <dialog> modal via showModal() / close()
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (modal) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close()
      } else {
        dialog.removeAttribute('open')
      }
    }
  }, [modal])

  // Progressive fallback for `<dialog closedby="any">` on browsers without native closedBy
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || !modal) return
    if ('closedBy' in HTMLDialogElement.prototype) return
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect()
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }
    let pressedOutside = false
    const onDown = (e: PointerEvent) => { pressedOutside = outside(e) }
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) setModal(null)
    }
    dialog.addEventListener('pointerdown', onDown)
    dialog.addEventListener('pointerup', onUp)
    return () => {
      dialog.removeEventListener('pointerdown', onDown)
      dialog.removeEventListener('pointerup', onUp)
    }
  }, [modal])

  const builtinCount = useMemo(
    () => sources.filter((s) => s.origin === 'builtin').length,
    [sources],
  )
  const workspaceCount = useMemo(
    () => sources.filter((s) => s.origin === 'workspace' || s.overridden).length,
    [sources],
  )
  const filteredScriptSources = useMemo(() => {
    if (scriptFilter === 'builtin') return sources.filter((s) => s.origin === 'builtin')
    if (scriptFilter === 'workspace') return sources.filter((s) => s.origin === 'workspace' || s.overridden)
    return sources
  }, [sources, scriptFilter])

  const brokenCount = useMemo(
    () =>
      sources.filter((s) => s.enabled && s.health.status === 'broken').length +
      rssFeeds.filter((f) => f.enabled && f.health.status === 'broken').length,
    [sources, rssFeeds],
  )

  const launchWorkspaceSession = (wsId: string, prompt: string) => {
    const ws = workspaces.find((w) => w.id === wsId)
    const kind = landingKindForWorkspace(ws)
    setSidebar?.(kind === 'auto-quant-landing' ? 'auto-quant' : kind === 'auto-prediction-landing' ? 'prediction' : 'chat')
    openOrFocus({
      kind,
      params: { targetWsId: wsId, initialPrompt: prompt },
    })
  }

  const handleToggle = async (id: string, next: boolean) => {
    setBusyId(id)
    setActionError(null)
    try {
      await toggleSource(id, next)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleVerify = async (item: UnifiedNewsfeedCatalogItem) => {
    setBusyId(item.id)
    setActionError(null)
    try {
      const res = await newsfeedApi.verifySource(item.id, {
        ...(item.defaultSampleSymbol ? { symbol: item.defaultSampleSymbol } : {}),
      })
      setVerifyResults((prev) => ({ ...prev, [item.id]: res }))
      await refresh({ silent: true, force: true })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setVerifyResults((prev) => ({ ...prev, [item.id]: { ok: false, error: msg } }))
    } finally {
      setBusyId(null)
    }
  }

  const handlePullOne = async (id: string) => {
    setBusyId(id)
    setActionError(null)
    try {
      const res = await pullSource(id)
      setPullResults((prev) => ({ ...prev, [id]: res }))
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handlePullAll = async () => {
    setPullingAll(true)
    setActionError(null)
    try {
      await pullAll()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setPullingAll(false)
    }
  }

  const handleRestore = async (item: UnifiedNewsfeedCatalogItem) => {
    setBusyId(item.id)
    setActionError(null)
    try {
      await restoreBuiltin(item.id)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleRemoveScript = async (id: string) => {
    setBusyId(id)
    setActionError(null)
    try {
      await unregisterSource(id)
      setConfirmRemoveScriptId(null)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const openForkModal = (item: UnifiedNewsfeedCatalogItem) => {
    setModalError(null)
    setForkEntry(`newsfeeds/${item.id}.ts`)
    if (!selectedWsId && workspaces[0]) setSelectedWsId(workspaces[0].id)
    setModal({ kind: 'fork', item })
  }

  const handleConfirmFork = async (openInAi: boolean) => {
    if (modal?.kind !== 'fork') return
    if (!selectedWsId) {
      setModalError(t('market.datafeedSelectWorkspaceRequired'))
      return
    }
    setModalSubmitting(true)
    setModalError(null)
    try {
      const forked = await forkBuiltin(modal.item.id, selectedWsId, {
        entry: forkEntry.trim() || `newsfeeds/${modal.item.id}.ts`,
      })
      const targetItem = modal.item
      setModal(null)
      if (openInAi) {
        launchWorkspaceSession(selectedWsId, buildNewsRepairPrompt(targetItem, forked.entry))
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err))
    } finally {
      setModalSubmitting(false)
    }
  }

  const handleRepairWithAi = (item: UnifiedNewsfeedCatalogItem) => {
    if (item.workspaceId) {
      launchWorkspaceSession(item.workspaceId, buildNewsRepairPrompt(item))
      return
    }
    openForkModal(item)
  }

  const handleLaunchNewScraper = () => {
    if (!selectedWsId) {
      setModalError(t('market.datafeedSelectWorkspaceRequired'))
      return
    }
    const prompt = buildNewNewsScraperPrompt(newTopic)
    setModal(null)
    setNewTopic('')
    launchWorkspaceSession(selectedWsId, prompt)
  }

  const rssUrlValid = isValidHttpFeedUrl(rssUrl)
  const showRssUrlError = rssUrlTouched && rssUrl.trim().length > 0 && !rssUrlValid
  const canSubmitRss = rssName.trim().length > 0 && rssSource.trim().length > 0 && rssUrlValid && !addingRss

  const handleAddRss = async (e: React.FormEvent) => {
    e.preventDefault()
    setRssUrlTouched(true)
    if (!canSubmitRss) return
    setAddingRss(true)
    setActionError(null)
    try {
      await upsertRss({
        name: rssName.trim(),
        source: rssSource.trim(),
        url: rssUrl.trim(),
        enabled: true,
      })
      setRssName('')
      setRssSource('')
      setRssUrl('')
      setRssUrlTouched(false)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setAddingRss(false)
    }
  }

  if (!loaded && loading) {
    return (
      <div className="flex flex-1 flex-col min-h-0">
        <PageHeader title={t('market.newsfeedsTitle')} description={t('market.newsfeedsSubtitle')} />
        <CenteredLoading />
      </div>
    )
  }

  return (
    <div className="flex flex-1 flex-col min-h-0 min-w-0">
      <PageHeader
        title={t('market.newsfeedsTitle')}
        description={t('market.newsfeedsSubtitle')}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void refresh({ force: true })}
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden />
              {t('market.newsfeedRefresh')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pullingAll || !masterEnabled}
              onClick={() => void handlePullAll()}
            >
              {pullingAll ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <Download className="size-3.5" aria-hidden />}
              {t('market.newsfeedPullAll')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setModalError(null)
                if (!selectedWsId && workspaces[0]) setSelectedWsId(workspaces[0].id)
                setModal({ kind: 'new-scraper' })
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              {t('market.newsfeedNewScraper')}
            </Button>
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 md:px-8 py-5 space-y-6">
        <div className="mx-auto max-w-[960px] space-y-6">
          {(error || actionError) && (
            <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/8 px-3.5 py-2.5 text-[13px] text-destructive">
              <AlertTriangle className="size-4 shrink-0 mt-0.5" aria-hidden />
              <div className="min-w-0 flex-1">{actionError ?? error}</div>
            </div>
          )}

          {brokenCount > 0 && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3.5 py-2.5 text-[13px]">
              <div className="flex items-center gap-2 text-destructive font-medium">
                <AlertTriangle className="size-4 shrink-0" aria-hidden />
                <span>{t('market.newsfeedBrokenBanner', { count: brokenCount })}</span>
              </div>
            </div>
          )}

          {/* Master Collection & Archive Settings */}
          <section className="rounded-lg border border-border/70 bg-card px-4 py-3.5 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-[14px] font-semibold text-foreground">{t('market.newsfeedMasterLabel')}</h2>
                <p className="text-[12px] text-muted-foreground mt-0.5">{t('market.newsfeedMasterDesc')}</p>
              </div>
              <Toggle
                checked={masterEnabled}
                onChange={(next) => void updateSettings({ enabled: next })}
                ariaLabel={t('market.newsfeedMasterLabel')}
              />
            </div>

            <div className={`grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border/50 ${!masterEnabled ? 'opacity-50 pointer-events-none' : ''}`}>
              <div>
                <label htmlFor={`${baseId}-retention`} className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.newsfeedRetentionDays')}
                </label>
                <input
                  id={`${baseId}-retention`}
                  type="number"
                  min={1}
                  max={365}
                  value={retentionInput}
                  onChange={(e) => setRetentionInput(e.target.value)}
                  onBlur={() => {
                    const n = Math.max(1, Math.trunc(Number(retentionInput) || 7))
                    setRetentionInput(String(n))
                    if (n !== retentionDays) void updateSettings({ retentionDays: n })
                  }}
                  className={`${inputClass} h-8 text-xs`}
                />
              </div>
              <div>
                <label htmlFor={`${baseId}-rss-interval`} className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.newsfeedRssIntervalMin')}
                </label>
                <input
                  id={`${baseId}-rss-interval`}
                  type="number"
                  min={1}
                  max={1440}
                  value={intervalInput}
                  onChange={(e) => setIntervalInput(e.target.value)}
                  onBlur={() => {
                    const n = Math.max(1, Math.trunc(Number(intervalInput) || 10))
                    setIntervalInput(String(n))
                    if (n !== intervalMinutes) void updateSettings({ intervalMinutes: n })
                  }}
                  className={`${inputClass} h-8 text-xs`}
                />
              </div>
            </div>
          </section>

          {/* ==================== 1. Unified Script Newsfeeds ==================== */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-[14px] font-semibold text-foreground">{t('market.newsfeedsScriptsHeading')}</h2>
                <p className="text-[12px] text-muted-foreground mt-0.5">
                  {t('market.newsfeedsScriptsDesc')}
                </p>
              </div>
              <SegmentedControl<ScriptFilterMode>
                value={scriptFilter}
                onChange={setScriptFilter}
                ariaLabel={t('market.newsfeedsFilterAria')}
                options={[
                  { value: 'all', label: `${t('market.datafeedFilterAll')} (${sources.length})` },
                  { value: 'builtin', label: `${t('market.datafeedFilterBuiltin')} (${builtinCount})` },
                  { value: 'workspace', label: `${t('market.datafeedFilterWorkspace')} (${workspaceCount})` },
                ]}
              />
            </div>

            {filteredScriptSources.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/70 bg-card/40 px-4 py-6 text-center text-[13px] text-muted-foreground">
                {t('market.datafeedScriptsFilterEmpty')}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5">
                {filteredScriptSources.map((item) => {
                  const busy = busyId === item.id
                  const vRes = verifyResults[item.id]
                  const pRes = pullResults[item.id]
                  const needsKey = item.requiresApiKey === 'fmp' && item.apiKeyConfigured === false
                  const isBuiltin = item.origin === 'builtin'
                  const wsLabel = item.workspaceTag ?? item.workspaceId
                  const pollSec = Math.max(15, Math.round(item.pollIntervalMs / 1000))

                  return (
                    <div
                      key={item.id}
                      data-testid={`newsfeed-card-${item.id}`}
                      className="rounded-lg border border-border/70 bg-card px-4 py-3.5 transition-colors"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-foreground">{item.displayName}</span>
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                              {item.id}
                            </code>
                            {isBuiltin && !item.overridden && (
                              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                {t('market.datafeedBadgeBuiltin')}
                              </span>
                            )}
                            {isBuiltin && item.overridden && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                                <GitFork className="size-3" aria-hidden />
                                {t('market.datafeedOverriddenBadge', { workspace: wsLabel ?? 'workspace' })}
                              </span>
                            )}
                            {!isBuiltin && (
                              <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-medium text-accent-foreground">
                                {t('market.datafeedBadgeWorkspace', { workspace: wsLabel ?? 'unknown' })}
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 rounded-full border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                              {item.mode === 'stream' && <Radio className="size-3 text-success" aria-hidden />}
                              {item.mode === 'stream'
                                ? t('market.newsfeedModeStream')
                                : t('market.newsfeedModePoll', { sec: pollSec })}
                            </span>
                            <HealthBadge enabled={item.enabled} active={item.active} health={item.health} />
                            {needsKey && (
                              <button
                                type="button"
                                onClick={() => openOrFocus({ kind: 'settings', params: { category: 'market-data' } })}
                                className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning hover:bg-warning/15"
                              >
                                <KeyRound className="size-3" aria-hidden />
                                {t('market.datafeedApiKeyNeeded')}
                              </button>
                            )}
                            {item.workspaceMissing && (
                              <span className="rounded-full bg-destructive/12 px-2 py-0.5 text-[11px] font-medium text-destructive">
                                {t('market.datafeedWorkspaceMissing')}
                              </span>
                            )}
                          </div>

                          {item.description && (
                            <p className="mt-1 text-[12px] text-muted-foreground leading-relaxed">{item.description}</p>
                          )}

                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            {item.entry && (
                              <span className="font-mono text-foreground/75">{item.entry}</span>
                            )}
                            {item.supportsWatchlist && (
                              <span className="rounded bg-muted/70 px-1.5 py-0.5 text-[10px]">
                                {t('market.newsfeedSupportsWatchlist')}
                              </span>
                            )}
                            {item.supportsSearch && (
                              <span className="rounded bg-muted/70 px-1.5 py-0.5 text-[10px]">
                                {t('market.newsfeedSupportsSearch')}
                              </span>
                            )}
                            {item.categories.map((cat) => (
                              <span key={cat} className="rounded bg-muted/50 px-1.5 py-0.5 font-mono text-[10px]">
                                {cat}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={busy || needsKey || Boolean(item.workspaceMissing)}
                            aria-label={`${t('market.newsfeedPullOne')} ${item.displayName}`}
                            onClick={() => void handlePullOne(item.id)}
                          >
                            {busy ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : <Download className="size-3" aria-hidden />}
                            {t('market.newsfeedPullOne')}
                          </Button>

                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={busy || needsKey || Boolean(item.workspaceMissing)}
                            aria-label={`${t('market.datafeedVerify')} ${item.displayName}`}
                            onClick={() => void handleVerify(item)}
                          >
                            {busy ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : <Play className="size-3" aria-hidden />}
                            {t('market.datafeedVerify')}
                          </Button>

                          {(item.health.status === 'broken' || !isBuiltin) && !item.workspaceMissing && (
                            <Button
                              type="button"
                              variant={item.health.status === 'broken' ? 'secondary' : 'outline'}
                              size="xs"
                              disabled={busy}
                              aria-label={`${t('market.datafeedRepairAi')} ${item.displayName}`}
                              onClick={() => handleRepairWithAi(item)}
                            >
                              <Wrench className="size-3" aria-hidden />
                              {t('market.datafeedRepairAi')}
                            </Button>
                          )}

                          {isBuiltin && (
                            item.overridden ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={busy}
                                aria-label={`${t('market.datafeedRestoreOfficial')} ${item.displayName}`}
                                onClick={() => void handleRestore(item)}
                              >
                                <RotateCcw className="size-3" aria-hidden />
                                {t('market.datafeedRestoreOfficial')}
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={busy || workspaces.length === 0}
                                aria-label={`${t('market.datafeedForkCustomize')} ${item.displayName}`}
                                onClick={() => openForkModal(item)}
                              >
                                <GitFork className="size-3" aria-hidden />
                                {t('market.datafeedForkCustomize')}
                              </Button>
                            )
                          )}

                          {!isBuiltin && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={busy}
                              onClick={() => setConfirmRemoveScriptId(confirmRemoveScriptId === item.id ? null : item.id)}
                              aria-label={t('market.datafeedRemoveAria', { id: item.id })}
                            >
                              <Trash2 className="size-3 text-muted-foreground hover:text-destructive" aria-hidden />
                            </Button>
                          )}

                          <div className="pl-1">
                            <Toggle
                              checked={item.enabled}
                              disabled={busy}
                              onChange={(next) => void handleToggle(item.id, next)}
                              ariaLabel={item.displayName}
                            />
                          </div>
                        </div>
                      </div>

                      {confirmRemoveScriptId === item.id && !isBuiltin && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px]">
                          <span className="text-foreground">
                            {t('market.datafeedConfirmRemove', { id: item.id })}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmRemoveScriptId(null)}>
                              {t('common.cancel')}
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="xs"
                              disabled={busy}
                              onClick={() => void handleRemoveScript(item.id)}
                            >
                              {t('market.datafeedRemoveSourceOnly')}
                            </Button>
                          </div>
                        </div>
                      )}

                      {pRes && (
                        <div className="mt-2 flex items-center gap-1.5 rounded-md border border-success/30 bg-success/5 px-2.5 py-1.5 text-[12px] text-success">
                          <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
                          <span>{t('market.newsfeedPullDone', { fetched: pRes.fetched, ingested: pRes.ingested })}</span>
                        </div>
                      )}

                      {vRes && (
                        <div
                          className={`mt-2.5 flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-[12px] ${
                            vRes.ok
                              ? 'border-success/30 bg-success/5 text-success'
                              : 'border-destructive/30 bg-destructive/5 text-destructive'
                          }`}
                        >
                          {vRes.ok ? <CheckCircle2 className="size-3.5 shrink-0" aria-hidden /> : <AlertTriangle className="size-3.5 shrink-0" aria-hidden />}
                          <span className="min-w-0 flex-1 truncate">
                            {vRes.ok && vRes.report
                              ? t('market.newsfeedVerifyPassed', {
                                  count: vRes.report.itemCount,
                                  ms: vRes.report.checks.reduce((acc, c) => acc + c.durationMs, 0),
                                })
                              : vRes.error ?? vRes.report?.checks.find((c) => c.status === 'fail')?.message ?? t('market.datafeedVerifyFailed')}
                          </span>
                        </div>
                      )}

                      <ErrorDetails health={item.health} />
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* ==================== 2. Zero-Code RSS & Atom Subscriptions ==================== */}
          <section className="space-y-3 pt-2">
            <div>
              <h2 className="text-[14px] font-semibold text-foreground">{t('market.newsfeedsRssHeading')}</h2>
              <p className="text-[12px] text-muted-foreground mt-0.5">{t('market.newsfeedsRssDesc')}</p>
            </div>

            <form onSubmit={(e) => void handleAddRss(e)} className="rounded-lg border border-border/70 bg-card p-4 space-y-3">
              <h3 className="text-[13px] font-medium text-foreground">{t('market.newsfeedAddRssTitle')}</h3>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                <div>
                  <label htmlFor={`${baseId}-rss-name`} className="mb-1 block text-[12px] font-medium text-foreground">
                    {t('market.newsfeedRssName')}
                  </label>
                  <input
                    id={`${baseId}-rss-name`}
                    type="text"
                    value={rssName}
                    onChange={(e) => setRssName(e.target.value)}
                    placeholder="e.g. CoinDesk"
                    className={`${inputClass} h-8 text-xs`}
                  />
                </div>
                <div>
                  <label htmlFor={`${baseId}-rss-source`} className="mb-1 block text-[12px] font-medium text-foreground">
                    {t('market.newsfeedRssSource')}
                  </label>
                  <input
                    id={`${baseId}-rss-source`}
                    type="text"
                    value={rssSource}
                    onChange={(e) => setRssSource(e.target.value)}
                    placeholder="e.g. coindesk"
                    className={`${inputClass} h-8 font-mono text-xs`}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor={`${baseId}-rss-url`} className="mb-1 block text-[12px] font-medium text-foreground">
                    {t('market.newsfeedRssUrl')}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id={`${baseId}-rss-url`}
                      type="url"
                      value={rssUrl}
                      onChange={(e) => setRssUrl(e.target.value)}
                      onBlur={() => setRssUrlTouched(true)}
                      placeholder="https://example.com/rss.xml"
                      aria-invalid={showRssUrlError || undefined}
                      aria-describedby={showRssUrlError ? `${baseId}-rss-url-err` : undefined}
                      className={`${inputClass} h-8 flex-1 font-mono text-xs`}
                    />
                    <Button type="submit" size="sm" disabled={!canSubmitRss}>
                      <Plus className="size-3.5" aria-hidden />
                      {t('market.newsfeedRssAddBtn')}
                    </Button>
                  </div>
                  {showRssUrlError && (
                    <p id={`${baseId}-rss-url-err`} role="alert" className="mt-1 text-[11px] text-destructive">
                      {t('market.newsfeedRssUrlError')}
                    </p>
                  )}
                </div>
              </div>
            </form>

            <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-card">
              {rssFeeds.map((feed) => {
                const busy = busyId === feed.id
                const pRes = pullResults[feed.id]
                return (
                  <div key={feed.id} className="px-4 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Rss className="size-3.5 text-muted-foreground shrink-0" aria-hidden />
                          <span className="text-[13px] font-medium text-foreground">{feed.name}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                            {feed.source}
                          </code>
                          {feed.categories.map((cat) => (
                            <span key={cat} className="rounded bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {cat}
                            </span>
                          ))}
                          <HealthBadge enabled={feed.enabled} active={feed.active} health={feed.health} />
                        </div>
                        {feed.description && (
                          <p className="mt-0.5 text-[12px] text-muted-foreground">{feed.description}</p>
                        )}
                        <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80">{feed.url}</p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          aria-label={`${t('market.newsfeedPullOne')} ${feed.name}`}
                          onClick={() => void handlePullOne(feed.id)}
                        >
                          {busy ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : <Download className="size-3" aria-hidden />}
                          {t('market.newsfeedPullOne')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          aria-label={`Remove ${feed.name}`}
                          onClick={() => setConfirmRemoveRss(feed)}
                        >
                          <Trash2 className="size-3 text-muted-foreground hover:text-destructive" aria-hidden />
                        </Button>
                        <Toggle
                          size="sm"
                          checked={feed.enabled}
                          disabled={busy}
                          onChange={(next) => void handleToggle(feed.id, next)}
                          ariaLabel={feed.name}
                        />
                      </div>
                    </div>
                    {pRes && (
                      <p className="mt-1 text-[11px] text-success">
                        {t('market.newsfeedPullDone', { fetched: pRes.fetched, ingested: pRes.ingested })}
                      </p>
                    )}
                    <ErrorDetails health={feed.health} />
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      </div>

      {/* Confirm RSS removal dialog */}
      {confirmRemoveRss !== null && (
        <ConfirmDialog
          title={`Remove ${confirmRemoveRss.name}?`}
          message="Existing articles remain available in the local news archive, and OpenAlice stops polling this RSS feed immediately."
          confirmLabel="Remove feed"
          variant="danger"
          onClose={() => setConfirmRemoveRss(null)}
          onConfirm={async () => {
            const target = confirmRemoveRss
            setConfirmRemoveRss(null)
            try {
              await removeRss(target.source)
            } catch (err) {
              setActionError(err instanceof Error ? err.message : String(err))
            }
          }}
        />
      )}

      {/* Native <dialog> modal for Fork Official Script & New Custom News Scraper */}
      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={(e) => {
          e.currentTarget.returnValue = ''
          setModal(null)
        }}
        className="m-auto w-full max-w-[460px] rounded-xl border border-border bg-card p-5 text-foreground shadow-xl"
      >
        {modal?.kind === 'fork' && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h1 id={dialogTitleId} className="text-[15px] font-semibold">
                {t('market.newsfeedForkModalTitle', { name: modal.item.displayName })}
              </h1>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setModal(null)} aria-label={t('common.close')}>
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              {t('market.newsfeedForkModalDesc', { id: modal.item.id })}
            </p>
            <div className="space-y-3">
              <div>
                <label htmlFor={`${baseId}-fork-ws`} className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.datafeedTargetWorkspace')}
                </label>
                <select
                  id={`${baseId}-fork-ws`}
                  value={selectedWsId}
                  onChange={(e) => setSelectedWsId(e.target.value)}
                  className={inputClass}
                  autoFocus
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.displayName || ws.tag || ws.id}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${baseId}-fork-entry`} className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.datafeedScriptPath')}
                </label>
                <input
                  id={`${baseId}-fork-entry`}
                  type="text"
                  value={forkEntry}
                  onChange={(e) => setForkEntry(e.target.value)}
                  className={`${inputClass} font-mono text-[12px]`}
                />
              </div>
            </div>
            {modalError && <p role="alert" className="text-[12px] text-destructive">{modalError}</p>}
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setModal(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={modalSubmitting || !selectedWsId}
                onClick={() => void handleConfirmFork(false)}
              >
                {t('market.datafeedForkOnly')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={modalSubmitting || !selectedWsId}
                onClick={() => void handleConfirmFork(true)}
              >
                <Bot className="size-3.5" aria-hidden />
                {t('market.datafeedForkAndOpenAi')}
              </Button>
            </div>
          </div>
        )}

        {modal?.kind === 'new-scraper' && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h1 id={dialogTitleId} className="text-[15px] font-semibold">
                {t('market.newsfeedNewModalTitle')}
              </h1>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setModal(null)} aria-label={t('common.close')}>
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              {t('market.newsfeedNewModalDesc')}
            </p>
            <div className="space-y-3">
              <div>
                <label htmlFor={`${baseId}-new-ws`} className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.datafeedTargetWorkspace')}
                </label>
                <select
                  id={`${baseId}-new-ws`}
                  value={selectedWsId}
                  onChange={(e) => setSelectedWsId(e.target.value)}
                  className={inputClass}
                  autoFocus
                >
                  {workspaces.length === 0 ? (
                    <option value="">{t('market.datafeedNoWorkspaces')}</option>
                  ) : (
                    workspaces.map((ws) => (
                      <option key={ws.id} value={ws.id}>
                        {ws.displayName || ws.tag || ws.id}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label htmlFor={`${baseId}-new-topic`} className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.newsfeedTargetPromptLabel')}
                </label>
                <input
                  id={`${baseId}-new-topic`}
                  type="text"
                  value={newTopic}
                  onChange={(e) => setNewTopic(e.target.value)}
                  placeholder={t('market.newsfeedTargetPromptPlaceholder')}
                  className={`${inputClass} text-[12px]`}
                />
              </div>
            </div>
            {modalError && <p role="alert" className="text-[12px] text-destructive">{modalError}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setModal(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!selectedWsId}
                onClick={handleLaunchNewScraper}
              >
                <Bot className="size-3.5" aria-hidden />
                {t('market.datafeedLaunchAi')}
              </Button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  )
}
