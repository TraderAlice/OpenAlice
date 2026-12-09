import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  GitFork,
  KeyRound,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import {
  datafeedApi,
  type UnifiedDatafeedBindingSummary,
  type UnifiedDatafeedCatalogItem,
  type VerifyScriptReport,
} from '../api/datafeed'
import type { AssetClass } from '../api/market'
import { listWorkspaces, type Workspace } from '../components/workspace/api'
import { PageHeader } from '../components/PageHeader'
import { Toggle } from '../components/Toggle'
import { CenteredLoading } from '../components/StateViews'
import { Button } from '../components/ui/button'
import { inputClass } from '../components/form'
import { useDatafeedCatalog } from '../live/datafeed-catalog'
import { useWorkspace } from '../tabs/store'

function landingKindForWorkspace(ws: Workspace | undefined): 'chat-landing' | 'auto-quant-landing' | 'auto-prediction-landing' {
  if (!ws) return 'chat-landing'
  if (ws.template?.includes('auto-quant')) return 'auto-quant-landing'
  if (ws.template?.includes('prediction')) return 'auto-prediction-landing'
  return 'chat-landing'
}

function buildNewScraperPrompt(assetClass: AssetClass, symbol: string): string {
  const target = symbol.trim()
  const headline = target
    ? `Build and bind a custom K-line hot scraper for ${assetClass}:${target}.`
    : 'Build and register a custom K-line hot scraper in this Workspace.'
  return [
    headline,
    '',
    'Follow the `market-data` skill (`references/custom-datafeed.md`):',
    '1. Write a TypeScript (`.ts`) or Python (`.py`) Stdio JSON v1 scraper under `datafeeds/` in this Workspace implementing `getBars` (Unix-millisecond ascending timestamps, OHLCV).',
    `2. Verify it with \`alice datafeed verify --entry datafeeds/<file> --symbol ${target || '<nativeSymbol>'} --resolution 1D\`.`,
    '3. Register it with `alice datafeed register --id <sourceId> --entry datafeeds/<file> --display-name "<Name>"`.',
    target
      ? `4. Bind it with \`alice datafeed bind --asset-class ${assetClass} --symbol ${target} --source <sourceId> --native-symbol <nativeSymbol> --display-name "<Human Name>"\`.`
      : '4. Bind target assets with `alice datafeed bind --asset-class <class> --symbol <symbol> --source <sourceId> --native-symbol <nativeSymbol> --display-name "<Human Name>"`.',
  ].join('\n')
}

function buildRepairPrompt(item: UnifiedDatafeedCatalogItem, forkedEntry?: string): string {
  const entry = forkedEntry ?? item.entry ?? `datafeeds/${item.id}.ts`
  const err = item.health.lastError
  const lines = [
    `Inspect and customize/repair the K-line Datafeed script "${item.id}" (${item.displayName}).`,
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
    `Edit \`${entry}\`, then verify with \`alice datafeed verify --entry ${entry} --symbol ${item.defaultSampleSymbol ?? '<nativeSymbol>'} --resolution 1D\` until all checks pass.`,
  )
  return lines.join('\n')
}

function HealthBadge({ item }: { item: UnifiedDatafeedCatalogItem }) {
  const { t } = useTranslation()
  const status = item.health.status
  const duration = item.health.lastDurationMs
  if (status === 'healthy') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-success/12 px-2 py-0.5 text-[11px] font-medium text-success">
        <span className="size-1.5 rounded-full bg-success" aria-hidden />
        {t('market.datafeedHealthy')}
        {duration !== undefined && <span className="font-mono text-[10px] opacity-80">{duration}ms</span>}
      </span>
    )
  }
  if (status === 'broken') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-[11px] font-medium text-destructive">
        <span className="size-1.5 rounded-full bg-destructive" aria-hidden />
        {t('market.datafeedBroken')}
        {item.health.consecutiveFailures > 1 && (
          <span className="font-mono text-[10px]">×{item.health.consecutiveFailures}</span>
        )}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      <span className="size-1.5 rounded-full bg-muted-foreground/60" aria-hidden />
      {item.active ? t('market.datafeedIdle') : t('market.datafeedDisabled')}
    </span>
  )
}

function BoundAssetChips({
  bindings,
  onOpen,
  onUnbind,
}: {
  bindings: UnifiedDatafeedBindingSummary[]
  onOpen: (b: UnifiedDatafeedBindingSummary) => void
  onUnbind: (b: UnifiedDatafeedBindingSummary) => void
}) {
  const { t } = useTranslation()
  if (bindings.length === 0) return null
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5">
      <span className="text-[11px] font-medium text-muted-foreground mr-1">{t('market.boundAssets')}:</span>
      {bindings.map((b) => (
        <span
          key={b.assetKey}
          className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 text-[12px] overflow-hidden"
        >
          <button
            type="button"
            onClick={() => onOpen(b)}
            className="inline-flex items-center gap-1.5 px-2 py-0.5 text-left hover:bg-muted transition-colors cursor-pointer"
            title={`${b.barId} (${b.assetClass})`}
          >
            <span className="font-mono font-semibold text-foreground">{b.symbol}</span>
            {b.displayName && <span className="text-muted-foreground truncate max-w-[120px]">{b.displayName}</span>}
          </button>
          <button
            type="button"
            onClick={() => onUnbind(b)}
            aria-label={t('market.unbindAsset', { symbol: b.symbol })}
            className="px-1 py-0.5 text-muted-foreground/70 hover:text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
          >
            <X className="size-3" aria-hidden />
          </button>
        </span>
      ))}
    </div>
  )
}

function ErrorDisclosure({ item }: { item: UnifiedDatafeedCatalogItem }) {
  const { t } = useTranslation()
  const err = item.health.lastError
  if (item.health.status !== 'broken' || !err) return null
  return (
    <details className="mt-2.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px]">
      <summary className="cursor-pointer font-medium text-destructive select-none">
        {t('market.datafeedErrorSummary', { method: err.method, message: err.message })}
      </summary>
      <div className="mt-2 space-y-1.5 text-muted-foreground">
        {err.symbol && (
          <div className="font-mono text-[11px]">
            symbol: {err.symbol}{err.resolution ? ` · resolution: ${err.resolution}` : ''}
          </div>
        )}
        {err.stderr && (
          <pre className="max-h-40 overflow-auto rounded bg-background/80 p-2 font-mono text-[11px] leading-relaxed text-foreground/85 whitespace-pre-wrap">
            {err.stderr}
          </pre>
        )}
      </div>
    </details>
  )
}

type ModalMode =
  | { kind: 'new-scraper' }
  | { kind: 'fork'; item: UnifiedDatafeedCatalogItem }
  | null

export function MarketDatafeedsPage() {
  const { t } = useTranslation()
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const setSidebar = useWorkspace((s) => s.setSidebar)
  const {
    sources,
    loading,
    loaded,
    error,
    refresh,
    toggleSource,
    forkBuiltin,
    restoreBuiltin,
    unregisterSource,
    unbindAsset,
  } = useDatafeedCatalog()

  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [verifyResults, setVerifyResults] = useState<Record<string, { ok: boolean; report?: VerifyScriptReport; error?: string }>>({})
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)

  // Modal state (native <dialog>)
  const [modal, setModal] = useState<ModalMode>(null)
  const [selectedWsId, setSelectedWsId] = useState('')
  const [forkEntry, setForkEntry] = useState('')
  const [newAssetClass, setNewAssetClass] = useState<AssetClass>('equity')
  const [newSymbol, setNewSymbol] = useState('')
  const [modalSubmitting, setModalSubmitting] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const dialogTitleId = useId()

  useEffect(() => {
    void listWorkspaces()
      .then((list) => {
        setWorkspaces(list)
        setSelectedWsId((prev) => prev || list[0]?.id || '')
      })
      .catch(() => undefined)
  }, [])

  // Synchronize native <dialog> modal open/close state cleanly.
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

  // Safari / older browser light-dismiss fallback for `closedby="any"`.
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

  const officialSources = useMemo(() => sources.filter((s) => s.origin === 'builtin'), [sources])
  const customSources = useMemo(() => sources.filter((s) => s.origin === 'workspace'), [sources])
  const utaSources = useMemo(() => sources.filter((s) => s.origin === 'uta'), [sources])
  const brokenCount = useMemo(
    () => sources.filter((s) => s.enabled && s.health.status === 'broken').length,
    [sources],
  )

  const openBoundAsset = (b: UnifiedDatafeedBindingSummary) => {
    openOrFocus({
      kind: 'market-detail',
      params: { assetClass: b.assetClass, symbol: b.symbol, source: b.barId },
    })
  }

  const launchWorkspaceSession = (wsId: string, prompt: string) => {
    const ws = workspaces.find((w) => w.id === wsId)
    const kind = landingKindForWorkspace(ws)
    setSidebar?.(kind === 'auto-quant-landing' ? 'auto-quant' : kind === 'auto-prediction-landing' ? 'prediction' : 'chat')
    openOrFocus({
      kind,
      params: { targetWsId: wsId, initialPrompt: prompt },
    })
  }

  const handleToggle = async (item: UnifiedDatafeedCatalogItem, next: boolean) => {
    setBusyId(item.id)
    setActionError(null)
    try {
      await toggleSource(item.id, next)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleVerify = async (item: UnifiedDatafeedCatalogItem) => {
    setBusyId(item.id)
    setActionError(null)
    try {
      const res = await datafeedApi.verifySource(item.id, {
        ...(item.defaultSampleSymbol ? { symbol: item.defaultSampleSymbol } : {}),
        resolution: '1D',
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

  const handleRestore = async (item: UnifiedDatafeedCatalogItem) => {
    setBusyId(item.id)
    setActionError(null)
    try {
      await restoreBuiltin(item.id)
      setVerifyResults((prev) => {
        const next = { ...prev }
        delete next[item.id]
        return next
      })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleRemoveCustom = async (id: string, removeBindings: boolean) => {
    setBusyId(id)
    setActionError(null)
    try {
      await unregisterSource(id, removeBindings)
      setConfirmRemoveId(null)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleUnbind = async (b: UnifiedDatafeedBindingSummary) => {
    setActionError(null)
    try {
      await unbindAsset(b.assetClass, b.symbol)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }

  const openForkModal = (item: UnifiedDatafeedCatalogItem) => {
    setModalError(null)
    setForkEntry(`datafeeds/${item.id}.ts`)
    setModal({ kind: 'fork', item })
  }

  const openNewScraperModal = () => {
    setModalError(null)
    setNewSymbol('')
    setNewAssetClass('equity')
    setModal({ kind: 'new-scraper' })
  }

  const handleConfirmFork = async (launchAi: boolean) => {
    if (modal?.kind !== 'fork') return
    if (!selectedWsId) {
      setModalError(t('market.datafeedSelectWorkspaceRequired'))
      return
    }
    setModalSubmitting(true)
    setModalError(null)
    try {
      const res = await forkBuiltin(modal.item.id, selectedWsId, {
        ...(forkEntry.trim() ? { entry: forkEntry.trim() } : {}),
      })
      const item = modal.item
      setModal(null)
      if (launchAi) {
        launchWorkspaceSession(selectedWsId, buildRepairPrompt(item, res.entry))
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err))
    } finally {
      setModalSubmitting(false)
    }
  }

  const handleLaunchNewScraper = () => {
    if (!selectedWsId) {
      setModalError(t('market.datafeedSelectWorkspaceRequired'))
      return
    }
    const prompt = buildNewScraperPrompt(newAssetClass, newSymbol)
    setModal(null)
    launchWorkspaceSession(selectedWsId, prompt)
  }

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <PageHeader
        title={t('market.datafeedsTitle')}
        description={t('market.datafeedsSubtitle')}
        right={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refresh({ force: true })}
              disabled={loading}
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden />
              {t('market.datafeedRefresh')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={openNewScraperModal}
            >
              <Plus className="size-3.5" aria-hidden />
              {t('market.datafeedNewScraper')}
            </Button>
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 py-5 md:px-8">
        {!loaded && loading ? (
          <div className="flex items-center justify-center py-16">
            <CenteredLoading />
          </div>
        ) : (
          <div className="mx-auto max-w-[960px] space-y-7 pb-10">
            {(error || actionError) && (
              <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-[13px] text-destructive">
                {actionError ?? error}
              </div>
            )}

            {brokenCount > 0 && (
              <div className="flex items-center gap-2.5 rounded-lg border border-warning/40 bg-warning/10 px-4 py-2.5 text-[13px] text-foreground">
                <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden />
                <span>{t('market.datafeedBrokenBanner', { count: brokenCount })}</span>
              </div>
            )}

            {/* 1. Official K-Line Scripts */}
            <section aria-labelledby="df-official-heading">
              <div className="mb-3 flex items-baseline justify-between gap-2">
                <div>
                  <h2 id="df-official-heading" className="text-[14px] font-semibold text-foreground">
                    {t('market.datafeedsOfficialHeading')}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    {t('market.datafeedsOfficialDesc')}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {officialSources.map((item) => {
                  const busy = busyId === item.id
                  const verify = verifyResults[item.id]
                  const needsKey = item.requiresApiKey === 'fmp' && !item.apiKeyConfigured
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-border/70 bg-card px-4 py-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-foreground">{item.displayName}</span>
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                              {item.id}
                            </code>
                            <HealthBadge item={item} />
                            {item.supportsOptions && (
                              <span className="inline-flex items-center rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-foreground">
                                {t('market.optionsTabOptions')}
                              </span>
                            )}
                            {item.overridden && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary">
                                <GitFork className="size-3" aria-hidden />
                                {t('market.datafeedOverriddenBadge', {
                                  workspace: item.workspaceTag ?? item.workspaceId?.slice(0, 8) ?? 'Workspace',
                                })}
                              </span>
                            )}
                            {needsKey && (
                              <button
                                type="button"
                                onClick={() => openOrFocus({ kind: 'settings', params: { category: 'market-data' } })}
                                className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning hover:bg-warning/25 cursor-pointer"
                              >
                                <KeyRound className="size-3" aria-hidden />
                                {t('market.datafeedApiKeyNeeded')}
                              </button>
                            )}
                          </div>
                          {item.description && (
                            <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
                              {item.description}
                            </p>
                          )}
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground/80">
                            <span className="font-mono">
                              {item.overridden ? item.entry : `default/datafeeds/${item.entry}`}
                            </span>
                            <span>·</span>
                            <span>{item.supportedResolutions.join(', ')}</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy || needsKey}
                            onClick={() => void handleVerify(item)}
                          >
                            {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                            {t('market.datafeedVerify')}
                          </Button>
                          {item.overridden ? (
                            <>
                              {item.workspaceId && !item.workspaceMissing && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => launchWorkspaceSession(item.workspaceId!, buildRepairPrompt(item))}
                                >
                                  <Wrench className="size-3.5" aria-hidden />
                                  {t('market.datafeedRepairAi')}
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleRestore(item)}
                              >
                                <RotateCcw className="size-3.5" aria-hidden />
                                {t('market.datafeedRestoreOfficial')}
                              </Button>
                            </>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busy || workspaces.length === 0}
                              onClick={() => openForkModal(item)}
                            >
                              <GitFork className="size-3.5" aria-hidden />
                              {t('market.datafeedForkCustomize')}
                            </Button>
                          )}
                          <Toggle
                            ariaLabel={`${item.displayName} enabled`}
                            size="sm"
                            checked={item.enabled}
                            disabled={busy}
                            onChange={(val) => void handleToggle(item, val)}
                          />
                        </div>
                      </div>

                      {verify && (
                        <div
                          className={`mt-2.5 flex items-center gap-2 rounded-md px-3 py-1.5 text-[12px] ${
                            verify.ok
                              ? 'bg-success/10 text-success'
                              : 'bg-destructive/10 text-destructive'
                          }`}
                        >
                          {verify.ok ? (
                            <>
                              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
                              <span>
                                {t('market.datafeedVerifyPassed', {
                                  bars: verify.report?.barCount ?? 0,
                                  symbol: verify.report?.symbol ?? item.defaultSampleSymbol ?? '',
                                  ms: verify.report?.durationMs ?? 0,
                                })}
                              </span>
                            </>
                          ) : (
                            <>
                              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                              <span>{verify.error ?? verify.report?.errors[0] ?? t('market.datafeedVerifyFailed')}</span>
                            </>
                          )}
                        </div>
                      )}

                      <ErrorDisclosure item={item} />
                      <BoundAssetChips bindings={item.boundAssets} onOpen={openBoundAsset} onUnbind={handleUnbind} />
                    </div>
                  )
                })}
              </div>
            </section>

            {/* 2. Custom Workspace Scrapers */}
            <section aria-labelledby="df-custom-heading">
              <div className="mb-3 flex items-baseline justify-between gap-2">
                <div>
                  <h2 id="df-custom-heading" className="text-[14px] font-semibold text-foreground">
                    {t('market.datafeedsCustomHeading')}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    {t('market.datafeedsCustomDesc')}
                  </p>
                </div>
              </div>

              {customSources.length === 0 ? (
                <div className="flex flex-col items-start justify-between gap-3 rounded-xl border border-dashed border-border bg-card/50 px-5 py-5 sm:flex-row sm:items-center">
                  <div>
                    <p className="text-[13px] font-medium text-foreground">{t('market.datafeedsCustomEmptyTitle')}</p>
                    <p className="mt-0.5 text-[12px] text-muted-foreground">{t('market.datafeedsCustomEmptyDesc')}</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={openNewScraperModal}>
                    <Bot className="size-3.5" aria-hidden />
                    {t('market.datafeedNewScraper')}
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  {customSources.map((item) => {
                    const busy = busyId === item.id
                    const verify = verifyResults[item.id]
                    const confirming = confirmRemoveId === item.id
                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-border/70 bg-card px-4 py-3.5"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[14px] font-semibold text-foreground">{item.displayName}</span>
                              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                                {item.id}
                              </code>
                              <HealthBadge item={item} />
                              {item.workspaceMissing && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-[11px] font-medium text-destructive">
                                  {t('market.datafeedWorkspaceMissing')}
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-muted-foreground">
                              <span className="font-medium text-foreground/80">
                                {item.workspaceTag ?? item.workspaceId?.slice(0, 8)}
                              </span>
                              <span>·</span>
                              <code className="font-mono text-[11px]">{item.entry}</code>
                              {item.runtime && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono text-[11px]">{item.runtime}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busy || item.workspaceMissing || !item.defaultSampleSymbol}
                              title={!item.defaultSampleSymbol ? t('market.datafeedVerifyNeedsBound') : undefined}
                              onClick={() => void handleVerify(item)}
                            >
                              {busy ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
                              {t('market.datafeedVerify')}
                            </Button>
                            {item.workspaceId && !item.workspaceMissing && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => launchWorkspaceSession(item.workspaceId!, buildRepairPrompt(item))}
                              >
                                <Wrench className="size-3.5" aria-hidden />
                                {t('market.datafeedRepairAi')}
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              aria-label={t('market.datafeedRemoveAria', { id: item.id })}
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => setConfirmRemoveId(confirming ? null : item.id)}
                            >
                              <Trash2 className="size-3.5" aria-hidden />
                            </Button>
                            <Toggle
                              ariaLabel={`${item.displayName} enabled`}
                              size="sm"
                              checked={item.enabled}
                              disabled={busy}
                              onChange={(val) => void handleToggle(item, val)}
                            />
                          </div>
                        </div>

                        {confirming && (
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px]">
                            <span className="text-foreground">
                              {t('market.datafeedConfirmRemove', { id: item.id })}
                            </span>
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setConfirmRemoveId(null)}
                              >
                                {t('common.cancel')}
                              </Button>
                              {item.boundAssets.length > 0 && (
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => void handleRemoveCustom(item.id, true)}
                                >
                                  {t('market.datafeedRemoveWithBindings')}
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleRemoveCustom(item.id, false)}
                              >
                                {t('market.datafeedRemoveSourceOnly')}
                              </Button>
                            </div>
                          </div>
                        )}

                        {verify && (
                          <div
                            className={`mt-2.5 flex items-center gap-2 rounded-md px-3 py-1.5 text-[12px] ${
                              verify.ok
                                ? 'bg-success/10 text-success'
                                : 'bg-destructive/10 text-destructive'
                            }`}
                          >
                            {verify.ok ? (
                              <>
                                <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
                                <span>
                                  {t('market.datafeedVerifyPassed', {
                                    bars: verify.report?.barCount ?? 0,
                                    symbol: verify.report?.symbol ?? item.defaultSampleSymbol ?? '',
                                    ms: verify.report?.durationMs ?? 0,
                                  })}
                                </span>
                              </>
                            ) : (
                              <>
                                <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                                <span>{verify.error ?? verify.report?.errors[0] ?? t('market.datafeedVerifyFailed')}</span>
                              </>
                            )}
                          </div>
                        )}

                        <ErrorDisclosure item={item} />
                        <BoundAssetChips bindings={item.boundAssets} onOpen={openBoundAsset} onUnbind={handleUnbind} />
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            {/* 3. Broker Datafeeds (UTA) */}
            <section aria-labelledby="df-uta-heading">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 id="df-uta-heading" className="text-[14px] font-semibold text-foreground">
                    {t('market.datafeedsBrokerHeading')}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    {t('market.datafeedsBrokerDesc')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => openOrFocus({ kind: 'settings', params: { category: 'trading' } })}
                >
                  {t('market.datafeedsManageBrokers')}
                </Button>
              </div>

              {utaSources.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border bg-card/50 px-4 py-3.5 text-[12px] text-muted-foreground">
                  {t('market.datafeedsBrokerEmpty')}
                </p>
              ) : (
                <div className="space-y-2.5">
                  {utaSources.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-border/70 bg-card px-4 py-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="text-[13px] font-semibold text-foreground">{item.displayName}</span>
                          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                            {item.id}
                          </code>
                          {item.barCapability && (
                            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                              {item.barCapability}
                            </span>
                          )}
                          <HealthBadge item={item} />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => openOrFocus({ kind: 'uta-detail', params: { id: item.id } })}
                        >
                          {t('market.datafeedsOpenBroker')}
                        </Button>
                      </div>
                      <ErrorDisclosure item={item} />
                      <BoundAssetChips bindings={item.boundAssets} onOpen={openBoundAsset} onUnbind={handleUnbind} />
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Native <dialog> modal for Fork Official Script & New Custom Scraper */}
      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={(e) => {
          e.currentTarget.returnValue = ''
          setModal(null)
        }}
        className="m-auto w-full max-w-[460px] rounded-xl border border-border bg-card p-5 text-foreground shadow-xl overscroll-contain backdrop:bg-black/50 [&::backdrop]:overflow-hidden [&::backdrop]:overscroll-contain"
      >
        {modal?.kind === 'fork' && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h1 id={dialogTitleId} className="text-[15px] font-semibold">
                {t('market.datafeedForkModalTitle', { name: modal.item.displayName })}
              </h1>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setModal(null)} aria-label={t('common.close')}>
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              {t('market.datafeedForkModalDesc', { id: modal.item.id })}
            </p>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.datafeedTargetWorkspace')}
                </label>
                <select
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
                <label className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.datafeedScriptPath')}
                </label>
                <input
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
                {t('market.datafeedNewModalTitle')}
              </h1>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setModal(null)} aria-label={t('common.close')}>
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              {t('market.datafeedNewModalDesc')}
            </p>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-[12px] font-medium text-foreground">
                  {t('market.datafeedTargetWorkspace')}
                </label>
                <select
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
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-foreground">
                    {t('market.datafeedAssetClass')}
                  </label>
                  <select
                    value={newAssetClass}
                    onChange={(e) => setNewAssetClass(e.target.value as AssetClass)}
                    className={inputClass}
                  >
                    <option value="equity">equity</option>
                    <option value="crypto">crypto</option>
                    <option value="currency">currency</option>
                    <option value="commodity">commodity</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-[12px] font-medium text-foreground">
                    {t('market.datafeedOptionalSymbol')}
                  </label>
                  <input
                    type="text"
                    value={newSymbol}
                    onChange={(e) => setNewSymbol(e.target.value)}
                    placeholder="e.g. 600519.SH, POLY-YES"
                    className={`${inputClass} font-mono text-[12px]`}
                  />
                </div>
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
