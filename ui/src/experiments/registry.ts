export type ExperimentStage = 'exploration' | 'beta' | 'graduated'

export type ExperimentTranslationKey =
  | 'settings.beta.office'
  | 'settings.beta.officeDescription'
  | 'settings.beta.autoPrediction'
  | 'settings.beta.autoPredictionDescription'
  | 'settings.beta.commander'
  | 'settings.beta.commanderDescription'
  | 'settings.beta.canvas'
  | 'settings.beta.canvasDescription'
  | 'settings.beta.marketOverviewTitle'
  | 'settings.beta.marketOverviewDescription'
  | 'settings.beta.variantBinanceLabel'
  | 'settings.beta.variantBinanceShort'
  | 'settings.beta.variantBinanceDesc'
  | 'settings.beta.variantColumnsLabel'
  | 'settings.beta.variantColumnsShort'
  | 'settings.beta.variantColumnsDesc'
  | 'settings.beta.variantHeatmapLabel'
  | 'settings.beta.variantHeatmapShort'
  | 'settings.beta.variantHeatmapDesc'
  | 'settings.beta.variantSplitLabel'
  | 'settings.beta.variantSplitShort'
  | 'settings.beta.variantSplitDesc'
  | 'settings.beta.variantClassicLabel'
  | 'settings.beta.variantClassicShort'
  | 'settings.beta.variantClassicDesc'
  | 'settings.beta.inPageSwitcher'
  | 'settings.beta.inPageSwitcherDescription'

export interface ExperimentVariantOption<V extends string = string> {
  readonly id: V
  readonly badge?: string
  readonly label: string
  readonly labelKey?: ExperimentTranslationKey
  readonly shortLabel: string
  readonly shortLabelKey?: ExperimentTranslationKey
  readonly description: string
  readonly descriptionKey?: ExperimentTranslationKey
}

export interface BooleanExperimentDefinition {
  readonly kind: 'boolean'
  readonly id: string
  readonly title: string
  readonly titleKey?: ExperimentTranslationKey
  readonly description: string
  readonly descriptionKey?: ExperimentTranslationKey
  readonly stage: ExperimentStage
  readonly defaultValue: boolean
  /** Baseline value prior to default-on rollout (almost always `false`). */
  readonly baselineValue?: boolean
  /** Increment to flip pre-rollout baseline profiles to `defaultValue` once while preserving later explicit overrides. */
  readonly rolloutGeneration: number
}

export interface VariantExperimentDefinition<V extends string = string> {
  readonly kind: 'variant'
  readonly id: string
  readonly title: string
  readonly titleKey?: ExperimentTranslationKey
  readonly description: string
  readonly descriptionKey?: ExperimentTranslationKey
  readonly stage: ExperimentStage
  readonly defaultValue: V
  /** Pre-rollout baseline variant (e.g. `'classic'`). Profiles still on baseline when `rolloutGeneration` increments flip once to `defaultValue`. */
  readonly baselineValue: V
  readonly rolloutGeneration: number
  readonly variants: ReadonlyArray<ExperimentVariantOption<V>>
}

export type ExperimentDefinition =
  | BooleanExperimentDefinition
  | VariantExperimentDefinition<string>

export function defineBooleanExperiment(def: BooleanExperimentDefinition): BooleanExperimentDefinition {
  return def
}

export function defineVariantExperiment<const V extends string>(
  def: VariantExperimentDefinition<V>,
): VariantExperimentDefinition<V> {
  return def
}

export type MarketOverviewVariant = 'binance' | 'columns' | 'heatmap' | 'split' | 'classic'

export const MARKET_OVERVIEW_EXPERIMENT = defineVariantExperiment<MarketOverviewVariant>({
  kind: 'variant',
  id: 'marketOverview',
  title: 'Market Overview Terminal',
  titleKey: 'settings.beta.marketOverviewTitle',
  description: 'High-density market boards, live movers, sector heatmaps, and quick K-line inspectors for `/market`. Preview variants live in the header before saving your project default.',
  descriptionKey: 'settings.beta.marketOverviewDescription',
  stage: 'exploration',
  defaultValue: 'binance',
  baselineValue: 'classic',
  rolloutGeneration: 2,
  variants: [
    {
      id: 'binance',
      badge: 'A',
      label: 'Binance Markets Overview',
      labelKey: 'settings.beta.variantBinanceLabel',
      shortLabel: 'A · Overview',
      shortLabelKey: 'settings.beta.variantBinanceShort',
      description: 'Top 4 highlight cards (Hot Active, Top Gainers, Top Losers, Cross-Asset Pulse) paired with a multi-board interactive quote table.',
      descriptionKey: 'settings.beta.variantBinanceDesc',
    },
    {
      id: 'columns',
      badge: 'B',
      label: 'Multi-List Live Ranker',
      labelKey: 'settings.beta.variantColumnsLabel',
      shortLabel: 'B · Multi-List',
      shortLabelKey: 'settings.beta.variantColumnsShort',
      description: 'Zero-tab-switch 3-column live ranker showing Top Gainers, Top Losers, and Unusual Volume side by side above an 11-sector strength strip.',
      descriptionKey: 'settings.beta.variantColumnsDesc',
    },
    {
      id: 'heatmap',
      badge: 'C',
      label: 'Sector & Mover Heatmap',
      labelKey: 'settings.beta.variantHeatmapLabel',
      shortLabel: 'C · Heatmap',
      shortLabelKey: 'settings.beta.variantHeatmapShort',
      description: 'Weighted 11-sector GICS and cross-asset color heatmap matrix with a companion Watchlist and mover leaderboard rail.',
      descriptionKey: 'settings.beta.variantHeatmapDesc',
    },
    {
      id: 'split',
      badge: 'D',
      label: 'Movers + Quick K-Line',
      labelKey: 'settings.beta.variantSplitLabel',
      shortLabel: 'D · Split K-Line',
      shortLabelKey: 'settings.beta.variantSplitShort',
      description: 'Master multi-category movers leaderboard on the left with a single-click quick-peek K-line inspector on the right.',
      descriptionKey: 'settings.beta.variantSplitDesc',
    },
    {
      id: 'classic',
      badge: '0',
      label: 'Classic Overview',
      labelKey: 'settings.beta.variantClassicLabel',
      shortLabel: 'Classic',
      shortLabelKey: 'settings.beta.variantClassicShort',
      description: 'Original FX strip, S&P 500 monthly valuation cards, and board launch shortcuts.',
      descriptionKey: 'settings.beta.variantClassicDesc',
    },
  ],
})

export const IN_PAGE_SWITCHER_EXPERIMENT = defineBooleanExperiment({
  kind: 'boolean',
  id: 'showInPageExperimentSwitcher',
  title: 'In-page variant switcher',
  titleKey: 'settings.beta.inPageSwitcher',
  description: 'Always display the compact variant switcher pill in page headers (automatically shown in dev builds or with ?preview URL params).',
  descriptionKey: 'settings.beta.inPageSwitcherDescription',
  stage: 'beta',
  defaultValue: false,
  baselineValue: false,
  rolloutGeneration: 0,
})

export const OFFICE_EXPERIMENT = defineBooleanExperiment({
  kind: 'boolean',
  id: 'office',
  title: 'Office',
  titleKey: 'settings.beta.office',
  description: 'Show Office in the Activity Bar. The floor is still unfinished and may change.',
  descriptionKey: 'settings.beta.officeDescription',
  stage: 'beta',
  defaultValue: false,
  baselineValue: false,
  rolloutGeneration: 0,
})

export const AUTO_PREDICTION_EXPERIMENT = defineBooleanExperiment({
  kind: 'boolean',
  id: 'autoPrediction',
  title: 'Auto Prediction',
  titleKey: 'settings.beta.autoPrediction',
  description: 'Show Auto Prediction in the Activity Bar and Quick Start. This workspace is still experimental and may change.',
  descriptionKey: 'settings.beta.autoPredictionDescription',
  stage: 'beta',
  defaultValue: false,
  baselineValue: false,
  rolloutGeneration: 0,
})

export const COMMANDER_EXPERIMENT = defineBooleanExperiment({
  kind: 'boolean',
  id: 'commander',
  title: 'Commander',
  titleKey: 'settings.beta.commander',
  description: 'Show Commander in the Activity Bar. This global control plane is still experimental and may change.',
  descriptionKey: 'settings.beta.commanderDescription',
  stage: 'beta',
  defaultValue: false,
  baselineValue: false,
  rolloutGeneration: 0,
})

export const CANVAS_EXPERIMENT = defineBooleanExperiment({
  kind: 'boolean',
  id: 'canvas',
  title: 'Trading Canvas',
  titleKey: 'settings.beta.canvas',
  description: 'Show Canvas in the Activity Bar. Infinite spatial trading desk with linked K-line frames, market widgets, pair comparisons, and quick trade tickets.',
  descriptionKey: 'settings.beta.canvasDescription',
  stage: 'graduated',
  defaultValue: true,
  baselineValue: false,
  rolloutGeneration: 2,
})

export const EXPERIMENT_DEFINITIONS: ReadonlyArray<ExperimentDefinition> = [
  MARKET_OVERVIEW_EXPERIMENT,
  IN_PAGE_SWITCHER_EXPERIMENT,
  CANVAS_EXPERIMENT,
  OFFICE_EXPERIMENT,
  AUTO_PREDICTION_EXPERIMENT,
  COMMANDER_EXPERIMENT,
]

export interface ExperimentValueMap {
  marketOverview: MarketOverviewVariant
  showInPageExperimentSwitcher: boolean
  canvas: boolean
  office: boolean
  autoPrediction: boolean
  commander: boolean
}

export type ExperimentId = keyof ExperimentValueMap

export function getExperimentDefinition(id: ExperimentId): ExperimentDefinition {
  const found = EXPERIMENT_DEFINITIONS.find((d) => d.id === id)
  if (!found) throw new Error(`Unknown experiment "${id}"`)
  return found
}
