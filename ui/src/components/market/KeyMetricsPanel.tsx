import { useEffect, useState } from 'react'
import { marketApi, type KeyMetrics, type FinancialRatios } from '../../api/market'
import { Skeleton } from '../StateViews'
import { Card } from './Card'
import { fmtNumber, fmtPercent, fmtMoneyShort } from './format'

interface Props {
  symbol: string
}

type Loaded = { metrics: KeyMetrics | null; ratios: FinancialRatios | null }

function firstRecord<T extends Record<string, unknown>>(rows: T[] | null | undefined): T | null {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const first = rows[0]
  return first && typeof first === 'object' ? first : null
}

function mergeMetricsAndRatios(
  ratios: FinancialRatios | null,
  metrics: KeyMetrics | null,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  for (const src of [ratios, metrics]) {
    if (!src) continue
    for (const [k, v] of Object.entries(src)) {
      if (v !== null && v !== undefined) {
        merged[k] = v
      } else if (!(k in merged)) {
        merged[k] = v
      }
    }
  }
  return merged
}

export function KeyMetricsPanel({ symbol }: Props) {
  const [data, setData] = useState<Loaded | null>(null)
  const [provider, setProvider] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const fetch = (isInitial: boolean) => {
      if (isInitial) {
        setLoading(true)
        setError(null)
        setData(null)
      }
      // Metrics and ratios both feed this panel, but ratios isn't implemented
      // on every provider (yfinance returns `{ results: [], unsupported: true }`
      // or 502s when FMP isn't configured). Use allSettled so an empty or
      // failing ratios response never discards yfinance key metrics.
      Promise.allSettled([marketApi.equity.metrics(symbol), marketApi.equity.ratios(symbol)])
        .then(([mRes, rRes]) => {
          if (cancelled) return
          const m = mRes.status === 'fulfilled' ? mRes.value : null
          const r = rRes.status === 'fulfilled' ? rRes.value : null
          const metrics = firstRecord(m?.results)
          const ratios = firstRecord(r?.results)
          if (!metrics && !ratios) {
            if (isInitial) {
              const rejectMsg = (x: PromiseSettledResult<unknown>) =>
                x.status === 'rejected' ? (x.reason instanceof Error ? x.reason.message : String(x.reason)) : undefined
              setError(rejectMsg(mRes) ?? m?.error ?? rejectMsg(rRes) ?? r?.error ?? 'No data')
            }
            return
          }
          setError(null)
          setData({ metrics, ratios })
          setProvider((metrics ? m?.provider : undefined) ?? (ratios ? r?.provider : undefined) ?? m?.provider ?? r?.provider ?? null)
        })
        .finally(() => { if (!cancelled && isInitial) setLoading(false) })
    }
    fetch(true)
    // Market cap / valuation ratios move with price; refresh every 5 min so
    // an overnight-open tab doesn't show stale numbers. Less aggressive than
    // the quote header because these fields are less price-immediate.
    const timer = setInterval(() => fetch(false), 300_000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [symbol])

  // Ratios gives us valuation + margins; metrics gives market_cap, EV, ROE/ROA
  // (and on yfinance, valuation + margins too). Merge non-null fields with
  // metrics winning where both return a concrete value.
  const both = mergeMetricsAndRatios(data?.ratios ?? null, data?.metrics ?? null)

  // Curated list of what most investors glance at. Canonical snake_case keys
  // come first, with provider-specific aliases (yfinance peg_ratio / FMP *TTM)
  // as fallbacks.
  const rows: Array<[string, string]> = [
    ['P/E',           fmtNumber(both.price_to_earnings ?? both.pe_ratio)],
    ['PEG',           fmtNumber(both.peg_ratio_ttm ?? both.peg_ratio ?? both.priceToEarningsGrowthRatioTTM)],
    ['P/S',           fmtNumber(both.price_to_sales ?? both.priceToSalesRatioTTM)],
    ['P/B',           fmtNumber(both.price_to_book ?? both.priceToBookRatioTTM)],
    ['EV/EBITDA',     fmtNumber(both.ev_to_ebitda ?? both.enterpriseValueMultipleTTM)],
    ['EV/Sales',      fmtNumber(both.ev_to_sales ?? both.evToSalesTTM)],
    ['Div Yield',     fmtPercent(both.dividend_yield ?? both.dividendYieldTTM)],
    ['ROE',           fmtPercent(both.return_on_equity ?? both.returnOnEquityTTM)],
    ['ROA',           fmtPercent(both.return_on_assets ?? both.returnOnAssetsTTM)],
    ['Gross Margin',  fmtPercent(both.gross_profit_margin ?? both.grossProfitMarginTTM)],
    ['Op Margin',     fmtPercent(both.operating_profit_margin ?? both.operatingProfitMarginTTM)],
    ['Net Margin',    fmtPercent(both.net_profit_margin ?? both.netProfitMarginTTM)],
    ['Debt/Equity',   fmtNumber(both.debt_to_equity ?? both.debtEquityRatioTTM)],
    ['Current Ratio', fmtNumber(both.current_ratio ?? both.currentRatioTTM)],
    ['Market Cap',    fmtMoneyShort(both.marketCap ?? both.market_cap)],
    ['Enterprise V',  fmtMoneyShort(both.enterprise_value ?? both.enterpriseValueTTM)],
  ]

  // Compose a hover hint that explains where the numbers came from, which
  // endpoints were merged, and flags provider-specific gaps the user is
  // most likely to notice. Extend when more caveats earn a mention.
  const infoLines: string[] = [
    provider ? `Source: ${provider}` : 'Source: (unknown)',
    'Endpoints: /equity/fundamental/metrics + /equity/fundamental/ratios',
    'Values are trailing-twelve-months where applicable; market cap is live.',
  ]
  if (data && !data.ratios && data.metrics) {
    infoLines.push('Note: ratios endpoint not implemented by this provider — showing metrics only.')
  }
  const info = infoLines.join('\n')

  return (
    <Card title="Key Metrics" info={info}>
      {loading && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]" aria-hidden="true">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-baseline justify-between border-b border-border/30 py-1 last:border-b-0">
              <Skeleton className="h-3 w-16 rounded" />
              <Skeleton className="h-3 w-12 rounded" />
            </div>
          ))}
        </dl>
      )}
      {error && !loading && <div className="text-[12px] text-destructive">{error}</div>}
      {!loading && !error && data && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between border-b border-border/30 py-1 last:border-b-0">
              <dt className="text-muted-foreground/70">{k}</dt>
              <dd className="font-mono text-foreground tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  )
}
