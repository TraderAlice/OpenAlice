import { Check, FlaskConical, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  getExperimentDefinition,
  type ExperimentId,
  type ExperimentValueMap,
  type VariantExperimentDefinition,
} from './registry'
import {
  selectDrawnExperimentValue,
  selectSavedExperimentValue,
  useExperimentsStore,
  useShouldShowInPageSwitcher,
} from './store'

export function ExperimentVariantBar<K extends ExperimentId>({
  experimentId,
  className = '',
}: {
  experimentId: K
  className?: string
}) {
  const { t } = useTranslation()
  const visible = useShouldShowInPageSwitcher(experimentId)
  const drawn = useExperimentsStore((s) => selectDrawnExperimentValue(s, experimentId))
  const saved = useExperimentsStore((s) => selectSavedExperimentValue(s, experimentId))
  const hasExplicitPreview = useExperimentsStore((s) => s.previewOverrides[experimentId] !== undefined)
  const setPreviewValue = useExperimentsStore((s) => s.setPreviewValue)
  const commitPreviewValue = useExperimentsStore((s) => s.commitPreviewValue)

  if (!visible) return null

  const def = getExperimentDefinition(experimentId)
  if (def.kind !== 'variant') return null
  const variantDef = def as VariantExperimentDefinition<string>
  const isDirtyPreview = hasExplicitPreview && drawn !== saved
  const expTitle = variantDef.titleKey ? t(variantDef.titleKey) : variantDef.title

  return (
    <div
      role="group"
      aria-label={t('settings.beta.variantsGroupAria', { title: expTitle })}
      data-testid={`experiment-bar-${experimentId}`}
      className={`flex max-w-full flex-wrap items-center gap-1.5 ${className}`}
    >
      <div className="scrollbar-hide flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-border/80 bg-muted/50 p-0.5">
        <span
          className="inline-flex items-center gap-1 px-1.5 text-[10px] font-medium text-muted-foreground select-none"
          title={t('settings.beta.previewHintTitle')}
        >
          <FlaskConical className="size-3 text-primary" aria-hidden />
        </span>
        {variantDef.variants.map((opt) => {
          const active = String(drawn) === opt.id
          const isSavedDefault = String(saved) === opt.id
          const label = opt.labelKey ? t(opt.labelKey) : opt.label
          const shortLabel = opt.shortLabelKey ? t(opt.shortLabelKey) : opt.shortLabel
          const description = opt.descriptionKey ? t(opt.descriptionKey) : opt.description
          return (
            <button
              key={opt.id}
              type="button"
              aria-pressed={active}
              title={`${label} — ${description}${isSavedDefault ? t('settings.beta.currentDefaultSuffix') : ''}`}
              onClick={() => {
                if (opt.id === String(saved)) {
                  setPreviewValue(experimentId, undefined)
                } else {
                  setPreviewValue(experimentId, opt.id as ExperimentValueMap[K])
                }
              }}
              className={`relative shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium outline-none transition-[background-color,color,box-shadow] duration-[var(--motion-fast)] focus-visible:[box-shadow:var(--oa-focus-shadow)] ${
                active
                  ? 'bg-background text-foreground shadow-xs ring-1 ring-border/70'
                  : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground'
              }`}
            >
              {shortLabel}
              {isSavedDefault && isDirtyPreview && (
                <span
                  aria-hidden
                  className="ml-1 inline-block size-1 rounded-full bg-primary align-middle"
                />
              )}
            </button>
          )
        })}
      </div>

      {isDirtyPreview && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => commitPreviewValue(experimentId)}
            className="inline-flex min-h-6 items-center gap-1 rounded-md border border-primary/40 bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
          >
            <Check className="size-3" aria-hidden />
            {t('settings.beta.setDefault')}
          </button>
          <button
            type="button"
            onClick={() => setPreviewValue(experimentId, undefined)}
            aria-label={t('settings.beta.resetPreviewAria')}
            title={t('settings.beta.revertToSavedTitle')}
            className="inline-flex min-h-6 items-center gap-1 rounded-md border border-border bg-secondary/60 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)]"
          >
            <RotateCcw className="size-3" aria-hidden />
          </button>
        </div>
      )}
    </div>
  )
}
