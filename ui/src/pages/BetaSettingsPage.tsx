import { useTranslation } from 'react-i18next'

import { ConfigSection, SettingsScrollArea } from '../components/form'
import { PageHeader } from '../components/PageHeader'
import { Toggle } from '../components/Toggle'
import { useBetaFeatures } from '../live/beta-features'

export function BetaSettingsPage() {
  const { t } = useTranslation()
  const office = useBetaFeatures((state) => state.office)
  const setOffice = useBetaFeatures((state) => state.setOffice)
  const autoPrediction = useBetaFeatures((state) => state.autoPrediction)
  const setAutoPrediction = useBetaFeatures((state) => state.setAutoPrediction)
  const commander = useBetaFeatures((state) => state.commander)
  const setCommander = useBetaFeatures((state) => state.setCommander)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title={t('settings.beta.title')} />
      <SettingsScrollArea className="px-4 py-5 md:px-8">
        <div className="mx-auto w-full max-w-[880px] space-y-6">
          <ConfigSection
            title={t('settings.beta.office')}
            description={t('settings.beta.officeDescription')}
          >
            <div className="flex min-h-12 items-center justify-between gap-4">
              <span className="text-[13px] font-medium text-foreground">{t('settings.beta.office')}</span>
              <Toggle
                size="sm"
                checked={office}
                ariaLabel={t('settings.beta.office')}
                onChange={setOffice}
              />
            </div>
          </ConfigSection>
          <ConfigSection
            title={t('settings.beta.autoPrediction')}
            description={t('settings.beta.autoPredictionDescription')}
          >
            <div className="flex min-h-12 items-center justify-between gap-4">
              <span className="text-[13px] font-medium text-foreground">{t('settings.beta.autoPrediction')}</span>
              <Toggle
                size="sm"
                checked={autoPrediction}
                ariaLabel={t('settings.beta.autoPrediction')}
                onChange={setAutoPrediction}
              />
            </div>
          </ConfigSection>
          <ConfigSection
            title={t('settings.beta.commander')}
            description={t('settings.beta.commanderDescription')}
          >
            <div className="flex min-h-12 items-center justify-between gap-4">
              <span className="text-[13px] font-medium text-foreground">{t('settings.beta.commander')}</span>
              <Toggle
                size="sm"
                checked={commander}
                ariaLabel={t('settings.beta.commander')}
                onChange={setCommander}
              />
            </div>
          </ConfigSection>
        </div>
      </SettingsScrollArea>
    </div>
  )
}
