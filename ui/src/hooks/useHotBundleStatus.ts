import { useCallback, useEffect, useState } from 'react'
import type { HotBundleStatus } from '@traderalice/update-lifecycle'

export interface UseHotBundleStatusResult {
  readonly status: HotBundleStatus | null
  readonly applying: boolean
  readonly applyHotBundle: () => Promise<void>
}

export function useHotBundleStatus(): UseHotBundleStatusResult {
  const [status, setStatus] = useState<HotBundleStatus | null>(null)
  const [localApplying, setLocalApplying] = useState(false)

  useEffect(() => {
    const bridge = window.openAlice?.hotBundle
    if (!bridge) return
    let active = true

    void bridge
      .getStatus()
      .then((initial) => {
        if (active) setStatus(initial)
      })
      .catch(() => {})

    const unsubscribe = bridge.onStatus((next) => {
      if (!active) return
      setStatus(next)
      if (next.phase !== 'applying') {
        setLocalApplying(false)
      }
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const applyHotBundle = useCallback(async () => {
    const bridge = window.openAlice?.hotBundle
    if (!bridge || localApplying || status?.phase === 'applying') return
    setLocalApplying(true)
    try {
      const next = await bridge.apply()
      setStatus(next)
    } catch {
      // Errors are reflected via hotBundle status event and diagnostic log.
    } finally {
      setLocalApplying(false)
    }
  }, [localApplying, status?.phase])

  return {
    status,
    applying: localApplying || status?.phase === 'applying',
    applyHotBundle,
  }
}
