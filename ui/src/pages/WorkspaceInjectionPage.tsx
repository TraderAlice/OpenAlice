import { StickerManager } from '../components/workspace-capabilities/StickerManager'
import { InjectionVersion, SkillProjectionBrowser } from '../components/workspace-capabilities/SkillProjectionBrowser'
import { useTranslation } from 'react-i18next'
import { PageHeader } from '../components/PageHeader'
import { ConfigSection, SettingsScrollArea } from '../components/form'
import { Button } from '../components/ui/button'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs'
import { useProjectInjection, injectionStatus } from '../hooks/useProjectInjection'
import { RefreshCw } from 'lucide-react'
import { UnverifiedHarnessReleaseSetting } from '../components/workspace/UnverifiedHarnessReleaseSetting'

export function WorkspaceInjectionPage() {
  const { t } = useTranslation()
  const state = useProjectInjection()
  const ready = state.data?.workspaces.filter((row) => ['update', 'record'].includes(injectionStatus(row))).length ?? 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title={t('distribution.title')} />
      <SettingsScrollArea className="px-4 py-4 md:px-6">
        <div className="mx-auto max-w-[1100px] space-y-4">
          <ConfigSection title={t('settings.harness.releasesSection')}>
            <UnverifiedHarnessReleaseSetting />
          </ConfigSection>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
              {t('skillManager.projectVersion')}
              {state.data && <InjectionVersion version={state.data.version} empty="—" />}
            </span>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t('harnessSurface.refresh')}
              title={t('harnessSurface.refresh')}
              disabled={state.busy}
              onClick={state.refresh}
            >
              <RefreshCw size={15} />
            </Button>
          </div>
          {state.error && <p role="alert">{state.error}</p>}
          {!state.data && !state.error && <p role="status">{t('common.loading')}</p>}
          {state.data && (
            <Tabs defaultValue="skills">
              <TabsList>
                <TabsTrigger value="skills">{t('distribution.workspaces')}</TabsTrigger>
                <TabsTrigger value="project">{t('skillManager.prototype')}</TabsTrigger>
                <TabsTrigger value="cli">CLI</TabsTrigger>
                <TabsTrigger value="stickers">{t('stickers.title')}</TabsTrigger>
              </TabsList>
              <TabsContent value="stickers" className="mt-4">
                <StickerManager />
              </TabsContent>
              <TabsContent value="skills" className="mt-4">
                <SkillProjectionBrowser
                  data={state.data}
                  disabled={state.busy || !!state.error}
                  onChange={state.refresh}
                />
                <details className="mt-6 border-t border-border pt-3">
                  <summary className="cursor-pointer text-xs text-muted-foreground">
                    {t('skillManager.bundleUpdates')}
                  </summary>
                  <div className="mt-4">
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                      <p className="max-w-xl text-xs text-muted-foreground">{t('distribution.batchHint')}</p>
                      <Button
                        type="button"
                        disabled={state.busy || !!state.error || !ready}
                        onClick={() => void state.updateReady()}
                      >
                        {state.busy ? t('common.loading') : t('distribution.updateReady', { count: ready })}
                      </Button>
                    </div>
                    {!state.data.workspaces.length && <p>{t('distribution.empty')}</p>}
                    {state.data.workspaces.map((row) => {
                      const status = injectionStatus(row)
                      return (
                        <section key={row.id} className="border-t border-border py-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <h3 className="font-medium">{row.name || row.id}</h3>
                              <p className="mt-1 break-all text-xs text-muted-foreground">
                                {row.template} · {row.appliedVersion ?? t('aliceHarness.unversioned')}
                              </p>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="text-xs text-muted-foreground">{t(`distribution.${status}`)}</span>
                              <Button
                                type="button"
                                variant="outline"
                                disabled={state.busy || !!row.error || status === 'current'}
                                onClick={() => void state.syncWorkspace(row.id)}
                              >
                                {t('skillManager.update')}
                              </Button>
                            </div>
                          </div>
                          {row.error && (
                            <p role="alert" className="mt-2 text-xs">
                              {row.error}
                            </p>
                          )}
                          {state.results[row.id] && (
                            <p role="status" className="mt-2 text-xs">
                              {state.results[row.id] === 'ok' ? t('distribution.updated') : state.results[row.id]}
                            </p>
                          )}
                        </section>
                      )
                    })}
                  </div>
                </details>
              </TabsContent>
              <TabsContent value="project" className="mt-4">
                <SkillProjectionBrowser
                  mode="project"
                  data={state.data}
                  disabled={state.busy}
                  onChange={state.refresh}
                />
              </TabsContent>
              <TabsContent value="cli" className="mt-5">
                <p className="mb-4 text-sm text-muted-foreground">{t('distribution.cliHint')}</p>
                {Object.entries(state.data.commands).map(([binary, groups]) => (
                  <section className="border-t border-border py-4" key={binary}>
                    <h3 className="font-mono font-semibold">{binary}</h3>
                    {Object.entries(groups).map(([group, verbs]) => (
                      <details className="py-2" key={group}>
                        <summary className="font-mono text-sm">
                          {group} <span className="text-muted-foreground">{verbs.length}</span>
                        </summary>
                        <div className="mt-2 grid gap-2 pl-4 text-xs sm:grid-cols-2">
                          {verbs.map((verb) => (
                            <code key={verb}>
                              {binary} {group} {verb}
                            </code>
                          ))}
                        </div>
                      </details>
                    ))}
                  </section>
                ))}
              </TabsContent>
            </Tabs>
          )}
        </div>
      </SettingsScrollArea>
    </div>
  )
}
