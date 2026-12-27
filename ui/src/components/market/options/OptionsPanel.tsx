import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, RefreshCw, X } from 'lucide-react'
import { datafeedApi, type OptionChainSnapshot } from '../../../api/datafeed'
import type { AssetClass } from '../../../api/market'
import {
  buildPresetLegs,
  contractToLeg,
  daysToExpiration,
  enrichOptionContract,
  type EnrichedOptionContract,
  type StrategyLeg,
  type StrategyPresetId,
} from '../../../lib/options-math'
import { SegmentedControl } from '../../SegmentedControl'
import { Skeleton } from '../../StateViews'
import { Button } from '../../ui/button'
import { KlinePanel } from '../KlinePanel'
import {
  OptionChainTable,
  type ChainLayoutMode,
  type StrikeWindowMode,
} from './OptionChainTable'
import { StrategyBuilderPanel } from './StrategyBuilderPanel'
import {
  formatCompactInt,
  formatDelta,
  formatExpirationShort,
  formatIvPct,
  formatOptionPrice,
  formatStrike,
} from './format'

interface Props {
  symbol: string
  assetClass: AssetClass
  sourceId?: string
}

/**
 * TradingView-style Options Workspace:
 * 1. Header with underlying spot, source badge, expiration pills (with DTE), and layout/strike filters
 * 2. Interactive Strategy Builder (8 presets, Payoff Diagram, What-If sliders, live Portfolio Greeks)
 * 3. T-shaped Option Chain table (Calls | Strike | Puts, ITM shading, B/S quick-add, Contract K-line)
 * 4. Native `<dialog>` Contract K-Line modal powered directly by `KlinePanel` on `contract.barId`
 */
export function OptionsPanel({ symbol, assetClass, sourceId }: Props) {
  const { t } = useTranslation()
  const modalTitleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const reqSeqRef = useRef(0)

  const [chain, setChain] = useState<OptionChainSnapshot | null>(null)
  const [selectedExp, setSelectedExp] = useState<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [layout, setLayout] = useState<ChainLayoutMode>('straddle')
  const [strikeWindow, setStrikeWindow] = useState<StrikeWindowMode>('10')

  const [legs, setLegs] = useState<StrategyLeg[]>([])
  const [daysForward, setDaysForward] = useState(0)
  const [ivShiftPct, setIvShiftPct] = useState(0)
  const [inspectedContract, setInspectedContract] = useState<EnrichedOptionContract | null>(null)

  // Reset local state when switching underlying symbol.
  useEffect(() => {
    setChain(null)
    setSelectedExp(undefined)
    setLegs([])
    setDaysForward(0)
    setIvShiftPct(0)
    setInspectedContract(null)
    setError(null)
  }, [symbol, assetClass, sourceId])

  const fetchChain = useCallback(
    async (exp?: string, isManualRefresh = false) => {
      const reqId = ++reqSeqRef.current
      if (isManualRefresh) setRefreshing(true)
      else setLoading(true)
      setError(null)
      try {
        const res = await datafeedApi.optionChain({
          symbol,
          assetClass,
          sourceId,
          expiration: exp,
        })
        if (reqId !== reqSeqRef.current) return
        if (!res.ok || !res.chain) {
          setError(res.error || t('market.optionsLoadFailed'))
          return
        }
        setChain(res.chain)
        setSelectedExp(res.chain.selectedExpiration ?? exp)
      } catch (err) {
        if (reqId !== reqSeqRef.current) return
        setError(err instanceof Error ? err.message : t('market.optionsLoadFailed'))
      } finally {
        if (reqId === reqSeqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [symbol, assetClass, sourceId, t],
  )

  useEffect(() => {
    let active = true
    ;(async () => {
      if (!active) return
      await fetchChain(undefined, false)
    })()
    return () => {
      active = false
    }
  }, [fetchChain])

  // Synchronize native `<dialog>` open/close with `inspectedContract`.
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (inspectedContract) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') dialog.showModal()
        else dialog.setAttribute('open', '')
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
      dialog.returnValue = ''
    }
  }, [inspectedContract])

  const enrichedContracts = useMemo(() => {
    if (!chain) return []
    const nowMs = Date.now()
    return chain.contracts.map((c) => enrichOptionContract(c, chain.underlyingPrice, nowMs))
  }, [chain])

  const contractBySymbol = useMemo(() => {
    const map = new Map<string, EnrichedOptionContract>()
    for (const c of enrichedContracts) map.set(c.contractSymbol, c)
    return map
  }, [enrichedContracts])

  const spot = chain?.underlyingPrice ?? 0
  const contractSize = enrichedContracts[0]?.contractSize ?? (assetClass === 'crypto' ? 1 : 100)

  const handleSelectExpiration = (exp: string) => {
    if (exp === selectedExp) return
    setSelectedExp(exp)
    void fetchChain(exp, true)
  }

  const handleAddLeg = useCallback((contract: EnrichedOptionContract, side: 'buy' | 'sell') => {
    setLegs((prev) => {
      const existingIdx = prev.findIndex(
        (l) => l.contractSymbol === contract.contractSymbol && l.side === side,
      )
      if (existingIdx >= 0) {
        return prev.map((l, i) => (i === existingIdx ? { ...l, quantity: l.quantity + 1 } : l))
      }
      return [...prev, contractToLeg(contract, side, 1)]
    })
  }, [])

  const handleApplyPreset = useCallback(
    (preset: StrategyPresetId) => {
      if (enrichedContracts.length === 0 || !(spot > 0)) return
      const next = buildPresetLegs(preset, enrichedContracts, spot)
      if (next.length > 0) {
        setLegs(next)
        setDaysForward(0)
        setIvShiftPct(0)
      }
    },
    [enrichedContracts, spot],
  )

  const handleAddUnderlyingLeg = useCallback(() => {
    if (!(spot > 0)) return
    setLegs((prev) => [
      ...prev,
      {
        id: `underlying-${Date.now().toString(36)}`,
        side: 'buy',
        kind: 'underlying',
        contractSymbol: chain?.underlyingSymbol ?? symbol,
        strike: spot,
        contractSize,
        quantity: 1,
        entryPrice: Number(spot.toFixed(2)),
        priceSource: 'custom',
        iv: 0,
      },
    ])
  }, [spot, chain?.underlyingSymbol, symbol, contractSize])

  const handleUpdateLeg = useCallback((id: string, patch: Partial<StrategyLeg>) => {
    setLegs((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)))
  }, [])

  const handleRemoveLeg = useCallback((id: string) => {
    setLegs((prev) => prev.filter((l) => l.id !== id))
  }, [])

  const handleOpenLegChart = useCallback(
    (leg: StrategyLeg) => {
      if (!leg.contractSymbol) return
      const existing = contractBySymbol.get(leg.contractSymbol)
      if (existing) {
        setInspectedContract(existing)
        return
      }
      if (leg.kind === 'underlying') return
      setInspectedContract(
        enrichOptionContract(
          {
            contractSymbol: leg.contractSymbol,
            barId: leg.barId,
            underlyingSymbol: chain?.underlyingSymbol ?? symbol,
            expiration: leg.expiration ?? '',
            strike: leg.strike,
            optionType: leg.kind,
            contractSize: leg.contractSize,
            currency: chain?.currency,
            bid: leg.bid,
            ask: leg.ask,
            mark: leg.mark,
            last: leg.last,
            impliedVolatility: leg.iv,
          },
          spot || null,
        ),
      )
    },
    [contractBySymbol, chain?.underlyingSymbol, chain?.currency, symbol, spot],
  )

  if (loading && !chain) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-16 w-full rounded-xl" />
        <Skeleton className="h-52 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  if (error && !chain) {
    return (
      <div className="rounded-xl border border-border/70 bg-card/60 p-6 text-center">
        <p className="text-[13px] font-medium text-foreground">{t('market.optionsUnavailableTitle')}</p>
        <p className="mt-1 text-[12px] text-muted-foreground">{error}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => void fetchChain(selectedExp, false)}
        >
          <RefreshCw className="mr-1.5 size-3.5" aria-hidden />
          {t('market.optionsRetry')}
        </Button>
      </div>
    )
  }

  const nowMs = Date.now()

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* Toolbar: Spot + Source + Expiration Pills + Layout/Strike Controls */}
      <div className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-card/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold tracking-tight text-foreground">
              {chain?.underlyingSymbol ?? symbol}
            </span>
            {chain?.underlyingPrice != null && (
              <span className="rounded-md bg-muted px-2 py-0.5 text-[12px] font-semibold tabular-nums text-foreground">
                ${formatOptionPrice(chain.underlyingPrice)}
              </span>
            )}
            {chain?.sourceId && (
              <span className="rounded-md border border-border/70 bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {chain.sourceId} · {contractSize}×
              </span>
            )}
            {refreshing && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden />}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<ChainLayoutMode>
              value={layout}
              onChange={setLayout}
              ariaLabel={t('market.optionsLayoutAria')}
              compact
              options={[
                { value: 'straddle', label: t('market.optionsLayoutStraddle') },
                { value: 'calls', label: t('market.optionsCalls') },
                { value: 'puts', label: t('market.optionsPuts') },
              ]}
            />
            <SegmentedControl<StrikeWindowMode>
              value={strikeWindow}
              onChange={setStrikeWindow}
              ariaLabel={t('market.optionsStrikesAria')}
              compact
              options={[
                { value: '10', label: '±10' },
                { value: '20', label: '±20' },
                { value: 'all', label: t('market.optionsStrikesAll') },
              ]}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => void fetchChain(selectedExp, true)}
              disabled={refreshing}
              aria-label={t('market.optionsRefresh')}
            >
              <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
            </Button>
          </div>
        </div>

        {/* Expiration pills strip */}
        {chain && chain.expirations.length > 0 && (
          <div
            role="tablist"
            aria-label={t('market.optionsExpirationsAria')}
            className="scrollbar-hide flex items-center gap-1 overflow-x-auto pb-0.5"
          >
            {chain.expirations.map((exp) => {
              const active = exp === (selectedExp ?? chain.selectedExpiration)
              const dte = Math.max(0, Math.round(daysToExpiration(exp, nowMs)))
              return (
                <button
                  key={exp}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleSelectExpiration(exp)}
                  className={`shrink-0 rounded-md border px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors ${
                    active
                      ? 'border-primary/50 bg-primary/12 text-foreground shadow-xs'
                      : 'border-border/60 bg-background/60 text-muted-foreground hover:bg-accent hover:text-foreground'
                  }`}
                >
                  {formatExpirationShort(exp)}{' '}
                  <span className="text-[10px] opacity-75">{dte}d</span>
                </button>
              )
            })}
          </div>
        )}

        {error && (
          <p className="text-[11px] text-[var(--chart-negative)]" role="status">
            {error}
          </p>
        )}
      </div>

      {/* Strategy Builder + Payoff Chart */}
      <StrategyBuilderPanel
        legs={legs}
        spot={spot}
        currency={chain?.currency ?? 'USD'}
        daysForward={daysForward}
        ivShiftPct={ivShiftPct}
        onDaysForwardChange={setDaysForward}
        onIvShiftPctChange={setIvShiftPct}
        onApplyPreset={handleApplyPreset}
        onAddUnderlyingLeg={handleAddUnderlyingLeg}
        onUpdateLeg={handleUpdateLeg}
        onRemoveLeg={handleRemoveLeg}
        onClearLegs={() => {
          setLegs([])
          setDaysForward(0)
          setIvShiftPct(0)
        }}
        onOpenLegChart={handleOpenLegChart}
        hasContracts={!refreshing && enrichedContracts.length > 0 && spot > 0}
      />

      {/* T-shaped Option Chain Table */}
      <OptionChainTable
        contracts={enrichedContracts}
        spot={chain?.underlyingPrice ?? null}
        layout={layout}
        strikeWindow={strikeWindow}
        legs={legs}
        onAddLeg={handleAddLeg}
        onInspectContract={setInspectedContract}
      />

      {/* Single Option Contract K-Line Modal (native <dialog> top-layer modal) */}
      <dialog
        ref={dialogRef}
        aria-labelledby={modalTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={() => {
          if (dialogRef.current) dialogRef.current.returnValue = ''
          setInspectedContract(null)
        }}
        onClick={(e) => {
          const dialog = dialogRef.current
          if (!dialog || e.target !== dialog) return
          const rect = dialog.getBoundingClientRect()
          const outside =
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          if (outside) setInspectedContract(null)
        }}
        className="m-auto w-[min(920px,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/50 backdrop:backdrop-blur-[2px] [&::backdrop]:overflow-hidden [&::backdrop]:overscroll-contain"
      >
        {inspectedContract && (
          <div className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id={modalTitleId} className="font-mono text-[14px] font-semibold text-foreground">
                    {inspectedContract.contractSymbol}
                  </h2>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      inspectedContract.optionType === 'call'
                        ? 'bg-[var(--chart-positive-muted)] text-[var(--chart-positive)]'
                        : 'bg-[var(--chart-negative-muted)] text-[var(--chart-negative)]'
                    }`}
                  >
                    {inspectedContract.optionType}
                  </span>
                  <span className="text-[12px] font-medium tabular-nums text-muted-foreground">
                    {t('market.optionsStrike')} ${formatStrike(inspectedContract.strike)} ·{' '}
                    {formatExpirationShort(inspectedContract.expiration)} ({Math.round(inspectedContract.dte)}d)
                  </span>
                </div>

                {/* Live contract snapshot metrics */}
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] tabular-nums text-muted-foreground">
                  <span>
                    Bid <strong className="text-foreground">{formatOptionPrice(inspectedContract.bid)}</strong>
                  </span>
                  <span>
                    Ask <strong className="text-foreground">{formatOptionPrice(inspectedContract.ask)}</strong>
                  </span>
                  <span>
                    Mark <strong className="text-foreground">{formatOptionPrice(inspectedContract.mark ?? inspectedContract.mid)}</strong>
                  </span>
                  <span>
                    IV <strong className="text-foreground">{formatIvPct(inspectedContract.effectiveIv)}</strong>
                  </span>
                  <span>
                    Δ <strong className="text-foreground">{formatDelta(inspectedContract.computedDelta)}</strong>
                  </span>
                  <span>
                    Γ <strong className="text-foreground">{inspectedContract.computedGamma?.toFixed(4) ?? '—'}</strong>
                  </span>
                  <span>
                    Θ <strong className="text-foreground">{inspectedContract.computedTheta?.toFixed(3) ?? '—'}</strong>
                  </span>
                  <span>
                    Vol <strong className="text-foreground">{formatCompactInt(inspectedContract.volume)}</strong>
                  </span>
                  <span>
                    OI <strong className="text-foreground">{formatCompactInt(inspectedContract.openInterest)}</strong>
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-[11px] text-[var(--chart-positive)]"
                  onClick={() => handleAddLeg(inspectedContract, 'buy')}
                >
                  + Buy
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-[11px] text-[var(--chart-negative)]"
                  onClick={() => handleAddLeg(inspectedContract, 'sell')}
                >
                  + Sell
                </Button>
                <button
                  type="button"
                  onClick={() => setInspectedContract(null)}
                  aria-label={t('market.optionsCloseModal')}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            </div>

            <div className="h-[min(420px,55dvh)] w-full">
              <KlinePanel
                key={inspectedContract.barId ?? inspectedContract.contractSymbol}
                selection={{ symbol: inspectedContract.contractSymbol, assetClass }}
                source={inspectedContract.barId}
                displayTitle={inspectedContract.contractSymbol}
                embeddedInterval={assetClass === 'crypto' ? '1h' : '1d'}
              />
            </div>
          </div>
        )}
      </dialog>
    </div>
  )
}
