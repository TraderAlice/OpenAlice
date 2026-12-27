import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CandlestickChart, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { Button } from '../../ui/button'
import {
  evaluateStrategyPayoff,
  type LegPriceSource,
  type StrategyLeg,
  type StrategyPresetId,
} from '../../../lib/options-math'
import { PayoffChart } from './PayoffChart'
import {
  formatExpirationShort,
  formatMoney,
  formatOptionPrice,
  formatSignedMoney,
  formatStrike,
} from './format'

interface Props {
  legs: StrategyLeg[]
  spot: number
  currency?: string
  daysForward: number
  ivShiftPct: number
  onDaysForwardChange: (days: number) => void
  onIvShiftPctChange: (pct: number) => void
  onApplyPreset: (preset: StrategyPresetId) => void
  onAddUnderlyingLeg: () => void
  onUpdateLeg: (id: string, patch: Partial<StrategyLeg>) => void
  onRemoveLeg: (id: string) => void
  onClearLegs: () => void
  onOpenLegChart: (leg: StrategyLeg) => void
  hasContracts: boolean
}

const PRESETS = [
  { id: 'long-call', labelKey: 'market.optionsPresetLongCall' },
  { id: 'long-put', labelKey: 'market.optionsPresetLongPut' },
  { id: 'bull-call-spread', labelKey: 'market.optionsPresetBullCallSpread' },
  { id: 'bear-put-spread', labelKey: 'market.optionsPresetBearPutSpread' },
  { id: 'straddle', labelKey: 'market.optionsPresetStraddle' },
  { id: 'strangle', labelKey: 'market.optionsPresetStrangle' },
  { id: 'iron-condor', labelKey: 'market.optionsPresetIronCondor' },
  { id: 'covered-call', labelKey: 'market.optionsPresetCoveredCall' },
] as const satisfies ReadonlyArray<{ id: StrategyPresetId; labelKey: string }>

function priceForSource(leg: StrategyLeg, src: LegPriceSource): number {
  if (src === 'bid' && leg.bid != null && leg.bid > 0) return leg.bid
  if (src === 'ask' && leg.ask != null && leg.ask > 0) return leg.ask
  if (src === 'last' && leg.last != null && leg.last > 0) return leg.last
  if (src === 'mid') {
    if (leg.bid != null && leg.ask != null && leg.bid > 0 && leg.ask > 0) {
      return Number(((leg.bid + leg.ask) / 2).toFixed(4))
    }
    if (leg.mark != null && leg.mark > 0) return leg.mark
    if (leg.last != null && leg.last > 0) return leg.last
  }
  return leg.entryPrice
}

export function StrategyBuilderPanel({
  legs,
  spot,
  currency = 'USD',
  daysForward,
  ivShiftPct,
  onDaysForwardChange,
  onIvShiftPctChange,
  onApplyPreset,
  onAddUnderlyingLeg,
  onUpdateLeg,
  onRemoveLeg,
  onClearLegs,
  onOpenLegChart,
  hasContracts,
}: Props) {
  const { t } = useTranslation()

  const evaluation = useMemo(
    () =>
      evaluateStrategyPayoff({
        legs,
        spot,
        daysForward,
        ivShiftPct,
      }),
    [legs, spot, daysForward, ivShiftPct],
  )

  const maxForwardDays = Math.max(1, Math.round(evaluation.horizonDays))
  const clampedDays = Math.min(daysForward, maxForwardDays)
  const isWhatIfModified = clampedDays > 0 || ivShiftPct !== 0

  return (
    <section
      aria-label={t('market.optionsBuilderTitle')}
      className="@container min-w-0 rounded-xl border border-border/70 bg-card/60 p-3.5"
    >
      {/* Header + Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold tracking-tight text-foreground">
            {t('market.optionsBuilderTitle')}
          </h3>
          {legs.length > 0 && (
            <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[10px] font-medium tabular-nums text-primary">
              {t('market.optionsLegsCount', { count: legs.length })}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={!hasContracts}
              onClick={() => onApplyPreset(preset.id)}
              className="rounded-md border border-border/70 bg-background/70 px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t(preset.labelKey)}
            </button>
          ))}
          {legs.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={onClearLegs}
            >
              <Trash2 className="mr-1 size-3" aria-hidden />
              {t('market.optionsClear')}
            </Button>
          )}
        </div>
      </div>

      {legs.length === 0 ? (
        <div className="mt-3 rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-4 text-center text-[12px] text-muted-foreground">
          {t('market.optionsBuilderEmpty')}
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-1 gap-3.5 @[54rem]:grid-cols-[minmax(0,1.45fr)_minmax(320px,1fr)]">
          {/* Left: Risk Summary + Payoff Chart + What-If Sliders + Portfolio Greeks */}
          <div className="flex min-w-0 flex-col gap-3">
            {/* Risk Metrics KPI Strip */}
            <div className="grid grid-cols-2 gap-2 @[32rem]:grid-cols-4">
              <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {evaluation.netDebit >= 0 ? t('market.optionsNetDebit') : t('market.optionsNetCredit')}
                </div>
                <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-foreground">
                  {formatMoney(Math.abs(evaluation.netDebit), currency)}
                </div>
              </div>

              <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t('market.optionsMaxProfit')}
                </div>
                <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-[var(--chart-positive)]">
                  {evaluation.maxProfit === 'unlimited'
                    ? t('market.optionsUnlimited')
                    : formatSignedMoney(evaluation.maxProfit, currency)}
                </div>
              </div>

              <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t('market.optionsMaxLoss')}
                </div>
                <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-[var(--chart-negative)]">
                  {evaluation.maxLoss === 'unlimited'
                    ? t('market.optionsUnlimited')
                    : formatSignedMoney(evaluation.maxLoss, currency)}
                </div>
              </div>

              <div className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t('market.optionsBreakeven')}
                </div>
                <div
                  className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-[11px] font-semibold leading-snug tabular-nums text-foreground"
                  title={evaluation.breakevens.map((b) => `$${formatOptionPrice(b)}`).join(' / ')}
                >
                  {evaluation.breakevens.length > 0
                    ? evaluation.breakevens.map((b, idx) => (
                        <span key={idx}>
                          {idx > 0 && <span className="mr-1.5 text-muted-foreground">/</span>}
                          ${formatOptionPrice(b)}
                        </span>
                      ))
                    : '—'}
                </div>
              </div>
            </div>

            {/* Payoff Diagram */}
            <PayoffChart
              points={evaluation.points}
              spot={spot}
              breakevens={evaluation.breakevens}
              currency={currency}
              expirationLabel={t('market.optionsAtExpiration')}
              whatIfLabel={t('market.optionsTheoretical')}
              spotLabel={t('market.optionsSpot')}
              breakevenLabel={t('market.optionsBreakeven')}
              daysForward={clampedDays}
              ivShiftPct={ivShiftPct}
            />

            {/* What-If Simulator & Portfolio Greeks */}
            <div className="flex flex-col gap-2.5 rounded-lg border border-border/60 bg-background/50 p-2.5">
              <div className="grid grid-cols-1 gap-x-4 gap-y-2 @[34rem]:grid-cols-2">
                <label className="flex min-w-0 items-center gap-2 text-[11px]">
                  <span className="shrink-0 font-medium text-muted-foreground">
                    {t('market.optionsDaysForward')}
                  </span>
                  <input
                    type="range"
                    aria-label={t('market.optionsDaysForward')}
                    min={0}
                    max={maxForwardDays}
                    step={1}
                    value={clampedDays}
                    onChange={(e) => onDaysForwardChange(Number(e.target.value))}
                    className="h-1.5 w-full min-w-0 flex-1 cursor-pointer accent-primary"
                  />
                  <span className="shrink-0 text-right font-mono text-[11px] tabular-nums text-foreground">
                    +{clampedDays}d/{maxForwardDays}d
                  </span>
                </label>

                <label className="flex min-w-0 items-center gap-2 text-[11px]">
                  <span className="shrink-0 font-medium text-muted-foreground">
                    {t('market.optionsIvShift')}
                  </span>
                  <input
                    type="range"
                    aria-label={t('market.optionsIvShift')}
                    min={-30}
                    max={30}
                    step={1}
                    value={ivShiftPct}
                    onChange={(e) => onIvShiftPctChange(Number(e.target.value))}
                    className="h-1.5 w-full min-w-0 flex-1 cursor-pointer accent-primary"
                  />
                  <span className="w-10 shrink-0 text-right font-mono text-[11px] tabular-nums text-foreground">
                    {ivShiftPct > 0 ? `+${ivShiftPct}%` : `${ivShiftPct}%`}
                  </span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2 text-[11px] tabular-nums">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-medium text-muted-foreground">{t('market.optionsPortfolioGreeks')}</span>
                  <span>
                    <span className="text-muted-foreground">Δ </span>
                    <span className="font-semibold text-foreground">{evaluation.greeks.delta.toFixed(2)}</span>
                  </span>
                  <span>
                    <span className="text-muted-foreground">Γ </span>
                    <span className="font-semibold text-foreground">{evaluation.greeks.gamma.toFixed(4)}</span>
                  </span>
                  <span>
                    <span className="text-muted-foreground">Θ/d </span>
                    <span className={evaluation.greeks.thetaPerDay >= 0 ? 'font-semibold text-[var(--chart-positive)]' : 'font-semibold text-[var(--chart-negative)]'}>
                      {formatSignedMoney(evaluation.greeks.thetaPerDay, currency)}
                    </span>
                  </span>
                  <span>
                    <span className="text-muted-foreground">ν </span>
                    <span className="font-semibold text-foreground">
                      {formatSignedMoney(evaluation.greeks.vegaPer1Pct, currency)}
                    </span>
                  </span>
                </div>

                {isWhatIfModified && (
                  <button
                    type="button"
                    onClick={() => {
                      onDaysForwardChange(0)
                      onIvShiftPctChange(0)
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <RotateCcw className="size-3" aria-hidden />
                    {t('market.optionsResetWhatIf')}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Right: Editable Strategy Legs */}
          <div className="flex min-w-0 flex-col rounded-lg border border-border/60 bg-background/50">
            <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t('market.optionsActiveLegs')}
              </span>
              <button
                type="button"
                onClick={onAddUnderlyingLeg}
                className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <Plus className="size-3" aria-hidden />
                {t('market.optionsAddUnderlying')}
              </button>
            </div>

            <div className="divide-y divide-border/50 overflow-y-auto max-h-[340px]">
              {legs.map((leg) => (
                <div
                  key={leg.id}
                  data-testid={`strategy-leg-${leg.contractSymbol ?? leg.kind}`}
                  className="flex flex-col gap-1.5 px-3 py-2 text-[12px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => onUpdateLeg(leg.id, { side: leg.side === 'buy' ? 'sell' : 'buy' })}
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide transition-colors ${
                          leg.side === 'buy'
                            ? 'bg-[var(--chart-positive-muted)] text-[var(--chart-positive)]'
                            : 'bg-[var(--chart-negative-muted)] text-[var(--chart-negative)]'
                        }`}
                        title={t('market.optionsToggleSide')}
                      >
                        {leg.side === 'buy' ? 'BUY' : 'SELL'}
                      </button>

                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase text-foreground">
                        {leg.kind === 'call' ? 'CALL' : leg.kind === 'put' ? 'PUT' : 'SPOT'}
                      </span>

                      <span className="truncate font-semibold tabular-nums text-foreground">
                        {leg.kind === 'underlying'
                          ? `${leg.contractSymbol ?? 'Underlying'} ×${leg.contractSize}`
                          : `$${formatStrike(leg.strike)}`}
                      </span>

                      {leg.expiration && (
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {formatExpirationShort(leg.expiration)}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {leg.barId && (
                        <button
                          type="button"
                          onClick={() => onOpenLegChart(leg)}
                          title={t('market.optionsOpenContractKline')}
                          aria-label={`${t('market.optionsOpenContractKline')} ${leg.contractSymbol ?? ''}`}
                          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <CandlestickChart className="size-3.5" aria-hidden />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveLeg(leg.id)}
                        aria-label={t('market.optionsRemoveLeg')}
                        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <X className="size-3.5" aria-hidden />
                      </button>
                    </div>
                  </div>

                  {/* Qty + Entry Price Controls */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
                    <div className="inline-flex items-center gap-1 rounded border border-border/60 bg-background">
                      <button
                        type="button"
                        aria-label="Decrease quantity"
                        onClick={() => onUpdateLeg(leg.id, { quantity: Math.max(1, leg.quantity - 1) })}
                        className="px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        −
                      </button>
                      <span className="min-w-5 text-center font-medium text-foreground">{leg.quantity}</span>
                      <button
                        type="button"
                        aria-label="Increase quantity"
                        onClick={() => onUpdateLeg(leg.id, { quantity: leg.quantity + 1 })}
                        className="px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        +
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      {leg.kind !== 'underlying' && (
                        <select
                          aria-label="Price source"
                          value={leg.priceSource}
                          onChange={(e) => {
                            const nextSrc = e.target.value as LegPriceSource
                            onUpdateLeg(leg.id, {
                              priceSource: nextSrc,
                              entryPrice: nextSrc === 'custom' ? leg.entryPrice : priceForSource(leg, nextSrc),
                            })
                          }}
                          className="h-6 rounded border border-border/60 bg-background px-1 text-[10px] text-muted-foreground outline-none"
                        >
                          <option value="mid">Mid</option>
                          {leg.bid != null && leg.bid > 0 && <option value="bid">Bid</option>}
                          {leg.ask != null && leg.ask > 0 && <option value="ask">Ask</option>}
                          {leg.last != null && leg.last > 0 && <option value="last">Last</option>}
                          <option value="custom">Custom</option>
                        </select>
                      )}
                      <input
                        type="number"
                        step="any"
                        min={0}
                        aria-label="Entry price"
                        value={leg.entryPrice}
                        onChange={(e) => {
                          const val = Number(e.target.value)
                          if (Number.isFinite(val) && val >= 0) {
                            onUpdateLeg(leg.id, { entryPrice: val, priceSource: 'custom' })
                          }
                        }}
                        className="h-6 w-20 rounded border border-border/60 bg-background px-1.5 text-right font-mono text-[11px] text-foreground outline-none focus:border-primary"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
