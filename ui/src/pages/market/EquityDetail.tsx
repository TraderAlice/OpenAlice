import { QuoteHeader } from '../../components/market/QuoteHeader'
import { ProfilePanel } from '../../components/market/ProfilePanel'
import { KeyMetricsPanel } from '../../components/market/KeyMetricsPanel'
import { FinancialStatementsPanel } from '../../components/market/FinancialStatementsPanel'
import { KlinePanel } from '../../components/market/KlinePanel'
import { TradeableContractsPanel } from '../../components/market/TradeableContractsPanel'

interface Props {
  symbol: string
  source?: string
  displayName?: string
  securityCode?: string
  klineOnly?: boolean
}

export function EquityDetail({ symbol, source, displayName, securityCode, klineOnly: klineOnlyProp }: Props) {
  // Eastmoney and custom Workspace scrapers focus on K-lines without US-equity
  // Yahoo/FMP fundamental cards, so render a clean K-line-first layout.
  const klineOnly = klineOnlyProp ?? (source?.startsWith('eastmoney|') === true)

  return (
    <div className="flex flex-col gap-3">
      {!klineOnly && <QuoteHeader symbol={symbol} />}

      <div className="h-[440px] shrink-0">
        <KlinePanel selection={{ symbol, assetClass: 'equity' }} source={source} displayTitle={klineOnly ? (displayName ?? securityCode ?? symbol.replace(/^[01]\./, '')) : undefined} />
      </div>

      {!klineOnly && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <ProfilePanel symbol={symbol} />
          <KeyMetricsPanel symbol={symbol} />
        </div>
      )}

      <TradeableContractsPanel symbol={klineOnly ? (securityCode ?? symbol.replace(/^[01]\./, '')) : symbol} assetClass="equity" />

      {!klineOnly && <FinancialStatementsPanel symbol={symbol} />}
    </div>
  )
}
