import { useEffect, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HarnessWorkbench } from '../components/harness/HarnessWorkbench'
import { PageSidebarLayout } from '../components/PageSidebarLayout'
import { ThreadsSidebar } from '../components/ThreadsSidebar'
import { useHarnessWorkbench } from '../live/harness-workbench'
import { isRememberableThreadSpec, useThreadsState } from '../live/threads-state'
import { specEquals, type ViewSpec } from '../tabs/types'

export type HarnessSidebarMode = 'chat' | 'auto-quant' | 'prediction'

interface ChatPageShellProps {
  spec?: ViewSpec
  children: ReactNode
  mode?: HarnessSidebarMode
}

export function ChatPageShell({ children, mode = 'chat', spec }: ChatPageShellProps) {
  const { t } = useTranslation()
  const wsId = spec
    ? ('wsId' in spec.params
        ? spec.params.wsId
        : 'targetWsId' in spec.params
          ? spec.params.targetWsId
          : undefined)
    : undefined
  const workOpen = useHarnessWorkbench((s) => (wsId ? Boolean(s.workspaces[wsId]?.open) : false))
  const desktopMinWidth = workOpen ? 1440 : 768

  useEffect(() => {
    if (!isRememberableThreadSpec(spec)) return
    const current = useThreadsState.getState().lastSpec
    if (current && specEquals(current, spec)) return
    useThreadsState.getState().setLastSpec(spec)
  }, [spec])

  const threadsTitle = t('nav.item.threads' as never, { defaultValue: 'Threads' })
  const title = t(mode === 'chat' ? 'nav.generalChat'
    : mode === 'auto-quant' ? 'nav.item.autoQuant' : 'nav.item.autoPrediction')

  return (
    <PageSidebarLayout
      storageKey="threads"
      title={threadsTitle}
      defaultWidth={268}
      desktopMinWidth={desktopMinWidth}
      sidebar={({ closeMobileDrawer }) => <ThreadsSidebar onNavigate={closeMobileDrawer} />}
    >
      {spec
        ? <HarnessWorkbench spec={spec} source={mode} title={title}>{children}</HarnessWorkbench>
        : children}
    </PageSidebarLayout>
  )
}
