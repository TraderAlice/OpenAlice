import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '../components/PageHeader'
import { CenteredLoading } from '../components/StateViews'
import { ExperimentVariantBar, useExperimentValue } from '../experiments'

const VariantBinance = lazy(() => import('./market/overview/VariantBinance'))
const VariantColumns = lazy(() => import('./market/overview/VariantColumns'))
const VariantHeatmap = lazy(() => import('./market/overview/VariantHeatmap'))
const VariantSplit = lazy(() => import('./market/overview/VariantSplit'))
const VariantClassic = lazy(() => import('./market/overview/VariantClassic'))

export function MarketPage() {
  const { t } = useTranslation()
  const activeVariant = useExperimentValue('marketOverview')

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      <PageHeader
        title={t('market.pageTitle')}
        description={activeVariant === 'classic' ? t('market.pageDescription') : undefined}
        right={<ExperimentVariantBar experimentId="marketOverview" />}
      />
      <Suspense fallback={<CenteredLoading />}>
        {activeVariant === 'binance' && <VariantBinance />}
        {activeVariant === 'columns' && <VariantColumns />}
        {activeVariant === 'heatmap' && <VariantHeatmap />}
        {activeVariant === 'split' && <VariantSplit />}
        {activeVariant === 'classic' && <VariantClassic />}
      </Suspense>
    </div>
  )
}
