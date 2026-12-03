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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title={t('settings.beta.title')} />
      <SettingsScrollArea>
        <div className="flex w-full max-w-[880px] flex-col gap-4">
          <ConfigSection
            title={t('settings.beta.office')}
            help={t('settings.beta.officeDescription')}
            accessory={
              <Toggle
                size="sm"
                checked={office}
                ariaLabel={t('settings.beta.office')}
                onChange={setOffice}
              />
            }
          />
          <ConfigSection
            title={t('settings.beta.autoPrediction')}
            help={t('settings.beta.autoPredictionDescription')}
            accessory={
              <Toggle
                size="sm"
                checked={autoPrediction}
                ariaLabel={t('settings.beta.autoPrediction')}
                onChange={setAutoPrediction}
              />
            }
          />
        </div>
      </SettingsScrollArea>
    </div>
  )
}
