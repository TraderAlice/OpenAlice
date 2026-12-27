import { useId, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ClientUpdateChannel } from '@traderalice/update-lifecycle'
import { useUpdateLifecycle, type UpdatePreferences } from '../../hooks/useUpdateLifecycle'
import { Button } from '../ui/button'
import { ConfigSection } from '../form'
import { Toggle } from '../Toggle'

export function UpdatePreferencesPanel() {
  const { t } = useTranslation()
  const updates = useUpdateLifecycle()
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const preferences = updates.preferences ?? null
  const clientAutoCheck = updates.client?.preferences?.autoCheck ?? false
  const installedIsBeta = Boolean(updates.client?.currentVersion?.includes('-beta'))
  const activeChannel: ClientUpdateChannel = updates.client?.preferences?.channel ?? (installedIsBeta ? 'beta' : 'stable')
  const canSaveClient = Boolean(updates.client?.preferences && updates.saveClientPreferences)
  const canSavePreferences = Boolean(preferences && updates.savePreferences)
  const channelLabelId = useId()
  const channelDescId = useId()

  const changeChannel = (channel: ClientUpdateChannel) => {
    if (!updates.saveClientPreferences || channel === activeChannel) return
    setSaving(true)
    setSaveError(null)
    void updates.saveClientPreferences({ autoCheck: clientAutoCheck, channel })
      .catch((cause: unknown) => setSaveError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setSaving(false))
  }

  const change = async (key: 'autoCheckApp' | 'autoUpdateWorkspaces', value: boolean) => {
    if (!preferences || !updates.savePreferences) return
    setSaving(true)
    setSaveError(null)
    try {
      const next: UpdatePreferences = key === 'autoUpdateWorkspaces'
        ? { ...preferences, autoUpdateWorkspaces: value, autoUpdateAutoQuant: value, autoUpdateAutoPrediction: value }
        : { ...preferences, autoCheckApp: value }
      await updates.savePreferences(next)
    }
    catch (cause) { setSaveError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setSaving(false) }
  }

  const autoUpdateWorkspacesChecked = preferences
    ? (preferences.autoUpdateWorkspaces ?? (preferences.autoUpdateAutoQuant && preferences.autoUpdateAutoPrediction))
    : false

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-xs leading-5 text-muted-foreground">{t('settings.updateLifecycle.description')}</p>
        <Button type="button" size="sm" variant="outline" disabled={Boolean(updates.checking) || !updates.refresh} onClick={() => void updates.refresh?.()}>
          <RefreshCw className={`size-3.5 ${updates.checking ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden />
          {updates.checking ? t('settings.updateLifecycle.checking') : t('settings.updateLifecycle.checkNow')}
        </Button>
      </div>

      {updates.updatesUnsupported && <p className="mt-4 rounded-md border border-border/70 bg-background/60 px-3 py-2 text-xs leading-5 text-muted-foreground" role="status">
        {t('settings.updateLifecycle.unsupported')}
      </p>}

      <div className="mt-4 divide-y divide-border/65 border-y border-border/65">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-4 py-3">
          <div className="min-w-0 flex-1">
            <p id={channelLabelId} className="text-sm font-medium">{t('settings.updateLifecycle.releaseChannel')}</p>
            <p id={channelDescId} className="mt-0.5 text-xs leading-5 text-muted-foreground">{t('settings.updateLifecycle.releaseChannelDescription')}</p>
          </div>
          <div
            role="group"
            aria-labelledby={channelLabelId}
            aria-describedby={channelDescId}
            className="inline-flex shrink-0 items-center rounded-lg border border-border/70 bg-secondary/50 p-0.5"
          >
            {(['stable', 'beta'] as const).map((channelOption) => {
              const selected = activeChannel === channelOption
              const label = t(channelOption === 'beta' ? 'settings.updateLifecycle.channelBeta' : 'settings.updateLifecycle.channelStable')
              return (
                <button
                  key={channelOption}
                  type="button"
                  aria-pressed={selected}
                  disabled={!canSaveClient || saving}
                  onClick={() => changeChannel(channelOption)}
                  className={`min-h-7 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:[box-shadow:var(--oa-focus-shadow)] disabled:cursor-not-allowed disabled:opacity-50 ${
                    selected
                      ? channelOption === 'beta'
                        ? 'bg-primary/15 text-primary shadow-xs'
                        : 'bg-background text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
        <div className="flex min-w-0 items-center justify-between gap-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t('settings.updateLifecycle.clientCheck')}</p>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{t('settings.updateLifecycle.clientCheckDescription')}</p>
          </div>
          <Toggle ariaLabel={t('settings.updateLifecycle.clientCheck')} checked={clientAutoCheck}
            disabled={!canSaveClient || saving} onChange={(autoCheck) => {
              if (!updates.saveClientPreferences) return
              setSaving(true); setSaveError(null)
              const existingChannel = updates.client?.preferences?.channel
              void updates.saveClientPreferences({
                autoCheck,
                ...(existingChannel ? { channel: existingChannel } : {}),
              }).catch((cause: unknown) => setSaveError(cause instanceof Error ? cause.message : String(cause))).finally(() => setSaving(false))
            }} />
        </div>
        {([
          ['autoCheckApp', 'appCheck', 'appCheckDescription', preferences?.autoCheckApp ?? false],
          ['autoUpdateWorkspaces', 'autoUpdateWorkspaces', 'autoUpdateWorkspacesDescription', autoUpdateWorkspacesChecked],
        ] as const).map(([key, label, description, checked]) => <div key={key} className="flex min-w-0 items-center justify-between gap-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t(`settings.updateLifecycle.${label}`)}</p>
            <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{t(`settings.updateLifecycle.${description}`)}</p>
          </div>
          <Toggle ariaLabel={t(`settings.updateLifecycle.${label}`)} checked={checked}
            disabled={!canSavePreferences || saving} onChange={(value) => void change(key, value)} />
        </div>)}
      </div>

      {(updates.error || updates.clientError || saveError) && <p className="mt-3 text-xs text-destructive" role="alert">{saveError || updates.clientError || updates.error}</p>}
    </>
  )
}

export function UpdateLifecycleSection() {
  const { t } = useTranslation()
  return <ConfigSection title={t('settings.versions.preferences')}>
    <details><summary className="cursor-pointer py-2 text-sm text-muted-foreground">{t('settings.versions.managePreferences')}</summary>
    <div className="rounded-lg border border-border/70 bg-secondary/35 p-4">
      <UpdatePreferencesPanel />
    </div>
    </details>
  </ConfigSection>
}
