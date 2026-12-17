import { useEffect, useRef, useState } from 'react'
import { ArrowRight, CheckCircle2, ChevronRight, CircleAlert, Database, LoaderCircle, MinusCircle } from 'lucide-react'
import { api, type AppConfig } from '../api'
import { SaveIndicator } from '../components/SaveIndicator'
import { ConfigSection, SettingsScrollArea, inputClass } from '../components/form'
import { Toggle } from '../components/Toggle'
import { useConfigPage } from '../hooks/useConfigPage'
import { PageHeader } from '../components/PageHeader'
import { CenteredLoading } from '../components/StateViews'
import { Button } from '@/components/ui/button'
import { useTradingConfig } from '../hooks/useTradingConfig'
import { useDatafeedCatalog } from '../live/datafeed-catalog'
import { useWorkspace } from '../tabs/store'
import { UTADataSourceRow } from '../components/uta/UTADataSourceRow'
import { displayNameForUTA } from '../lib/uta-account-filter'
import type { UTAConfig } from '../api/types'
import type { UnifiedDatafeedCatalogItem } from '../api/datafeed'

type MarketDataConfig = Record<string, unknown>

// ==================== Constants ====================

// Data-provider keys — LOW-frequency data (boards, economy, fundamentals). The
// Data Hub already mediates all of this, so a key here is just a compatibility
// shim: go direct, or unlock the slice the hub doesn't serve (FMP fundamentals).
// Advanced, edge — not the main event.
interface ProviderEntry {
  key: string
  name: string
  desc: string
  hint: string
}

const KEY_GROUPS: { label: string | null; providers: ProviderEntry[] }[] = [
  {
    label: null,
    providers: [
      { key: 'fmp', name: 'FMP', desc: 'Unlocks per-symbol equity fundamentals, discovery, ETF detail — the one key that adds data the hub does not serve.', hint: 'financialmodelingprep.com' },
    ],
  },
  {
    label: 'Covered by the Data Hub — add a key only if you want direct access.',
    providers: [
      { key: 'fred', name: 'FRED', desc: 'Federal Reserve Economic Data — CPI, GDP, interest rates, macro indicators.', hint: 'Free — fred.stlouisfed.org → My Account → API Keys' },
      { key: 'bls', name: 'BLS', desc: 'Bureau of Labor Statistics — employment, payrolls, wages, CPI.', hint: 'Free — data.bls.gov/registrationEngine/' },
      { key: 'eia', name: 'EIA', desc: 'Energy Information Administration — petroleum status, energy reports.', hint: 'Free — eia.gov/opendata/register.php' },
    ],
  },
  {
    label: 'Long tail',
    providers: [
      { key: 'econdb', name: 'EconDB', desc: 'Global macro indicators, country profiles, shipping data.', hint: 'econdb.com' },
      { key: 'intrinio', name: 'Intrinio', desc: 'Equities, ETFs, fundamentals, news, options snapshots.', hint: 'intrinio.com' },
      { key: 'fxmacrodata', name: 'FXMacroData', desc: 'Macro releases, release calendars, policy rates and FX reference rates for 22 currencies.', hint: 'fxmacrodata.com — USD works without a key' },
    ],
  },
]

const ALL_PROVIDERS: ProviderEntry[] = KEY_GROUPS.flatMap((g) => g.providers)

type HubPing = 'checking' | 'ok' | 'down'

// ==================== Source coverage derivation ====================

interface SourceRow {
  name: string
  detail?: string
  source: string
  state: 'ok' | 'off'
  cta?: boolean
}

/** Effective source per data family, derived statically from config +
 *  the hub ping — mirrors the backend's hub-first → local-keys fallback
 *  so what the user reads here matches what the engine actually does. */
function deriveSourceRows(
  hubOn: boolean,
  ping: HubPing,
  keys: Record<string, string>,
  extraVendors: string[],
  utas: UTAConfig[],
  catalogSources: UnifiedDatafeedCatalogItem[],
): SourceRow[] {
  const hubLive = hubOn && ping !== 'down' // optimistic while checking
  const hub = { source: 'Hub', state: 'ok' as const }
  const utaCount = utas.filter((uta) => uta.enabled && uta.asVendor !== false).length
  const activeScriptIds = catalogSources.filter((s) => s.origin !== 'uta' && s.active).map((s) => s.id)
  const chartVendors = activeScriptIds.length > 0
    ? [...activeScriptIds, ...(utaCount ? [`${utaCount} UTA${utaCount === 1 ? '' : 's'}`] : [])].join(', ')
    : ['yfinance', ...extraVendors, ...(utaCount ? [`${utaCount} UTA${utaCount === 1 ? '' : 's'}`] : [])].join(', ')

  return [
    {
      name: 'Market boards',
      detail: 'Valuation, macro, futures, risk, rotation',
      ...(hubLive
        ? hub
        : keys.fmp || keys.fred
          ? { source: 'Your keys', state: 'ok' as const }
          : { source: 'Limited — hub off, no keys', state: 'off' as const }),
    },
    {
      name: 'Economy series',
      detail: 'FRED, EIA, BLS',
      ...(hubLive
        ? hub
        : keys.fred || keys.eia || keys.bls
          ? { source: 'Your keys', state: 'ok' as const }
          : { source: 'Needs keys', state: 'off' as const }),
    },
    {
      name: 'Calendars',
      detail: 'Earnings, IPOs, dividends',
      ...(hubLive
        ? hub
        : keys.fmp
          ? { source: 'FMP', state: 'ok' as const }
          : { source: 'Needs FMP key', state: 'off' as const }),
    },
    {
      name: 'FX rates',
      ...(hubLive ? hub : { source: 'yfinance', state: 'ok' as const }),
    },
    {
      name: 'Charts & quotes',
      detail: 'K-lines and realtime — vendor / broker, never the hub',
      source: chartVendors,
      state: 'ok',
    },
    {
      name: 'Equity fundamentals',
      detail: 'Profile, financials, ratios, discovery',
      ...(keys.fmp
        ? { source: 'FMP', state: 'ok' as const }
        : { source: 'Needs FMP key', state: 'off' as const, cta: true }),
    },
  ]
}

// ==================== Page ====================

export function MarketDataPage() {
  const trading = useTradingConfig()
  const datafeeds = useDatafeedCatalog()
  const openOrFocus = useWorkspace((state) => state.openOrFocus)
  const { config, status, loadError, updateConfig, updateConfigImmediate, retry } = useConfigPage<MarketDataConfig>({
    section: 'marketData',
    extract: (full: AppConfig) => (full as Record<string, unknown>).marketData as MarketDataConfig,
  })

  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [highlightFmp, setHighlightFmp] = useState(false)
  const [ping, setPing] = useState<HubPing>('checking')
  const [savingSourceId, setSavingSourceId] = useState<string | null>(null)
  const [savedSourceId, setSavedSourceId] = useState<string | null>(null)
  const [sourceError, setSourceError] = useState<string | null>(null)
  const fmpRef = useRef<HTMLDivElement>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const enabled = !config || (config as Record<string, unknown>).enabled !== false
  const hub = (config?.hub ?? { enabled: true, baseUrl: 'https://traderhub.openalice.ai' }) as { enabled: boolean; baseUrl: string }

  // Ping the hub via the backend (server-side fetch — the dot reports
  // Alice's connectivity, which is what the fallback chain actually uses).
  // Debounced so URL edits don't fire a probe per keystroke.
  useEffect(() => {
    if (!hub.enabled) return
    let cancelled = false
    setPing('checking')
    const t = setTimeout(async () => {
      try {
        const s = await api.marketData.hubStatus(hub.baseUrl)
        if (!cancelled) setPing(s.reachable ? 'ok' : 'down')
      } catch {
        if (!cancelled) setPing('down')
      }
    }, 600)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [hub.enabled, hub.baseUrl])

  useEffect(() => () => clearTimeout(highlightTimer.current), [])

  if (!config) {
    return (
      <div className="flex flex-col flex-1 min-h-0">
        <PageHeader title="Market Data" description="Structured financial data — prices, fundamentals, macro indicators." />
        <div className="flex-1 flex items-center justify-center">
          <CenteredLoading />
        </div>
      </div>
    )
  }

  const providerKeys = (config.providerKeys ?? {}) as Record<string, string>
  const extraVendors = (config.extraVendors ?? []) as string[]
  const sourceRows = deriveSourceRows(hub.enabled, ping, providerKeys, extraVendors, trading.utas, datafeeds.sources)

  const handleKeyChange = (keyName: string, value: string) => {
    const all = (config.providerKeys ?? {}) as Record<string, string>
    const updated = { ...all, [keyName]: value }
    const cleaned: Record<string, string> = {}
    for (const [k, v] of Object.entries(updated)) {
      if (v) cleaned[k] = v
    }
    updateConfig({ providerKeys: cleaned })
  }

  const updateUTASource = async (uta: UTAConfig, asVendor: boolean) => {
    setSavingSourceId(uta.id)
    setSavedSourceId(null)
    setSourceError(null)
    try {
      await trading.saveUTA({ ...uta, asVendor })
      setSavedSourceId(uta.id)
      window.setTimeout(() => setSavedSourceId((current) => current === uta.id ? null : current), 1800)
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : 'Could not update this UTA source.')
    } finally {
      setSavingSourceId(null)
    }
  }

  const jumpToFmp = () => {
    setAdvancedOpen(true)
    setHighlightFmp(true)
    // Defer until the advanced section is in the DOM.
    requestAnimationFrame(() => {
      fmpRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    clearTimeout(highlightTimer.current)
    highlightTimer.current = setTimeout(() => setHighlightFmp(false), 2400)
  }

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <PageHeader
        title="Market Data"
        description="Structured financial data — prices, fundamentals, macro indicators."
        right={
          <div className="flex items-center gap-3">
            <SaveIndicator status={status} onRetry={retry} />
            <Toggle
              ariaLabel="Market data"
              size="sm"
              checked={enabled}
              onChange={(v) => updateConfigImmediate({ enabled: v })}
            />
          </div>
        }
      />

      <SettingsScrollArea className="px-4 py-5 md:px-8">
        <div className={`max-w-[880px] mx-auto ${!enabled ? 'opacity-40 pointer-events-none' : ''}`}>
          <HubCard
            hub={hub}
            ping={ping}
            onToggle={(v) => updateConfigImmediate({ hub: { ...hub, enabled: v } })}
          />

          <SourcesCard rows={sourceRows} onAddFmp={jumpToFmp} />

          <DatafeedsSummaryCard
            sources={datafeeds.sources}
            bindingCount={datafeeds.bindings.length}
            onOpenCenter={() => openOrFocus({ kind: 'market-datafeeds', params: {} })}
          />
        </div>
        <BrokerKlineSourcesSection
          utas={trading.utas}
          loading={trading.loading}
          error={trading.error ?? sourceError}
          savingId={savingSourceId}
          savedId={savedSourceId}
          onToggle={(uta, checked) => { void updateUTASource(uta, checked) }}
          onManage={() => openOrFocus({ kind: 'settings', params: { category: 'trading' } })}
        />
        <div className={`mx-auto max-w-[880px] ${!enabled ? 'pointer-events-none opacity-40' : ''}`}>
          <AdvancedSection
            open={advancedOpen}
            onToggle={() => setAdvancedOpen((o) => !o)}
            providerKeys={providerKeys}
            onKeyChange={handleKeyChange}
            hub={hub}
            onHubChange={(next) => updateConfigImmediate({ hub: next })}
            fmpRef={fmpRef}
            highlightFmp={highlightFmp}
          />
        </div>
        {loadError && <p className="text-[13px] text-destructive mt-4 max-w-[880px] mx-auto">Failed to load configuration.</p>}
      </SettingsScrollArea>
    </div>
  )
}

function BrokerKlineSourcesSection({ utas, loading, error, savingId, savedId, onToggle, onManage }: {
  utas: UTAConfig[]
  loading: boolean
  error: string | null
  savingId: string | null
  savedId: string | null
  onToggle: (uta: UTAConfig, checked: boolean) => void
  onManage: () => void
}) {
  return <section className="mx-auto mb-6 max-w-[880px]">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-[13px] font-semibold text-foreground">Broker K-line sources</h2>
      <Button type="button" variant="ghost" size="sm" onClick={onManage}>Manage UTAs in Broker</Button>
    </div>
    <p className="mb-2.5 max-w-[640px] text-[12px] leading-5 text-muted-foreground">
      Choose which configured UTAs join default K-line and contract discovery. This is the same setting as “Use as data source” in each UTA’s Broker settings; explicit source selection remains available.
    </p>
    {loading ? <p role="status" className="text-xs text-muted-foreground">Loading broker sources…</p> : utas.length === 0 && !error ? (
      <p className="rounded-lg border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">No UTAs configured. Add one in Broker to use its K-line data.</p>
    ) : <div className="space-y-2.5">
      {utas.map((uta) => <UTADataSourceRow
        key={uta.id}
        name={displayNameForUTA(uta)}
        description={`${uta.presetId} · ${uta.enabled ? 'Available when connected' : 'UTA disabled; enable it in Broker to serve data'}`}
        checked={uta.asVendor !== false}
        disabled={savingId !== null}
        onChange={(checked) => onToggle(uta, checked)}
        status={savingId === uta.id ? <SaveIndicator status="saving" /> : savedId === uta.id ? <SaveIndicator status="saved" /> : null}
      />)}
    </div>}
    {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
  </section>
}

// ==================== Data Hub card ====================

function HubCard({
  hub,
  ping,
  onToggle,
}: {
  hub: { enabled: boolean; baseUrl: string }
  ping: HubPing
  onToggle: (v: boolean) => void
}) {
  const host = hub.baseUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')

  return (
    <section className="mb-6 rounded-lg border border-border/70 bg-card p-4">
      <div className="flex items-center justify-between mb-1.5">
        <h2 className="text-[14px] leading-[19px] font-semibold">Data Hub</h2>
        <Toggle ariaLabel="Data Hub" size="sm" checked={hub.enabled} onChange={onToggle} />
      </div>
      {hub.enabled ? (
        <div className="flex items-center gap-2 mb-1.5">
          {ping === 'checking' && <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
          {ping === 'ok' && <CheckCircle2 aria-hidden className="size-3.5 shrink-0 text-success" />}
          {ping === 'down' && <CircleAlert aria-hidden className="size-3.5 shrink-0 text-destructive" />}
          <span className="text-[13px] text-foreground">
            {ping === 'checking' && 'Checking…'}
            {ping === 'ok' && <>Connected <span className="ml-1 font-mono text-[12px] leading-[18px] text-muted-foreground">{host}</span></>}
            {ping === 'down' && 'Unreachable — using local sources'}
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 mb-1.5">
          <MinusCircle aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="text-[13px] text-muted-foreground">Off — boards and series use your own keys and vendors.</span>
        </div>
      )}
      <p className="text-[12px] text-muted-foreground">
        Low-frequency data is served from the hosted hub — no API keys needed.
        Anonymous reads of public data; your own keys always take precedence.
      </p>
    </section>
  )
}

// ==================== Source coverage card ====================

function SourcesCard({ rows, onAddFmp }: { rows: SourceRow[]; onAddFmp: () => void }) {
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-[13px] leading-[18px] font-semibold text-foreground">Data sources</h2>
      <div className="divide-y divide-border/40 overflow-hidden rounded-lg border border-border/70 bg-card">
        {rows.map((row) => (
          <div key={row.name} className="flex items-center gap-3 px-4 py-3">
            {row.state === 'ok'
              ? <CheckCircle2 aria-hidden className="size-3.5 shrink-0 text-success" />
              : <MinusCircle aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
            <div className="flex-1 min-w-0">
              <span className="text-[13px] text-foreground font-medium">{row.name}</span>
              {row.detail && <span className="text-[12px] text-muted-foreground/60 ml-2">{row.detail}</span>}
            </div>
            <span className={`text-[12px] ${row.state === 'ok' ? 'text-muted-foreground' : 'text-muted-foreground/60'}`}>
              {row.source}
            </span>
            {row.cta && (
              <Button
                type="button"
                onClick={onAddFmp}
                className="shrink-0 text-[12px]"
                size="sm"
                variant="outline"
              >
                Add key
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

// ==================== Unified K-Line Datafeeds Link Card ====================

function DatafeedsSummaryCard({
  sources,
  bindingCount,
  onOpenCenter,
}: {
  sources: UnifiedDatafeedCatalogItem[]
  bindingCount: number
  onOpenCenter: () => void
}) {
  const officialActive = sources.filter((s) => s.origin === 'builtin' && s.active).length
  const customActive = sources.filter((s) => s.origin === 'workspace' && s.active).length
  const brokenCount = sources.filter((s) => s.enabled && s.health.status === 'broken').length

  return (
    <section className="mb-6 rounded-lg border border-border/70 bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Database aria-hidden className="size-4 shrink-0 text-primary" />
            <h2 className="text-[14px] leading-[19px] font-semibold text-foreground">K-line datafeeds</h2>
          </div>
          <p className="mt-1.5 max-w-[640px] text-[12px] leading-5 text-muted-foreground">
            Official K-line scripts (yfinance, Eastmoney, TWSE, FMP), custom Workspace hot scrapers, fork/override controls, and bound assets are managed in the Market Datafeeds Center.
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <span className="rounded-md bg-muted px-2 py-0.5 font-medium text-foreground/85">
              {officialActive} official active
            </span>
            <span className="rounded-md bg-muted px-2 py-0.5 font-medium text-foreground/85">
              {customActive} custom scrapers
            </span>
            <span className="rounded-md bg-muted px-2 py-0.5 font-medium text-foreground/85">
              {bindingCount} bound assets
            </span>
            {brokenCount > 0 && (
              <span className="rounded-md bg-destructive/15 px-2 py-0.5 font-medium text-destructive">
                {brokenCount} broken
              </span>
            )}
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onOpenCenter} className="shrink-0">
          Open Datafeeds Center
          <ArrowRight aria-hidden className="size-3.5" />
        </Button>
      </div>
    </section>
  )
}

// ==================== Advanced ====================

function AdvancedSection({
  open,
  onToggle,
  providerKeys,
  onKeyChange,
  hub,
  onHubChange,
  fmpRef,
  highlightFmp,
}: {
  open: boolean
  onToggle: () => void
  providerKeys: Record<string, string>
  onKeyChange: (keyName: string, value: string) => void
  hub: { enabled: boolean; baseUrl: string }
  onHubChange: (next: { enabled: boolean; baseUrl: string }) => void
  fmpRef: React.RefObject<HTMLDivElement | null>
  highlightFmp: boolean
}) {
  return (
    <section className="mb-8">
      <Button
        type="button"
        onClick={onToggle}
        className="px-1 text-[13px]"
        variant="ghost"
        size="sm"
        aria-expanded={open}
      >
        <ChevronRight aria-hidden className={`size-3.5 ${open ? 'rotate-90' : ''}`} />
        Advanced
      </Button>

      {open && (
        <div className="mt-2 rounded-lg border border-border/70 bg-card px-5">
          <KeyProvidersSection
            providerKeys={providerKeys}
            onKeyChange={onKeyChange}
            fmpRef={fmpRef}
            highlightFmp={highlightFmp}
          />

          <ConfigSection
            title="Data Hub Endpoint"
            description="Self-hosters point this at their own TraderHub instance."
          >
            <input
              type="text"
              value={hub.baseUrl}
              onChange={(e) => onHubChange({ ...hub, baseUrl: e.target.value })}
              placeholder="https://traderhub.openalice.ai"
              className={`${inputClass} max-w-[420px] font-mono text-[12px]`}
            />
          </ConfigSection>
        </div>
      )}
    </section>
  )
}

// ==================== Test Button ====================

type ProviderTestStatus = 'idle' | 'testing' | 'ok' | 'error'

function providerTestStatusLabel(providerName: string, status: ProviderTestStatus): string {
  switch (status) {
    case 'testing':
      return `Testing ${providerName} key`
    case 'ok':
      return `${providerName} key test passed`
    case 'error':
      return `${providerName} key test failed`
    default:
      return `Test ${providerName} key`
  }
}

function TestButton({
  providerName,
  status,
  disabled,
  onClick,
}: {
  providerName: string
  status: ProviderTestStatus
  disabled: boolean
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={providerTestStatusLabel(providerName, status)}
      variant="outline"
      size="default"
      className={`shrink-0 text-[13px] ${
        status === 'ok'
          ? 'border-success/50 text-success'
          : status === 'error'
            ? 'border-destructive/50 text-destructive'
            : 'text-muted-foreground'
      }`}
    >
      {status === 'testing' && <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />}
      {status === 'ok' && <CheckCircle2 aria-hidden className="size-3.5" />}
      {status === 'error' && <CircleAlert aria-hidden className="size-3.5" />}
      {status === 'testing' ? 'Testing' : status === 'ok' ? 'Passed' : status === 'error' ? 'Failed' : 'Test'}
    </Button>
  )
}

// ==================== Data Provider Keys (low-frequency) ====================

function KeyProvidersSection({
  providerKeys,
  onKeyChange,
  fmpRef,
  highlightFmp,
}: {
  providerKeys: Record<string, string>
  onKeyChange: (keyName: string, value: string) => void
  fmpRef: React.RefObject<HTMLDivElement | null>
  highlightFmp: boolean
}) {
  const [localKeys, setLocalKeys] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {}
    for (const p of ALL_PROVIDERS) init[p.key] = providerKeys[p.key] || ''
    return init
  })
  const [testStatus, setTestStatus] = useState<Record<string, ProviderTestStatus>>({})

  const handleKeyChange = (keyName: string, value: string) => {
    setLocalKeys((prev) => ({ ...prev, [keyName]: value }))
    setTestStatus((prev) => ({ ...prev, [keyName]: 'idle' }))
    onKeyChange(keyName, value)
  }

  const testProvider = async (keyName: string) => {
    const key = localKeys[keyName]
    if (!key) return
    setTestStatus((prev) => ({ ...prev, [keyName]: 'testing' }))
    try {
      const result = await api.marketData.testProvider(keyName, key)
      setTestStatus((prev) => ({ ...prev, [keyName]: result.ok ? 'ok' : 'error' }))
    } catch {
      setTestStatus((prev) => ({ ...prev, [keyName]: 'error' }))
    }
  }

  return (
    <ConfigSection
      title="Data Provider Keys"
      description="Low-frequency data — boards, economy, fundamentals — is served by the Data Hub. Add a key only to go direct, or to unlock the slice the hub doesn't serve (FMP fundamentals)."
    >
      <div className="space-y-4">
        {KEY_GROUPS.map((group, gi) => (
          <div key={gi}>
            {group.label && (
              <p className="mb-3 border-t border-border/40 pt-3 text-[11px] font-medium text-muted-foreground">
                {group.label}
              </p>
            )}
            <div className="space-y-4">
              {group.providers.map(({ key, name, desc, hint }) => {
                const status = testStatus[key] || 'idle'
                const isFmp = key === 'fmp'
                const inputId = `market-data-provider-${key}-key`
                const descriptionId = `${inputId}-description`
                const hintId = `${inputId}-hint`
                const statusId = `${inputId}-test-status`
                return (
                  <div
                    key={key}
                    ref={isFmp ? fmpRef : undefined}
                    className={`rounded-lg transition-shadow ${isFmp && highlightFmp ? 'ring-2 ring-primary/60' : ''}`}
                  >
                    <div className="mb-3.5 last:mb-0">
                      <label
                        htmlFor={inputId}
                        className="block text-[13px] text-foreground mb-1.5 font-medium"
                      >
                        {name}
                      </label>
                      <p id={descriptionId} className="text-[12px] text-muted-foreground/70 mb-2">
                        {desc}
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          id={inputId}
                          className={inputClass}
                          type="password"
                          value={localKeys[key]}
                          onChange={(e) => handleKeyChange(key, e.target.value)}
                          aria-label={`${name} API key`}
                          aria-describedby={`${descriptionId} ${hintId} ${statusId}`}
                          placeholder="Not configured"
                        />
                        <TestButton
                          providerName={name}
                          status={status}
                          disabled={!localKeys[key] || status === 'testing'}
                          onClick={() => testProvider(key)}
                        />
                      </div>
                      <p id={hintId} className="text-[12px] text-muted-foreground/60 mt-1">
                        {hint}
                      </p>
                      <span
                        id={statusId}
                        className="sr-only"
                        role="status"
                        aria-live="polite"
                      >
                        {status === 'idle' ? '' : providerTestStatusLabel(name, status)}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </ConfigSection>
  )
}
