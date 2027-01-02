import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, LoaderCircle } from 'lucide-react'

import { Button } from '../ui/button'
import { AgentRuntimeIcon } from '../../lib/agentRuntimeIcon'
import {
  dismissManagedOmpOffer,
  getManagedOmpStatus,
  installManagedOmp,
  type ManagedOmpStatus,
} from './api'

export function ManagedOmpOfferCard({ onInstalled }: { onInstalled?: () => void }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<ManagedOmpStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void getManagedOmpStatus()
      .then((next) => {
        if (alive) setStatus(next)
      })
      .catch(() => {
        /* non-blocking: offer card is purely additive */
      })
    return () => {
      alive = false
    }
  }, [])

  if (!status?.offer) return null

  const offer = status.offer

  const handleInstall = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const next = await installManagedOmp()
      setStatus(next)
      if (!next.error) onInstalled?.()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const handleDismiss = async () => {
    if (busy) return
    setBusy(true)
    try {
      const next = await dismissManagedOmpOffer()
      setStatus(next)
    } catch {
      setStatus((prev) => (prev ? { ...prev, offer: null } : null))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      data-testid="managed-omp-offer-card"
      aria-label={t('settings.agentRuntimes.managedOmp.title')}
      className="mt-2 rounded-lg border border-border/80 bg-secondary/35 px-3 py-2.5 text-[12px] leading-[18px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <AgentRuntimeIcon agentId="omp" className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-foreground">
              {offer.kind === 'takeover'
                ? t('settings.agentRuntimes.managedOmp.offerTakeoverTitle', {
                    origin: offer.origin === 'other' ? 'PATH' : offer.origin,
                    version: offer.version ? `v${offer.version}` : '',
                  }).trim()
                : t('settings.agentRuntimes.managedOmp.offerInstallTitle')}
            </p>
            <p className="mt-0.5 text-muted-foreground">
              {offer.kind === 'takeover'
                ? t('settings.agentRuntimes.managedOmp.offerTakeoverBody')
                : t('settings.agentRuntimes.managedOmp.offerInstallBody')}
            </p>
            {offer.kind === 'takeover' && offer.path && (
              <p
                className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80"
                title={offer.path}
              >
                {offer.path}
              </p>
            )}
            {(error || status.error) && (
              <p role="alert" className="mt-1.5 break-words text-[11.5px] leading-[16px] text-destructive">
                {error ?? status.error}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void handleDismiss()}
          >
            {offer.kind === 'takeover'
              ? t('settings.agentRuntimes.managedOmp.keepExisting')
              : t('settings.agentRuntimes.managedOmp.dismissOffer')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || status.installing}
            onClick={() => void handleInstall()}
          >
            {busy || status.installing ? (
              <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
            ) : (
              <Download className="size-3.5" aria-hidden />
            )}
            {busy || status.installing
              ? t('settings.agentRuntimes.managedOmp.installing')
              : offer.kind === 'takeover'
                ? t('settings.agentRuntimes.managedOmp.takeoverAction')
                : t('settings.agentRuntimes.managedOmp.installAction')}
          </Button>
        </div>
      </div>
    </section>
  )
}
