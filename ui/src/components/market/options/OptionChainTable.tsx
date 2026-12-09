import { Fragment, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { CandlestickChart } from 'lucide-react'
import type { EnrichedOptionContract, StrategyLeg } from '../../../lib/options-math'
import {
  formatCompactInt,
  formatDelta,
  formatIvPct,
  formatOptionPrice,
  formatStrike,
} from './format'

export type ChainLayoutMode = 'straddle' | 'calls' | 'puts'
export type StrikeWindowMode = '10' | '20' | 'all'

interface Props {
  contracts: EnrichedOptionContract[]
  spot: number | null
  layout: ChainLayoutMode
  strikeWindow: StrikeWindowMode
  legs: StrategyLeg[]
  onAddLeg: (contract: EnrichedOptionContract, side: 'buy' | 'sell') => void
  onInspectContract: (contract: EnrichedOptionContract) => void
}

interface StrikeRow {
  strike: number
  call?: EnrichedOptionContract
  put?: EnrichedOptionContract
}

function ActionCell({
  contract,
  netQty,
  onAddLeg,
  onInspectContract,
  align,
}: {
  contract?: EnrichedOptionContract
  netQty: number
  onAddLeg: (contract: EnrichedOptionContract, side: 'buy' | 'sell') => void
  onInspectContract: (contract: EnrichedOptionContract) => void
  align: 'left' | 'right'
}) {
  const { t } = useTranslation()
  if (!contract) return <td className="px-2 py-1.5 text-center text-muted-foreground/40">—</td>
  return (
    <td className="px-2 py-1.5 whitespace-nowrap">
      <div className={`flex items-center gap-1 ${align === 'right' ? 'justify-end' : 'justify-start'}`}>
        <button
          type="button"
          onClick={() => onAddLeg(contract, 'buy')}
          title={`Buy ${contract.contractSymbol}`}
          aria-label={`Buy ${contract.contractSymbol}`}
          className="inline-flex h-5 w-5 items-center justify-center rounded border border-[var(--chart-positive)]/40 bg-[var(--chart-positive-muted)]/60 text-[10px] font-bold text-[var(--chart-positive)] transition-colors hover:bg-[var(--chart-positive)] hover:text-background"
        >
          B
        </button>
        <button
          type="button"
          onClick={() => onAddLeg(contract, 'sell')}
          title={`Sell ${contract.contractSymbol}`}
          aria-label={`Sell ${contract.contractSymbol}`}
          className="inline-flex h-5 w-5 items-center justify-center rounded border border-[var(--chart-negative)]/40 bg-[var(--chart-negative-muted)]/60 text-[10px] font-bold text-[var(--chart-negative)] transition-colors hover:bg-[var(--chart-negative)] hover:text-background"
        >
          S
        </button>
        <button
          type="button"
          onClick={() => onInspectContract(contract)}
          title={t('market.optionsOpenContractKline')}
          aria-label={`Chart ${contract.contractSymbol}`}
          className="inline-flex h-5 w-5 items-center justify-center rounded border border-border/60 text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground"
        >
          <CandlestickChart className="size-3" aria-hidden />
        </button>
        {netQty !== 0 && (
          <span
            className={`rounded px-1 text-[10px] font-bold tabular-nums ${
              netQty > 0
                ? 'bg-[var(--chart-positive-muted)] text-[var(--chart-positive)]'
                : 'bg-[var(--chart-negative-muted)] text-[var(--chart-negative)]'
            }`}
          >
            {netQty > 0 ? `+${netQty}` : netQty}
          </span>
        )}
      </div>
    </td>
  )
}

export function OptionChainTable({
  contracts,
  spot,
  layout,
  strikeWindow,
  legs,
  onAddLeg,
  onInspectContract,
}: Props) {
  const { t } = useTranslation()

  const netQtyBySymbol = useMemo(() => {
    const map = new Map<string, number>()
    for (const leg of legs) {
      if (!leg.contractSymbol) continue
      const delta = leg.side === 'buy' ? leg.quantity : -leg.quantity
      map.set(leg.contractSymbol, (map.get(leg.contractSymbol) ?? 0) + delta)
    }
    return map
  }, [legs])

  const { rows, atmDividerBeforeIdx } = useMemo(() => {
    const byStrike = new Map<number, StrikeRow>()
    for (const c of contracts) {
      const existing = byStrike.get(c.strike) ?? { strike: c.strike }
      if (c.optionType === 'call') existing.call = c
      else existing.put = c
      byStrike.set(c.strike, existing)
    }
    const allSorted = Array.from(byStrike.values()).sort((a, b) => a.strike - b.strike)

    let visible = allSorted
    if (strikeWindow !== 'all' && allSorted.length > 0 && spot && spot > 0) {
      const half = Number(strikeWindow)
      let atmIdx = 0
      let bestDiff = Math.abs(allSorted[0]!.strike - spot)
      for (let i = 1; i < allSorted.length; i++) {
        const diff = Math.abs(allSorted[i]!.strike - spot)
        if (diff < bestDiff) {
          bestDiff = diff
          atmIdx = i
        }
      }
      const start = Math.max(0, atmIdx - half)
      const end = Math.min(allSorted.length, atmIdx + half + 1)
      visible = allSorted.slice(start, end)
    }

    let dividerIdx = -1
    if (spot && spot > 0 && visible.length > 0) {
      for (let i = 0; i < visible.length; i++) {
        if (visible[i]!.strike > spot) {
          dividerIdx = i
          break
        }
      }
    }

    return { rows: visible, atmDividerBeforeIdx: dividerIdx }
  }, [contracts, spot, strikeWindow])

  const showCalls = layout === 'straddle' || layout === 'calls'
  const showPuts = layout === 'straddle' || layout === 'puts'
  const colSpanTotal = (showCalls ? 7 : 0) + 1 + (showPuts ? 7 : 0)

  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-border/70 bg-card/50 px-4 py-8 text-center text-[12px] text-muted-foreground">
        {t('market.optionsNoContracts')}
      </div>
    )
  }

  return (
    <div className="min-w-0 w-full overflow-x-auto rounded-xl border border-border/70 bg-card/60">
      <table className="w-full border-collapse text-[11px] tabular-nums">
        <thead>
          {layout === 'straddle' && (
            <tr className="border-b border-border/60 bg-muted/35 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              <th colSpan={7} className="px-3 py-1.5 text-left text-[var(--chart-positive)]">
                {t('market.optionsCalls')}
              </th>
              <th className="border-x border-border/60 bg-muted/50 px-3 py-1.5 text-center text-foreground">
                {t('market.optionsStrike')}
              </th>
              <th colSpan={7} className="px-3 py-1.5 text-right text-[var(--chart-negative)]">
                {t('market.optionsPuts')}
              </th>
            </tr>
          )}
          <tr className="border-b border-border/70 bg-muted/25 text-[10px] font-medium text-muted-foreground">
            {showCalls && (
              <>
                <th className="px-2 py-2 text-left">{t('market.optionsActions')}</th>
                <th className="px-2 py-2 text-right">OI</th>
                <th className="px-2 py-2 text-right">Vol</th>
                <th className="px-2 py-2 text-right">IV</th>
                <th className="px-2 py-2 text-right">Δ</th>
                <th className="px-2 py-2 text-right">Bid</th>
                <th className="px-2 py-2 text-right">Ask</th>
              </>
            )}
            <th className="border-x border-border/60 bg-muted/45 px-3 py-2 text-center font-semibold text-foreground">
              {t('market.optionsStrike')}
            </th>
            {showPuts && (
              <>
                <th className="px-2 py-2 text-right">Bid</th>
                <th className="px-2 py-2 text-right">Ask</th>
                <th className="px-2 py-2 text-right">Δ</th>
                <th className="px-2 py-2 text-right">IV</th>
                <th className="px-2 py-2 text-right">Vol</th>
                <th className="px-2 py-2 text-right">OI</th>
                <th className="px-2 py-2 text-right">{t('market.optionsActions')}</th>
              </>
            )}
          </tr>
        </thead>

        <tbody className="divide-y divide-border/40">
          {rows.map((row, idx) => {
            const call = row.call
            const put = row.put
            const callItm = call?.inTheMoney ?? (spot != null && spot > 0 ? row.strike < spot : false)
            const putItm = put?.inTheMoney ?? (spot != null && spot > 0 ? row.strike > spot : false)
            const callQty = call ? (netQtyBySymbol.get(call.contractSymbol) ?? 0) : 0
            const putQty = put ? (netQtyBySymbol.get(put.contractSymbol) ?? 0) : 0
            const callCellBg = callItm ? 'bg-primary/[0.045]' : ''
            const putCellBg = putItm ? 'bg-primary/[0.045]' : ''

            return (
              <Fragment key={row.strike}>
                {idx === atmDividerBeforeIdx && spot != null && (
                  <tr data-testid="atm-spot-divider" className="bg-primary/10">
                    <td
                      colSpan={colSpanTotal}
                      className="px-3 py-1 text-center text-[11px] font-semibold tracking-tight text-primary"
                    >
                      {t('market.optionsSpotDivider', { price: formatOptionPrice(spot) })}
                    </td>
                  </tr>
                )}
                <tr className="transition-colors hover:bg-accent/40">
                  {showCalls && (
                    <>
                      <ActionCell
                        contract={call}
                        netQty={callQty}
                        onAddLeg={onAddLeg}
                        onInspectContract={onInspectContract}
                        align="left"
                      />
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${callCellBg}`}>
                        {formatCompactInt(call?.openInterest)}
                      </td>
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${callCellBg}`}>
                        {formatCompactInt(call?.volume)}
                      </td>
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${callCellBg}`}>
                        {formatIvPct(call?.effectiveIv)}
                      </td>
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${callCellBg}`}>
                        {formatDelta(call?.computedDelta)}
                      </td>
                      <td className={`px-2 py-1.5 text-right font-medium text-foreground ${callCellBg}`}>
                        {formatOptionPrice(call?.bid ?? call?.mark)}
                      </td>
                      <td className={`px-2 py-1.5 text-right font-medium text-foreground ${callCellBg}`}>
                        {formatOptionPrice(call?.ask ?? call?.last)}
                      </td>
                    </>
                  )}

                  <td className="border-x border-border/60 bg-muted/35 px-3 py-1.5 text-center font-semibold text-foreground whitespace-nowrap">
                    {formatStrike(row.strike)}
                  </td>

                  {showPuts && (
                    <>
                      <td className={`px-2 py-1.5 text-right font-medium text-foreground ${putCellBg}`}>
                        {formatOptionPrice(put?.bid ?? put?.mark)}
                      </td>
                      <td className={`px-2 py-1.5 text-right font-medium text-foreground ${putCellBg}`}>
                        {formatOptionPrice(put?.ask ?? put?.last)}
                      </td>
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${putCellBg}`}>
                        {formatDelta(put?.computedDelta)}
                      </td>
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${putCellBg}`}>
                        {formatIvPct(put?.effectiveIv)}
                      </td>
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${putCellBg}`}>
                        {formatCompactInt(put?.volume)}
                      </td>
                      <td className={`px-2 py-1.5 text-right text-muted-foreground ${putCellBg}`}>
                        {formatCompactInt(put?.openInterest)}
                      </td>
                      <ActionCell
                        contract={put}
                        netQty={putQty}
                        onAddLeg={onAddLeg}
                        onInspectContract={onInspectContract}
                        align="right"
                      />
                    </>
                  )}
                </tr>
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
