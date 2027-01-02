import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, Download, LoaderCircle, Plus, RefreshCw, Trash2 } from 'lucide-react'

import type { CustomAcpAgentPreference } from '../api/preferences'
import { ConfigSection, SettingsScrollArea, inputClass } from '../components/form'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, PageLoading } from '../components/StateViews'
import { Button } from '../components/ui/button'
import { Toggle } from '../components/Toggle'
import { installHintFor } from '../components/workspace/agentInstall'
import {
  checkManagedOmpUpdates,
  getManagedOmpStatus,
  installManagedOmp,
  stopManagingOmp,
  type AgentInfo,
  type AgentRuntimeReadinessRow,
  type ManagedOmpStatus,
} from '../components/workspace/api'
import { useAgentRuntimes } from '../hooks/useAgentRuntimes'
import { canAddAgentRuntimeQuickAccess } from '../lib/agentRuntimeQuickAccess'
import { AgentRuntimeIcon } from '../lib/agentRuntimeIcon'
import { agentRuntimeSettingsStatusKey } from '../lib/agentRuntimeReadiness'

const RUNTIME_COPY = {
  claude: {
    models: 'aiProvider.runtime.claude.models',
    auth: 'aiProvider.runtime.claude.auth',
  },
  codex: {
    models: 'aiProvider.runtime.codex.models',
    auth: 'aiProvider.runtime.codex.auth',
  },
  cursor: {
    models: 'aiProvider.runtime.cursor.models',
    auth: 'aiProvider.runtime.cursor.auth',
  },
  agy: {
    models: 'aiProvider.runtime.agy.models',
    auth: 'aiProvider.runtime.agy.auth',
  },
  omp: {
    models: 'aiProvider.runtime.omp.models',
    auth: 'aiProvider.runtime.omp.auth',
  },
  opencode: {
    models: 'aiProvider.runtime.opencode.models',
    auth: 'aiProvider.runtime.opencode.auth',
  },
} as const

const REPAIR_KEYS = {
  'runtime-install': 'settings.agentRuntimes.repair.runtimeInstall',
  'cli-login': 'settings.agentRuntimes.repair.cliLogin',
  'ai-provider': 'settings.agentRuntimes.repair.aiProvider',
  retry: 'settings.agentRuntimes.repair.retry',
} as const

const RESERVED_RUNTIME_IDS = new Set(['omp', 'claude', 'codex', 'opencode', 'cursor', 'agy', 'shell'])
const CUSTOM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/

function parseArgLine(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) tokens.push(current)
  return tokens
}

export function AgentRuntimesSettingsPage() {
  const { t } = useTranslation()
  const {
    catalog,
    quickAccessIds,
    customAcpAgents,
    readiness,
    loading,
    refreshing,
    error,
    rediscover,
    refresh,
    saveQuickAccess,
    saveCustomAcpAgents,
  } = useAgentRuntimes()
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)

  const pinned = useMemo(
    () =>
      quickAccessIds.map(
        (id) =>
          catalog.find((agent) => agent.id === id) ?? {
            id,
            displayName: id,
            kind: 'agent' as const,
            installed: false,
            capabilities: {
              parallelPerCwd: false,
              resumeLast: false,
              resumeById: false,
              transcriptDiscovery: 'none' as const,
            },
          },
      ),
    [catalog, quickAccessIds],
  )
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return catalog
    return catalog.filter((agent) => `${agent.displayName} ${agent.id}`.toLowerCase().includes(needle))
  }, [catalog, query])

  const persist = async (ids: readonly string[]) => {
    setSaving(true)
    try {
      await saveQuickAccess(ids)
    } finally {
      setSaving(false)
    }
  }

  const togglePin = (agentId: string, pinnedNow: boolean) => {
    if (pinnedNow) {
      void persist(quickAccessIds.filter((id) => id !== agentId))
      return
    }
    const agent = catalog.find((item) => item.id === agentId)
    if (!agent || !canAddAgentRuntimeQuickAccess(quickAccessIds, agent)) return
    void persist([...quickAccessIds, agentId])
  }

  const movePin = (agentId: string, direction: -1 | 1) => {
    const index = quickAccessIds.indexOf(agentId)
    const nextIndex = index + direction
    if (index < 0 || nextIndex < 0 || nextIndex >= quickAccessIds.length) return
    const next = [...quickAccessIds]
    const [moved] = next.splice(index, 1)
    next.splice(nextIndex, 0, moved!)
    void persist(next)
  }

  const handleAddCustomAcp = async (entry: CustomAcpAgentPreference) => {
    setSaving(true)
    try {
      await saveCustomAcpAgents([...customAcpAgents, entry])
    } finally {
      setSaving(false)
    }
  }

  const handleRemoveCustomAcp = async (id: string) => {
    setSaving(true)
    try {
      const nextCustom = customAcpAgents.filter((item) => item.id !== id)
      const nextPins = quickAccessIds.filter((pinId) => pinId !== id)
      await saveCustomAcpAgents(nextCustom, nextPins)
    } finally {
      setSaving(false)
    }
  }

  if (loading && catalog.length === 0 && !error) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader title={t('settings.agentRuntimes.title')} />
        <PageLoading />
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('settings.agentRuntimes.title')}
        right={
          <Button
            type="button"
            variant="outline"
            disabled={refreshing}
            onClick={() => void refresh()}
            aria-label={t('settings.agentRuntimes.refresh')}
          >
            <RefreshCw className={refreshing ? 'animate-spin' : undefined} />
            {refreshing ? t('settings.agentRuntimes.refreshing') : t('settings.agentRuntimes.refresh')}
          </Button>
        }
      />
      <SettingsScrollArea className="px-4 py-5 md:px-8">
        <div className="mx-auto max-w-[880px]">
          {error && (
            <p role="alert" className="mb-4 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
              {error}
            </p>
          )}

          <ManagedOmpSection onChanged={() => void rediscover()} />

          <ConfigSection title={t('settings.agentRuntimes.quickAccess')}>
            {pinned.length === 0 ? (
              <div className="[&>div]:py-8">
                <EmptyState title={t('settings.agentRuntimes.quickAccessEmpty')} />
              </div>
            ) : (
              <ol className="overflow-hidden rounded-lg border border-border/70 bg-background">
                {pinned.map((agent, index) => (
                  <li
                    key={agent.id}
                    className="flex min-h-12 min-w-0 items-center gap-2 border-b border-border/60 px-3 py-2 last:border-b-0"
                  >
                    <span className="w-5 shrink-0 text-[11px] leading-[15px] tabular-nums text-muted-foreground">{index + 1}</span>
                    <AgentRuntimeIcon agentId={agent.id} className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate text-[13px] leading-[18px] font-medium">{agent.displayName}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={saving || index === 0}
                        aria-label={t('settings.agentRuntimes.moveUp', { name: agent.displayName })}
                        onClick={() => movePin(agent.id, -1)}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={saving || index === pinned.length - 1}
                        aria-label={t('settings.agentRuntimes.moveDown', { name: agent.displayName })}
                        onClick={() => movePin(agent.id, 1)}
                      >
                        <ArrowDown />
                      </Button>
                      <Toggle
                        size="sm"
                        checked
                        disabled={saving}
                        ariaLabel={t('settings.agentRuntimes.unpin', { name: agent.displayName })}
                        onChange={() => togglePin(agent.id, true)}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </ConfigSection>

          <CustomAcpAgentsSection
            entries={customAcpAgents}
            saving={saving}
            onAdd={handleAddCustomAcp}
            onRemove={handleRemoveCustomAcp}
          />

          <ConfigSection title={t('settings.agentRuntimes.catalog')}>
            <search>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('settings.agentRuntimes.search')}
                aria-label={t('settings.agentRuntimes.search')}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className={`${inputClass} mb-3`}
              />
            </search>
            {visible.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border">
                <EmptyState
                  title={
                    catalog.length === 0
                      ? t('settings.agentRuntimes.emptyCatalog')
                      : t('settings.agentRuntimes.noMatches', { query })
                  }
                />
              </div>
            ) : (
              <div className="overflow-hidden rounded-lg border border-border/70 bg-background">
                {visible.map((agent) => (
                  <RuntimeSettingsCard
                    key={agent.id}
                    agent={agent}
                    row={readiness?.agents[agent.id] ?? null}
                    pinned={quickAccessIds.includes(agent.id)}
                    pinDisabled={!canAddAgentRuntimeQuickAccess(quickAccessIds, agent)}
                    saving={saving}
                    probing={refreshing}
                    onTogglePin={() => togglePin(agent.id, quickAccessIds.includes(agent.id))}
                    onProbe={() => void refresh(agent.id)}
                  />
                ))}
              </div>
            )}
          </ConfigSection>
        </div>
      </SettingsScrollArea>
    </div>
  )
}

function ManagedOmpSection({ onChanged }: { onChanged(): void }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<ManagedOmpStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void getManagedOmpStatus()
      .then((next) => {
        if (alive) setStatus(next)
      })
      .catch((err) => {
        if (alive) setLocalError((err as Error).message)
      })
    return () => {
      alive = false
    }
  }, [])

  const runAction = async (fn: () => Promise<ManagedOmpStatus>) => {
    if (busy) return
    setBusy(true)
    setLocalError(null)
    try {
      const next = await fn()
      setStatus(next)
      onChanged()
    } catch (err) {
      setLocalError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const working = busy || status?.installing === true

  return (
    <ConfigSection title={t('settings.agentRuntimes.managedOmp.title')}>
      <div className="rounded-lg border border-border/70 bg-background px-4 py-3.5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <AgentRuntimeIcon agentId="omp" className="mt-0.5 size-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-[13px] font-semibold text-foreground">Oh My Pi (omp)</h3>
                {status?.activeVersion && (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">v{status.activeVersion}</span>
                )}
                <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  {status?.managed
                    ? t('settings.agentRuntimes.managedOmp.managedByAlice')
                    : status?.activePath
                      ? t('settings.agentRuntimes.managedOmp.externalOrigin', { origin: status.origin ?? 'PATH' })
                      : t('settings.agentRuntimes.notInstalled')}
                </span>
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
                {t('settings.agentRuntimes.managedOmp.description')}
              </p>
              {status?.activePath && (
                <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground" title={status.activePath}>
                  {status.activePath}
                </p>
              )}
              {status?.updateAvailable && (
                <p role="status" className="mt-1 text-[12px] text-primary">
                  {t('settings.agentRuntimes.managedOmp.updateAvailable', { version: status.updateAvailable })}
                </p>
              )}
              {(localError || status?.error) && (
                <p role="alert" className="mt-1 text-[12px] text-destructive">
                  {localError ?? status?.error}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {status?.managed ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={working}
                  onClick={() => void runAction(checkManagedOmpUpdates)}
                >
                  {t('settings.agentRuntimes.managedOmp.checkUpdates')}
                </Button>
                {status.updateAvailable && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={working}
                    onClick={() => void runAction(installManagedOmp)}
                  >
                    {working && <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />}
                    {t('settings.agentRuntimes.managedOmp.updateNow', { version: status.updateAvailable })}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={working}
                  onClick={() => void runAction(stopManagingOmp)}
                >
                  {t('settings.agentRuntimes.managedOmp.stopManaging')}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={working}
                onClick={() => void runAction(installManagedOmp)}
              >
                {working ? (
                  <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
                ) : (
                  <Download className="size-3.5" aria-hidden />
                )}
                {working
                  ? t('settings.agentRuntimes.managedOmp.installing')
                  : status?.activePath
                    ? t('settings.agentRuntimes.managedOmp.takeoverAction')
                    : t('settings.agentRuntimes.managedOmp.installAction')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </ConfigSection>
  )
}

function CustomAcpAgentsSection({
  entries = [],
  saving,
  onAdd,
  onRemove,
}: {
  entries?: readonly CustomAcpAgentPreference[]
  saving: boolean
  onAdd(entry: CustomAcpAgentPreference): Promise<void>
  onRemove(id: string): Promise<void>
}) {
  const { t } = useTranslation()
  const formHeadingId = useId()
  const idInputId = useId()
  const idHintId = useId()
  const idErrorId = useId()
  const nameInputId = useId()
  const nameErrorId = useId()
  const cmdInputId = useId()
  const cmdErrorId = useId()
  const argsInputId = useId()

  const idRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const cmdRef = useRef<HTMLInputElement>(null)

  const [open, setOpen] = useState(false)
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [argsText, setArgsText] = useState('')
  const [touched, setTouched] = useState<{ id?: boolean; name?: boolean; command?: boolean }>({})
  const [submitted, setSubmitted] = useState(false)

  const validateId = (val: string): string | null => {
    const trimmed = val.trim()
    if (!trimmed || !CUSTOM_ID_PATTERN.test(trimmed)) {
      return t('settings.agentRuntimes.customAcp.idInvalid')
    }
    if (RESERVED_RUNTIME_IDS.has(trimmed) || entries.some((item) => item.id === trimmed)) {
      return t('settings.agentRuntimes.customAcp.idConflict')
    }
    return null
  }

  const validateName = (val: string): string | null =>
    val.trim().length === 0 ? t('settings.agentRuntimes.customAcp.nameRequired') : null

  const validateCommand = (val: string): string | null =>
    val.trim().length === 0 ? t('settings.agentRuntimes.customAcp.commandRequired') : null

  const idError = (touched.id || submitted) ? validateId(id) : null
  const nameError = (touched.name || submitted) ? validateName(name) : null
  const commandError = (touched.command || submitted) ? validateCommand(command) : null

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return
    setSubmitted(true)
    const idErr = validateId(id)
    const nameErr = validateName(name)
    const cmdErr = validateCommand(command)
    if (idErr) {
      idRef.current?.focus()
      return
    }
    if (nameErr) {
      nameRef.current?.focus()
      return
    }
    if (cmdErr) {
      cmdRef.current?.focus()
      return
    }
    await onAdd({
      id: id.trim(),
      displayName: name.trim(),
      command: command.trim(),
      args: parseArgLine(argsText),
    })
    setId('')
    setName('')
    setCommand('')
    setArgsText('')
    setTouched({})
    setSubmitted(false)
    setOpen(false)
  }

  return (
    <ConfigSection title={t('settings.agentRuntimes.customAcp.title')}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-muted-foreground">{t('settings.agentRuntimes.customAcp.description')}</p>
        {!open && (
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            <Plus className="size-3.5" aria-hidden />
            {t('settings.agentRuntimes.customAcp.add')}
          </Button>
        )}
      </div>

      {open && (
        <form
          aria-labelledby={formHeadingId}
          noValidate
          onSubmit={(e) => void handleSubmit(e)}
          className="mb-3 space-y-3 rounded-lg border border-border/70 bg-background p-4"
        >
          <h3 id={formHeadingId} className="text-[13px] font-semibold text-foreground">
            {t('settings.agentRuntimes.customAcp.add')}
          </h3>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={idInputId} className="text-[12px] font-medium text-foreground">
                {t('settings.agentRuntimes.customAcp.idLabel')} <span aria-hidden="true">*</span>
              </label>
              <span id={idHintId} className="text-[11px] text-muted-foreground">
                {t('settings.agentRuntimes.customAcp.idHint')}
              </span>
              <input
                ref={idRef}
                id={idInputId}
                name="customAcpId"
                type="text"
                required
                value={id}
                onChange={(e) => {
                  setId(e.target.value)
                  if (touched.id && validateId(e.target.value) === null) {
                    setTouched((prev) => ({ ...prev, id: false }))
                  }
                }}
                onBlur={() => {
                  if (id.length > 0) setTouched((prev) => ({ ...prev, id: true }))
                }}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={idError ? 'true' : 'false'}
                aria-describedby={idError ? `${idHintId} ${idErrorId}` : idHintId}
                className={inputClass}
              />
              {idError && (
                <p id={idErrorId} className="text-[11px] text-destructive">
                  {idError}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={nameInputId} className="text-[12px] font-medium text-foreground">
                {t('settings.agentRuntimes.customAcp.nameLabel')} <span aria-hidden="true">*</span>
              </label>
              <span className="text-[11px] text-muted-foreground">
                {t('settings.agentRuntimes.customAcp.nameHint')}
              </span>
              <input
                ref={nameRef}
                id={nameInputId}
                name="customAcpName"
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  if (touched.name && validateName(e.target.value) === null) {
                    setTouched((prev) => ({ ...prev, name: false }))
                  }
                }}
                onBlur={() => {
                  if (name.length > 0) setTouched((prev) => ({ ...prev, name: true }))
                }}
                aria-invalid={nameError ? 'true' : 'false'}
                aria-describedby={nameError ? nameErrorId : undefined}
                className={inputClass}
              />
              {nameError && (
                <p id={nameErrorId} className="text-[11px] text-destructive">
                  {nameError}
                </p>
              )}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={cmdInputId} className="text-[12px] font-medium text-foreground">
                {t('settings.agentRuntimes.customAcp.commandLabel')} <span aria-hidden="true">*</span>
              </label>
              <input
                ref={cmdRef}
                id={cmdInputId}
                name="customAcpCommand"
                type="text"
                required
                value={command}
                onChange={(e) => {
                  setCommand(e.target.value)
                  if (touched.command && validateCommand(e.target.value) === null) {
                    setTouched((prev) => ({ ...prev, command: false }))
                  }
                }}
                onBlur={() => {
                  if (command.length > 0) setTouched((prev) => ({ ...prev, command: true }))
                }}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="my-agent-cli"
                aria-invalid={commandError ? 'true' : 'false'}
                aria-describedby={commandError ? cmdErrorId : undefined}
                className={inputClass}
              />
              {commandError && (
                <p id={cmdErrorId} className="text-[11px] text-destructive">
                  {commandError}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={argsInputId} className="text-[12px] font-medium text-foreground">
                {t('settings.agentRuntimes.customAcp.argsLabel')}
              </label>
              <input
                id={argsInputId}
                name="customAcpArgs"
                type="text"
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="acp --stdio"
                aria-invalid="false"
                className={inputClass}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setOpen(false)
                setTouched({})
                setSubmitted(false)
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? t('common.saving') : t('settings.agentRuntimes.customAcp.save')}
            </Button>
          </div>
        </form>
      )}

      {entries.length > 0 && (
        <ul className="overflow-hidden rounded-lg border border-border/70 bg-background">
          {entries.map((entry) => (
            <li
              key={entry.id}
              className="flex min-h-12 items-center justify-between gap-3 border-b border-border/60 px-3 py-2.5 last:border-b-0 sm:px-4"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="truncate text-[13px] font-medium text-foreground">{entry.displayName}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{entry.id}</span>
                </div>
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  {[entry.command, ...entry.args].join(' ')}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={saving}
                aria-label={t('settings.agentRuntimes.customAcp.remove', { name: entry.displayName })}
                onClick={() => void onRemove(entry.id)}
              >
                <Trash2 className="size-4 text-muted-foreground" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </ConfigSection>
  )
}

function RuntimeSettingsCard({
  agent,
  row,
  pinned,
  pinDisabled,
  saving,
  probing,
  onTogglePin,
  onProbe,
}: {
  agent: AgentInfo
  row: AgentRuntimeReadinessRow | null
  pinned: boolean
  pinDisabled: boolean
  saving: boolean
  probing: boolean
  onTogglePin(): void
  onProbe(): void
}) {
  const { t } = useTranslation()
  const installed = agent.installed !== false
  const hint = installHintFor(agent.id)
  const binPath = row?.binPath ?? agent.binPath ?? null

  return (
    <article className="min-w-0 border-b border-border/60 px-3 py-3 last:border-b-0 sm:px-4">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <AgentRuntimeIcon agentId={agent.id} className="mt-0.5 size-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h3 className="min-w-0 truncate text-[13px] leading-[18px] font-semibold text-foreground">{agent.displayName}</h3>
              <span className="font-mono text-[11px] leading-[15px] text-muted-foreground">{agent.id}</span>
            </div>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] leading-[18px] text-muted-foreground">
              <span>{installed ? t('settings.agentRuntimes.installed') : t('settings.agentRuntimes.notInstalled')}</span>
              <span>{t(agentRuntimeSettingsStatusKey(row))}</span>
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] leading-[15px] text-muted-foreground" title={binPath ?? undefined}>
              {binPath ?? t('settings.agentRuntimes.unknownPath')}
            </p>
            {row?.message && <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{row.message}</p>}
            {row?.repairTarget && (
              <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{t(REPAIR_KEYS[row.repairTarget])}</p>
            )}
            {agent.id in RUNTIME_COPY && (
              <dl className="mt-2 grid gap-x-4 gap-y-1 text-[11px] leading-snug text-muted-foreground md:grid-cols-2">
                <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2">
                  <dt className="text-muted-foreground/70">{t('settings.agentRuntimes.models')}</dt>
                  <dd>{t(RUNTIME_COPY[agent.id as keyof typeof RUNTIME_COPY].models)}</dd>
                </div>
                <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-2">
                  <dt className="text-muted-foreground/70">{t('settings.agentRuntimes.auth')}</dt>
                  <dd>{t(RUNTIME_COPY[agent.id as keyof typeof RUNTIME_COPY].auth)}</dd>
                </div>
              </dl>
            )}
            {!installed && hint && (
              <p className="mt-2 text-[12px] text-muted-foreground">
                {hint.cmd && <span className="mr-2 font-mono">{hint.cmd}</span>}
                <a href={hint.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                  {t('settings.agentRuntimes.installDocs')}
                </a>
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 self-end sm:flex-col sm:items-end sm:self-start">
          <Toggle
            size="sm"
            checked={pinned}
            disabled={saving || (!pinned && pinDisabled)}
            ariaLabel={
              pinned
                ? t('settings.agentRuntimes.unpin', { name: agent.displayName })
                : !installed
                  ? t('settings.agentRuntimes.pinUninstalled', { name: agent.displayName })
                  : pinDisabled
                    ? t('settings.agentRuntimes.pinDisabled', { name: agent.displayName })
                    : t('settings.agentRuntimes.pin', { name: agent.displayName })
            }
            onChange={() => onTogglePin()}
          />
          <Button type="button" variant="outline" size="sm" disabled={probing} onClick={onProbe}>
            {t('settings.agentRuntimes.probe')}
          </Button>
        </div>
      </div>
    </article>
  )
}
