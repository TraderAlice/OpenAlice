import { useMemo } from 'react'
import { useEastmoneyIdentity } from '../components/market/useEastmoneyIdentity'
import { PageHeader } from '../components/PageHeader'
import { SearchBox } from '../components/market/SearchBox'
import { useDatafeedCatalog } from '../live/datafeed-catalog'
import { EquityDetail } from './market/EquityDetail'
import { CurrencyDetail } from './market/CurrencyDetail'
import { GenericDetail } from './market/GenericDetail'
import type { ViewSpec } from '../tabs/types'

interface MarketDetailPageProps {
  spec: Extract<ViewSpec, { kind: 'market-detail' }>
}

export function MarketDetailPage({ spec }: MarketDetailPageProps) {
  const { assetClass, symbol, source } = spec.params
  const identity = useEastmoneyIdentity(assetClass === 'equity' ? source : undefined)
  const { sources, bindings, loaded: catalogLoaded } = useDatafeedCatalog()

  const activeBinding = useMemo(
    () => bindings.find((b) => b.assetClass === assetClass && b.symbol.toLowerCase() === symbol.toLowerCase()) ?? null,
    [bindings, assetClass, symbol],
  )

  const klineOnlyEquity = useMemo(() => {
    if (assetClass !== 'equity') return false
    if (source?.startsWith('eastmoney|')) return true
    // Wait for the lightweight /api/datafeed/catalog fetch before firing US-equity
    // Yahoo/FMP fundamental cards so cold reloads of bound/custom equities never
    // trigger spurious 500/502 fundamental requests while the K-line loads immediately.
    if (!catalogLoaded) return true
    if (activeBinding && activeBinding.sourceOrigin !== 'uta' && activeBinding.sourceId !== 'yfinance' && activeBinding.sourceId !== 'fmp') {
      return true
    }
    if (source && source.includes('|')) {
      const sourceId = source.slice(0, source.indexOf('|'))
      const item = sources.find((s) => s.id === sourceId)
      if (item && (item.origin === 'workspace' || item.id === 'eastmoney')) return true
    }
    return false
  }, [assetClass, source, catalogLoaded, activeBinding, sources])

  const headerTitle = activeBinding?.displayName ?? identity?.name ?? identity?.code ?? symbol
  const headerDesc = activeBinding
    ? `${symbol} · ${activeBinding.sourceDisplayName}`
    : identity
      ? `${identity.code} · ${identity.market}`
      : assetClass === 'currency'
        ? 'FX spot, carry, macro, and scenario analysis'
        : `${assetClass} price history`

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0">
      <PageHeader title={headerTitle} description={headerDesc} />
      <div className="flex-1 flex flex-col gap-3 px-4 md:px-8 py-4 min-h-0 min-w-0 overflow-y-auto">
        <SearchBox />
        {assetClass === 'equity' ? (
          <EquityDetail
            symbol={symbol}
            source={source}
            displayName={activeBinding?.displayName ?? identity?.name}
            securityCode={identity?.code}
            klineOnly={klineOnlyEquity}
          />
        ) : assetClass === 'currency' ? (
          <CurrencyDetail symbol={symbol} source={source} />
        ) : (
          <GenericDetail symbol={symbol} assetClass={assetClass} source={source} />
        )}
      </div>
    </div>
  )
}
