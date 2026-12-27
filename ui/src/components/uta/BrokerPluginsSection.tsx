import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  GitFork,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import {
  brokerApi,
  type BrokerPluginCatalogEntry,
  type VerifyBrokerPluginResult,
} from '../../api/broker'
import { listWorkspaces, type Workspace } from '../workspace/api'
import { ConfirmDialog } from '../ConfirmDialog'
import { SegmentedControl } from '../SegmentedControl'
import { Toggle } from '../Toggle'
import { EmptyState, Skeleton } from '../StateViews'
import { Button } from '../ui/button'
import { inputClass } from '../form'
import { useWorkspace } from '../../tabs/store'

type PluginFilter = 'all' | 'builtin' | 'workspace'

type ModalMode =
  | { kind: 'fork'; plugin: BrokerPluginCatalogEntry }
  | { kind: 'new-plugin' }
  | null

function landingKindForWorkspace(ws: Workspace | undefined): 'chat-landing' | 'auto-quant-landing' | 'auto-prediction-landing' {
  if (!ws) return 'chat-landing'
  if (ws.template?.includes('auto-quant')) return 'auto-quant-landing'
  if (ws.template?.includes('prediction')) return 'auto-prediction-landing'
  return 'chat-landing'
}

function buildNewBrokerPluginPrompt(venue: string): string {
  const target = venue.trim()
  const headline = target
    ? `Build and register a custom UTA Broker Plugin for "${target}" in this Workspace.`
    : 'Build and register a custom UTA Broker Plugin in this Workspace.'
  return [
    headline,
    '',
    'Follow the `alice-uta` skill (`references/custom-broker.md`):',
    '1. Implement an on-demand Stdio NDJSON v1 broker plugin under `brokers/<id>/` in TypeScript (`.ts`), Python (`.py`), or a compiled native binary (Rust/Go):',
    '   - `describe` must execute offline with zero external credentials and return `{ id, displayName, description, capabilities, presets }`.',
    '   - Implement `init`, `getAccount`, `getPositions`, `getOrders`, `getOrder`, `searchContracts`, `getContractDetails`, `getQuote`, `getMarketClock`, `placeOrder`, `modifyOrder`, `cancelOrder`, and `closePosition`.',
    '2. Verify the contract with `alice broker verify --entry brokers/<id>/<entry>`.',
    '3. Register it into the current AliceProject with `alice broker register --id <id> --entry brokers/<id>/<entry> --display-name "<Venue Name>"`.',
  ].join('\n')
}

function buildBrokerCustomizePrompt(plugin: BrokerPluginCatalogEntry, entryOverride?: string): string {
  const entry = entryOverride ?? plugin.entry
  const lines = [
    `Inspect and customize or repair the UTA Broker Plugin "${plugin.id}" (${plugin.displayName}).`,
    `- Plugin ID: ${plugin.id}`,
    `- Entry path (in this Workspace): ${entry}`,
  ]
  if (plugin.error) {
    lines.push(`- Current error: ${plugin.error}`)
  }
  lines.push(
    '',
    `Edit \`${entry}\`, verify the contract with \`alice broker verify --entry ${entry} --id ${plugin.id}\`, and ensure credentials are never logged.`,
  )
  return lines.join('\n')
}

function PluginStatusBadge({ plugin }: { plugin: BrokerPluginCatalogEntry }) {
  if (plugin.status === 'disabled') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
        <span className="size-1.5 rounded-full bg-muted-foreground/50" aria-hidden />
        Disabled
      </span>
    )
  }
  if (plugin.status === 'broken') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-destructive/12 px-2 py-0.5 text-[11px] font-medium text-destructive">
        <span className="size-1.5 rounded-full bg-destructive" aria-hidden />
        Broken
      </span>
    )
  }
  if (plugin.status === 'needs-install') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning">
        <span className="size-1.5 rounded-full bg-warning" aria-hidden />
        Needs dependencies
      </span>
    )
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-success/12 px-2 py-0.5 text-[11px] font-medium text-success">
      <span className="size-1.5 rounded-full bg-success" aria-hidden />
      Ready
    </span>
  )
}

function OriginBadge({ origin }: { origin: BrokerPluginCatalogEntry['origin'] }) {
  const label = origin === 'builtin' ? 'Official' : origin === 'forked' ? 'Forked override' : 'Custom'
  const tone =
    origin === 'builtin'
      ? 'border-border bg-muted/60 text-muted-foreground'
      : 'border-primary/30 bg-primary/10 text-primary'
  return (
    <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-medium ${tone}`}>
      {label}
    </span>
  )
}

export function BrokerPluginsSection({
  onPluginsChanged,
}: {
  onPluginsChanged?: () => void
}) {
  const openOrFocus = useWorkspace((s) => s.openOrFocus)
  const setSidebar = useWorkspace((s) => s.setSidebar)

  const [plugins, setPlugins] = useState<BrokerPluginCatalogEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [reloading, setReloading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [filter, setFilter] = useState<PluginFilter>('all')
  const [statusMessage, setStatusMessage] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [verifyReports, setVerifyReports] = useState<Record<string, VerifyBrokerPluginResult>>({})
  const [confirmUnregister, setConfirmUnregister] = useState<BrokerPluginCatalogEntry | null>(null)

  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [modal, setModal] = useState<ModalMode>(null)
  const [selectedWsId, setSelectedWsId] = useState('')
  const [forkTargetDir, setForkTargetDir] = useState('')
  const [newVenueTopic, setNewVenueTopic] = useState('')
  const [modalSubmitting, setModalSubmitting] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)

  const dialogRef = useRef<HTMLDialogElement>(null)
  const dialogTitleId = useId()
  const baseId = useId()

  const loadCatalog = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const res = await brokerApi.getCatalog()
      setPlugins(Array.isArray(res?.plugins) ? res.plugins : [])
      setActionError(null)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadCatalog()
    void listWorkspaces()
      .then((list) => {
        setWorkspaces(list)
        setSelectedWsId((prev) => prev || list[0]?.id || '')
      })
      .catch(() => undefined)
  }, [loadCatalog])

  // Native <dialog> modal lifecycle via showModal() / close()
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (modal) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close()
      } else {
        dialog.removeAttribute('open')
      }
    }
  }, [modal])

  // Progressive fallback for `<dialog closedby="any">` where closedBy is unsupported
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || !modal) return
    if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) return
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect()
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }
    let pressedOutside = false
    const onDown = (e: PointerEvent) => { pressedOutside = outside(e) }
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) setModal(null)
    }
    dialog.addEventListener('pointerdown', onDown)
    dialog.addEventListener('pointerup', onUp)
    return () => {
      dialog.removeEventListener('pointerdown', onDown)
      dialog.removeEventListener('pointerup', onUp)
    }
  }, [modal])

  const filteredPlugins = useMemo(() => {
    if (filter === 'builtin') return plugins.filter((p) => p.origin === 'builtin')
    if (filter === 'workspace') return plugins.filter((p) => p.origin !== 'builtin')
    return plugins
  }, [plugins, filter])

  const builtinCount = useMemo(() => plugins.filter((p) => p.origin === 'builtin').length, [plugins])
  const workspaceCount = useMemo(() => plugins.filter((p) => p.origin !== 'builtin').length, [plugins])

  const launchWorkspaceSession = (wsId: string, prompt: string) => {
    const ws = workspaces.find((w) => w.id === wsId)
    const kind = landingKindForWorkspace(ws)
    setSidebar?.(kind === 'auto-quant-landing' ? 'auto-quant' : kind === 'auto-prediction-landing' ? 'prediction' : 'chat')
    openOrFocus({
      kind,
      params: { targetWsId: wsId, initialPrompt: prompt },
    })
  }

  const handleReload = async () => {
    setReloading(true)
    setActionError(null)
    try {
      const res = await brokerApi.reload()
      setPlugins(Array.isArray(res?.plugins) ? res.plugins : [])
      setStatusMessage('Reloaded broker plugins and presets.')
      onPluginsChanged?.()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setReloading(false)
    }
  }

  const handleInstall = async (plugin: BrokerPluginCatalogEntry) => {
    setBusyId(plugin.id)
    setActionError(null)
    try {
      await brokerApi.install(plugin.id)
      await loadCatalog(true)
      setStatusMessage(`Installed local dependencies for ${plugin.displayName}.`)
      onPluginsChanged?.()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleVerify = async (plugin: BrokerPluginCatalogEntry) => {
    setBusyId(plugin.id)
    setActionError(null)
    try {
      const report = await brokerApi.verify({ pluginId: plugin.id })
      setVerifyReports((prev) => ({ ...prev, [plugin.id]: report }))
      setStatusMessage(`Verified ${plugin.displayName} (${report.resolvedRuntime}, ${report.durationMs}ms).`)
      await loadCatalog(true)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleToggle = async (plugin: BrokerPluginCatalogEntry, enabled: boolean) => {
    setBusyId(plugin.id)
    setActionError(null)
    try {
      await brokerApi.setEnabled(plugin.id, enabled)
      await loadCatalog(true)
      setStatusMessage(`${plugin.displayName} ${enabled ? 'enabled' : 'disabled'}.`)
      onPluginsChanged?.()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const handleRestore = async (plugin: BrokerPluginCatalogEntry) => {
    setBusyId(plugin.id)
    setActionError(null)
    try {
      await brokerApi.restore(plugin.id)
      await loadCatalog(true)
      setStatusMessage(`Restored official ${plugin.displayName} plugin.`)
      onPluginsChanged?.()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
    }
  }

  const openForkModal = (plugin: BrokerPluginCatalogEntry) => {
    setStatusMessage('')
    setModalError(null)
    setForkTargetDir(`brokers/${plugin.id}`)
    setModal({ kind: 'fork', plugin })
  }

  const submitFork = async (openInAlice: boolean) => {
    if (modal?.kind !== 'fork') return
    if (!selectedWsId) {
      setModalError('Select a target Workspace first.')
      return
    }
    setModalSubmitting(true)
    setModalError(null)
    try {
      const target = modal.plugin
      const res = await brokerApi.fork(target.id, {
        workspaceId: selectedWsId,
        ...(forkTargetDir.trim() ? { targetDir: forkTargetDir.trim() } : {}),
        overwrite: true,
      })
      setModal(null)
      await loadCatalog(true)
      setStatusMessage(`Forked ${target.displayName} to ${res.targetEntry}.`)
      onPluginsChanged?.()
      if (openInAlice) {
        launchWorkspaceSession(selectedWsId, buildBrokerCustomizePrompt(target, res.targetEntry))
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : String(err))
    } finally {
      setModalSubmitting(false)
    }
  }

  const submitNewPluginWithAi = () => {
    if (!selectedWsId) {
      setModalError('Create or select a Coding Workspace first.')
      return
    }
    const prompt = buildNewBrokerPluginPrompt(newVenueTopic)
    setModal(null)
    launchWorkspaceSession(selectedWsId, prompt)
  }

  if (loading) {
    return (
      <div className="space-y-2.5" aria-hidden="true">
        {Array.from({ length: 3 }).map((_, idx) => (
          <div key={idx} className="rounded-lg border border-border bg-card px-4 py-3.5 space-y-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-72" />
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card/60 px-4 py-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-[13px] font-semibold text-foreground">UTA Broker Plugins</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
              Stateless on-demand Stdio NDJSON connectors (TypeScript, Python, or native Rust/Go binaries). Zero boot connections; stateful sockets pool ephemerally during active trading bursts.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reloading}
              onClick={() => { void handleReload() }}
            >
              <RefreshCw className={`size-3.5 ${reloading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden />
              Reload
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setStatusMessage('')
                setModalError(null)
                setNewVenueTopic('')
                setModal({ kind: 'new-plugin' })
              }}
            >
              <Plus className="size-3.5" aria-hidden />
              New Plugin (AI)
            </Button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl<PluginFilter>
            ariaLabel="Filter broker plugins"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: `All (${plugins.length})` },
              { value: 'builtin', label: `Official (${builtinCount})` },
              { value: 'workspace', label: `Workspace (${workspaceCount})` },
            ]}
          />
          <div
            role="status"
            aria-atomic="true"
            className="text-[11px] text-muted-foreground"
          >
            {modal === null ? statusMessage : ''}
          </div>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-[12px] text-destructive"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">{actionError}</div>
        </div>
      )}

      {filteredPlugins.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border py-8">
          <EmptyState
            title="No broker plugins match this filter"
            description="Fork an official plugin into a Workspace or build a new custom connector with Alice."
          />
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredPlugins.map((plugin) => {
            const busy = busyId === plugin.id
            const needsInstall = plugin.dependencyStatus.requiresInstall && !plugin.dependencyStatus.installed
            const verify = verifyReports[plugin.id]

            return (
              <div
                key={plugin.id}
                data-testid={`broker-plugin-card-${plugin.id}`}
                className={`rounded-lg border border-border bg-card px-4 py-3.5 transition-opacity ${!plugin.enabled ? 'opacity-65' : ''}`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <h3 className="min-w-0 text-[13px] leading-5 font-semibold text-foreground">{plugin.displayName}</h3>
                        <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                          {plugin.id}
                        </code>
                        <OriginBadge origin={plugin.origin} />
                      </div>
                      <PluginStatusBadge plugin={plugin} />
                    </div>

                    {plugin.description && (
                      <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
                        {plugin.description}
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                      <span className="font-mono">
                        {plugin.origin === 'builtin' ? `default/brokers/${plugin.id}/${plugin.entry}` : plugin.entry}
                      </span>
                      {plugin.workspaceTag && (
                        <span>Workspace: <strong className="font-medium text-foreground/85">{plugin.workspaceTag}</strong></span>
                      )}
                      {plugin.capabilities.supportedSecTypes.length > 0 && (
                        <span>Assets: {plugin.capabilities.supportedSecTypes.join(', ')}</span>
                      )}
                    </div>

                    {plugin.presets.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {plugin.presets.map((preset) => (
                          <span
                            key={preset.id}
                            className="inline-flex items-center rounded border border-border/80 bg-secondary/50 px-2 py-0.5 text-[10px] font-medium text-foreground/85"
                          >
                            {preset.label}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {needsInstall && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        aria-label={`Install dependencies for ${plugin.displayName}`}
                        onClick={() => { void handleInstall(plugin) }}
                      >
                        {busy ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : <Download className="size-3" aria-hidden />}
                        Install dependencies
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      aria-label={`Verify ${plugin.displayName}`}
                      onClick={() => { void handleVerify(plugin) }}
                    >
                      {busy ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : <Play className="size-3" aria-hidden />}
                      Verify
                    </Button>

                    {plugin.origin === 'builtin' && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        aria-label={`Fork ${plugin.displayName}`}
                        onClick={() => openForkModal(plugin)}
                      >
                        <GitFork className="size-3" aria-hidden />
                        Fork
                      </Button>
                    )}

                    {plugin.origin !== 'builtin' && plugin.workspaceId && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        aria-label={`Edit ${plugin.displayName} in Alice`}
                        onClick={() => launchWorkspaceSession(plugin.workspaceId!, buildBrokerCustomizePrompt(plugin))}
                      >
                        <Wrench className="size-3" aria-hidden />
                        Edit in Alice
                      </Button>
                    )}

                    {plugin.origin === 'forked' && plugin.hasBuiltin && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        aria-label={`Restore ${plugin.displayName}`}
                        onClick={() => { void handleRestore(plugin) }}
                      >
                        <RotateCcw className="size-3" aria-hidden />
                        Restore
                      </Button>
                    )}

                    {plugin.origin === 'custom' && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        aria-label={`Unregister ${plugin.displayName}`}
                        onClick={() => setConfirmUnregister(plugin)}
                      >
                        <Trash2 className="size-3 text-muted-foreground hover:text-destructive" aria-hidden />
                        Unregister
                      </Button>
                    )}

                    <Toggle
                      size="sm"
                      checked={plugin.enabled}
                      disabled={busy}
                      ariaLabel={`Enable ${plugin.displayName} broker plugin`}
                      onChange={(next) => { void handleToggle(plugin, next) }}
                    />
                  </div>
                </div>

                {needsInstall && plugin.dependencyStatus.missingPackages.length > 0 && (
                  <p className="mt-2 text-[11px] text-warning">
                    On-demand local packages required before connecting accounts: <span className="font-mono">{plugin.dependencyStatus.missingPackages.join(', ')}</span>
                  </p>
                )}

                {verify && (
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-success">
                    <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
                    <span>
                      Contract verified via <span className="font-mono">{verify.resolvedRuntime}</span> in {verify.durationMs}ms ({verify.presets.length} preset{verify.presets.length === 1 ? '' : 's'}).
                    </span>
                  </p>
                )}

                {plugin.error && (
                  <div className="mt-2.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
                    {plugin.error}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {confirmUnregister !== null && (
        <ConfirmDialog
          title={`Unregister ${confirmUnregister.displayName}?`}
          message="The plugin script files inside your Workspace will be kept untouched, and OpenAlice will stop exposing its broker presets."
          confirmLabel="Unregister"
          variant="danger"
          onClose={() => setConfirmUnregister(null)}
          onConfirm={async () => {
            const target = confirmUnregister
            setConfirmUnregister(null)
            try {
              await brokerApi.unregister(target.id)
              await loadCatalog(true)
              setStatusMessage(`Unregistered ${target.displayName}.`)
              onPluginsChanged?.()
            } catch (err) {
              setActionError(err instanceof Error ? err.message : String(err))
            }
          }}
        />
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={(e) => {
          e.currentTarget.returnValue = ''
          setModal(null)
        }}
        className="m-auto w-full max-w-[460px] rounded-xl border border-border bg-card p-5 text-foreground shadow-xl"
      >
        {modal?.kind === 'fork' && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h1 id={dialogTitleId} className="text-[15px] font-semibold">
                Fork {modal.plugin.displayName} to Workspace
              </h1>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setModal(null)} aria-label="Close">
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              Copies the official <code className="font-mono">{modal.plugin.id}</code> plugin and shared SDK helpers into your Workspace and activates it as a hot-reloadable override.
            </p>
            <div className="space-y-3">
              <div>
                <label htmlFor={`${baseId}-fork-ws`} className="mb-1 block text-[12px] font-medium text-foreground">
                  Target Workspace
                </label>
                <select
                  id={`${baseId}-fork-ws`}
                  value={selectedWsId}
                  onChange={(e) => setSelectedWsId(e.target.value)}
                  className={inputClass}
                  autoFocus
                >
                  {workspaces.length === 0 && <option value="">No active Workspaces</option>}
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.displayName || ws.tag || ws.id}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${baseId}-fork-dir`} className="mb-1 block text-[12px] font-medium text-foreground">
                  Destination folder (Workspace-relative)
                </label>
                <input
                  id={`${baseId}-fork-dir`}
                  type="text"
                  value={forkTargetDir}
                  onChange={(e) => setForkTargetDir(e.target.value)}
                  className={`${inputClass} font-mono text-[12px]`}
                />
              </div>
            </div>
            {modalError && (
              <p role="alert" className="text-[12px] text-destructive">{modalError}</p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={modalSubmitting || !selectedWsId}
                onClick={() => { void submitFork(false) }}
              >
                {modalSubmitting ? 'Forking…' : 'Fork Only'}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={modalSubmitting || !selectedWsId}
                onClick={() => { void submitFork(true) }}
              >
                <Bot className="size-3.5" aria-hidden />
                Fork & Open in Alice
              </Button>
            </div>
          </div>
        )}

        {modal?.kind === 'new-plugin' && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h1 id={dialogTitleId} className="text-[15px] font-semibold">
                Build Custom Broker Plugin with Alice
              </h1>
              <Button type="button" variant="ghost" size="icon-sm" onClick={() => setModal(null)} aria-label="Close">
                <X className="size-4" aria-hidden />
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              Alice can write, verify, and register a new broker connector in TypeScript, Python, or Rust using the Stdio NDJSON v1 plugin contract.
            </p>
            <div className="space-y-3">
              <div>
                <label htmlFor={`${baseId}-new-ws`} className="mb-1 block text-[12px] font-medium text-foreground">
                  Target Workspace
                </label>
                <select
                  id={`${baseId}-new-ws`}
                  value={selectedWsId}
                  onChange={(e) => setSelectedWsId(e.target.value)}
                  className={inputClass}
                  autoFocus
                >
                  {workspaces.length === 0 && <option value="">No active Workspaces</option>}
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.displayName || ws.tag || ws.id}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${baseId}-new-venue`} className="mb-1 block text-[12px] font-medium text-foreground">
                  Brokerage or exchange (optional)
                </label>
                <input
                  id={`${baseId}-new-venue`}
                  type="text"
                  value={newVenueTopic}
                  onChange={(e) => setNewVenueTopic(e.target.value)}
                  placeholder="e.g. TradeStation, Kraken Futures, Schwab, FIX Gateway"
                  className={inputClass}
                />
              </div>
            </div>
            {modalError && (
              <p role="alert" className="text-[12px] text-destructive">{modalError}</p>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => setModal(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!selectedWsId}
                onClick={submitNewPluginWithAi}
              >
                <Bot className="size-3.5" aria-hidden />
                Launch in Alice
              </Button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  )
}
