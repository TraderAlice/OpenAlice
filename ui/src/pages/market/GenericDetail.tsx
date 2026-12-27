import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KlinePanel } from '../../components/market/KlinePanel'
import { TradeableContractsPanel } from '../../components/market/TradeableContractsPanel'
import { OptionsPanel } from '../../components/market/options/OptionsPanel'
import { SegmentedControl } from '../../components/SegmentedControl'
import type { AssetClass } from '../../api/market'

interface Props {
  symbol: string
  assetClass: AssetClass
  source?: string
}

type GenericViewTab = 'overview' | 'options'

/**
 * Fallback layout for asset classes that haven't earned a bespoke page yet.
 * Shows the K-line (and Options Chain + Strategy Builder for crypto underlyings)
 * without forcing equity-shaped fundamentals panels onto crypto/currency/commodity.
 */
export function GenericDetail({ symbol, assetClass, source }: Props) {
  const { t } = useTranslation()
  const supportsOptions = assetClass === 'crypto'
  const [view, setView] = useState<GenericViewTab>('overview')
  const effectiveView: GenericViewTab = supportsOptions ? view : 'overview'

  return (
    <div className="flex flex-col gap-3 min-h-0 flex-1">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[20px] font-semibold tracking-tight text-foreground">{symbol}</span>
          <span className="text-[11px] font-medium text-muted-foreground">
            {assetClass}
          </span>
        </div>

        {supportsOptions && (
          <SegmentedControl<GenericViewTab>
            value={effectiveView}
            onChange={setView}
            ariaLabel={t('market.optionsViewAria')}
            options={[
              { value: 'overview', label: t('market.optionsTabOverview') },
              { value: 'options', label: t('market.optionsTabOptions') },
            ]}
          />
        )}
      </div>

      {effectiveView === 'options' ? (
        <OptionsPanel symbol={symbol} assetClass={assetClass} />
      ) : (
        <>
          <div className="flex-1 min-h-[420px]">
            <KlinePanel selection={{ symbol, assetClass }} source={source} />
          </div>

          <TradeableContractsPanel symbol={symbol} assetClass={assetClass} />
        </>
      )}
    </div>
  )
}
