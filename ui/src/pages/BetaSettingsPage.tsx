import { useTranslation } from 'react-i18next'

import { ConfigSection, SettingsScrollArea } from '../components/form'
import { PageHeader } from '../components/PageHeader'
import { SegmentedControl } from '../components/SegmentedControl'
import { Toggle } from '../components/Toggle'
import {
  EXPERIMENT_DEFINITIONS,
  selectSavedExperimentValue,
  useExperimentsStore,
  type BooleanExperimentDefinition,
  type ExperimentId,
  type VariantExperimentDefinition,
} from '../experiments'

export function BetaSettingsPage() {
  const { t } = useTranslation()
  const entries = useExperimentsStore((s) => s.entries)
  const previewOverrides = useExperimentsStore((s) => s.previewOverrides)
  const setSavedValue = useExperimentsStore((s) => s.setSavedValue)
  const setPreviewValue = useExperimentsStore((s) => s.setPreviewValue)

  const variantExperiments = EXPERIMENT_DEFINITIONS.filter(
    (d): d is VariantExperimentDefinition<string> => d.kind === 'variant' && d.stage !== 'graduated',
  )
  const booleanExperiments = EXPERIMENT_DEFINITIONS.filter(
    (d): d is BooleanExperimentDefinition => d.kind === 'boolean' && d.stage !== 'graduated',
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title={t('settings.beta.title')} />
      <SettingsScrollArea className="px-4 py-5 md:px-8">
        <div className="mx-auto w-full max-w-[880px] space-y-6">
          {variantExperiments.map((exp) => {
            const id = exp.id as ExperimentId
            const saved = String(selectSavedExperimentValue({ entries }, id))
            const preview = previewOverrides[id]
            const activeMeta = exp.variants.find((v) => v.id === saved) ?? exp.variants[0]
            const title = exp.titleKey ? t(exp.titleKey) : exp.title
            const desc = exp.descriptionKey ? t(exp.descriptionKey) : exp.description
            const activeLabel = activeMeta
              ? (activeMeta.labelKey ? t(activeMeta.labelKey) : activeMeta.label)
              : saved
            const activeDesc = activeMeta
              ? (activeMeta.descriptionKey ? t(activeMeta.descriptionKey) : activeMeta.description)
              : undefined

            return (
              <ConfigSection key={exp.id} title={title} description={desc}>
                <div className="space-y-3 py-1">
                  <div className="flex flex-col gap-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-medium text-foreground">
                          {activeLabel}
                        </span>
                        <span className="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary">
                          {t('settings.beta.generationBadge', { gen: exp.rolloutGeneration })}
                        </span>
                      </div>
                      {activeDesc && (
                        <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                          {activeDesc}
                        </p>
                      )}
                    </div>
                    <SegmentedControl<string>
                      ariaLabel={title}
                      value={saved}
                      onChange={(next) => setSavedValue(id, next as never)}
                      className="flex-wrap overflow-x-visible"
                      options={exp.variants.map((v) => ({
                        value: v.id,
                        label: v.shortLabelKey ? t(v.shortLabelKey) : v.shortLabel,
                      }))}
                    />
                  </div>
                  {preview !== undefined && String(preview) !== saved && (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-[11px] text-muted-foreground">
                      <span>
                        {t('settings.beta.previewActiveNotice', {
                          preview: String(preview),
                          saved,
                        })}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPreviewValue(id, undefined)}
                        className="font-medium text-foreground underline underline-offset-2"
                      >
                        {t('settings.beta.clearPreview')}
                      </button>
                    </div>
                  )}
                </div>
              </ConfigSection>
            )
          })}

          {booleanExperiments.map((exp) => {
            const id = exp.id as ExperimentId
            const checked = Boolean(selectSavedExperimentValue({ entries }, id))
            const title = exp.titleKey ? t(exp.titleKey) : exp.title
            const desc = exp.descriptionKey ? t(exp.descriptionKey) : exp.description

            return (
              <ConfigSection key={exp.id} title={title} description={desc}>
                <div className="flex min-h-12 items-center justify-between gap-4">
                  <span className="text-[13px] font-medium text-foreground">{title}</span>
                  <Toggle
                    size="sm"
                    checked={checked}
                    ariaLabel={title}
                    onChange={(next) => setSavedValue(id, next as never)}
                  />
                </div>
              </ConfigSection>
            )
          })}
        </div>
      </SettingsScrollArea>
    </div>
  )
}
