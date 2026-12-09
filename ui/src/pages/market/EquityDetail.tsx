import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { QuoteHeader } from '../../components/market/QuoteHeader'
import { ProfilePanel } from '../../components/market/ProfilePanel'
import { KeyMetricsPanel } from '../../components/market/KeyMetricsPanel'
import { FinancialStatementsPanel } from '../../components/market/FinancialStatementsPanel'
import { KlinePanel } from '../../components/market/KlinePanel'
import { TradeableContractsPanel } from '../../components/market/TradeableContractsPanel'
import { OptionsPanel } from '../../components/market/options/OptionsPanel'
import { SegmentedControl } from '../../components/SegmentedControl'

interface Props {
  symbol: string
  source?: string
  displayName?: string
  securityCode?: string
  klineOnly?: boolean
}

type EquityViewTab = 'overview' | 'options'

export function EquityDetail({ symbol, source, displayName, securityCode, klineOnly: klineOnlyProp }: Props) {
  const { t } = useTranslation()
  // Eastmoney and custom Workspace scrapers focus on K-lines without US-equity
  // Yahoo/FMP fundamental cards, so render a clean K-line-first layout.
  const klineOnly = klineOnlyProp ?? (source?.startsWith('eastmoney|') === true)
  const [view, setView] = useState<EquityViewTab>('overview')
  const effectiveView: EquityViewTab = klineOnly ? 'overview' : view

  return (
    <div className="flex flex-col gap-3">
      {!klineOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <QuoteHeader symbol={symbol} />
          </div>
          <SegmentedControl<EquityViewTab>
            value={effectiveView}
            onChange={setView}
            ariaLabel={t('market.optionsViewAria')}
            options={[
              { value: 'overview', label: t('market.optionsTabOverview') },
              { value: 'options', label: t('market.optionsTabOptions') },
            ]}
          />
        </div>
      )}

      {effectiveView === 'options' ? (
        <OptionsPanel symbol={symbol} assetClass="equity" />
      ) : (
        <>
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
        </>
      )}
    </div>
  )
}
