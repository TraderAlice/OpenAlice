import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Skeleton } from '../components/StateViews'
import type { Workspace } from '../components/workspace/api'
import { useWorkspaces } from '../contexts/workspaces-context'
import { useBetaFeatures } from '../live/beta-features'
import { isRememberableThreadSpec, useThreadsState } from '../live/threads-state'
import { useWorkspace } from '../tabs/store'
import type { ViewSpec, WorkspaceSource } from '../tabs/types'
import { ChatLandingPage } from './ChatLandingPage'

const TEMPLATE_SOURCE: Readonly<Record<string, WorkspaceSource>> = {
  chat: 'chat',
  'auto-quant-v2': 'auto-quant',
  'auto-prediction': 'prediction',
}

function parseTimestamp(value: string | undefined): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function pickMostRecentThreadTarget(
  workspaces: readonly Workspace[],
  includeAutoPrediction: boolean,
): Extract<ViewSpec, { kind: 'workspace' }> | null {
  let best: {
    wsId: string
    sessionId: string
    source: WorkspaceSource
    running: boolean
    activityAt: number
  } | null = null

  for (const workspace of workspaces) {
    if (!workspace.template) continue
    if (workspace.template === 'auto-prediction' && !includeAutoPrediction) continue
    const source = TEMPLATE_SOURCE[workspace.template]
    if (!source) continue

    for (const session of workspace.sessions) {
      if ((session.presence ?? 'active') !== 'active') continue
      // Only auto-enter actively running sessions on cold Threads navigation;
      // paused/connector sessions remain one click away in ThreadsSidebar
      // without triggering an unexpected connection confirmation modal.
      if (session.state !== 'running') continue
      const candidate = {
        wsId: workspace.id,
        sessionId: session.id,
        source,
        running: true,
        activityAt: Math.max(
          parseTimestamp(session.lastActiveAt),
          parseTimestamp(session.createdAt),
        ),
      }
      if (!best) {
        best = candidate
        continue
      }
      if (candidate.running !== best.running) {
        if (candidate.running) best = candidate
        continue
      }
      if (candidate.activityAt !== best.activityAt) {
        if (candidate.activityAt > best.activityAt) best = candidate
        continue
      }
      const wsCmp = candidate.wsId.localeCompare(best.wsId)
      if (wsCmp < 0 || (wsCmp === 0 && candidate.sessionId.localeCompare(best.sessionId) < 0)) {
        best = candidate
      }
    }
  }

  return best
    ? {
        kind: 'workspace',
        params: {
          wsId: best.wsId,
          sessionId: best.sessionId,
          source: best.source,
        },
      }
    : null
}

export function ThreadsEntryPage({
  visible = true,
}: {
  spec?: Extract<ViewSpec, { kind: 'threads' }> | ViewSpec
  visible?: boolean
}) {
  const { t } = useTranslation()
  const ctx = useWorkspaces()
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const autoPrediction = useBetaFeatures((s) => s.autoPrediction)
  const lastSpec = useThreadsState((s) => s.lastSpec)
  const isLoading = !ctx.hasLoaded && ctx.listError === null

  const target = useMemo<ViewSpec | null>(() => {
    if (lastSpec && isRememberableThreadSpec(lastSpec)) return lastSpec
    if (isLoading) return null
    return pickMostRecentThreadTarget(ctx.workspaces, autoPrediction)
  }, [autoPrediction, ctx.workspaces, isLoading, lastSpec])

  useEffect(() => {
    if (!visible || !target) return
    openOrFocus(target)
  }, [openOrFocus, target, visible])

  if (target) return null

  if (isLoading) {
    return (
      <div
        role="status"
        aria-label={t('common.loading')}
        className="flex h-full min-h-0 flex-1 flex-col gap-3 p-6"
      >
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-3 w-64" />
        <Skeleton className="h-3 w-52" />
      </div>
    )
  }

  return <ChatLandingPage spec={{ params: {} }} />
}
