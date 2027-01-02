/**
 * Installation-wide, non-sensitive user preferences.
 *
 * This deliberately lives outside data/config/: preferences are conveniences
 * learned from interaction, not operator-authored runtime configuration. The
 * file must remain safe to inspect and copy — store opaque identifiers only,
 * never credential values, tokens, endpoints, or other secrets.
 */

import { readFile } from 'node:fs/promises'
import { z } from 'zod'

import { atomicWriteFile } from './atomic-write.js'
import { dataPath } from './paths.js'

const modelReasoningEffortSchema = z.enum([
  'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra',
])

const quickChatLaunchSchema = z.object({
  agent: z.string().min(1),
  /** How Quick Start resolves authentication before optional model/effort overrides. */
  accessMode: z.enum(['auto', 'native', 'vault']).optional(),
  credentialSlug: z.string().min(1).nullable(),
  model: z.string().min(1).nullable(),
  reasoningEffort: modelReasoningEffortSchema.nullable(),
}).transform((value) => ({
  ...value,
  accessMode: value.accessMode ?? (value.credentialSlug === null ? 'auto' as const : 'vault' as const),
})).refine(
  (value) => value.accessMode === 'vault' ? value.credentialSlug !== null : value.credentialSlug === null,
  { message: 'access mode and credential must agree' },
)

const quickChatPreferencesSchema = z.object({
  lastCredentialByAgent: z.record(z.string(), z.string()).default({}),
  /** Stable workspace id used by the global Ask Alice composer. */
  recentChatWorkspaceId: z.string().nullable().default(null),
  /** The most recently chosen Session launch tuple. It is never a Workspace default. */
  recentLaunch: quickChatLaunchSchema.nullable().default(null),
})

const autoQuantPreferencesSchema = z.object({
  /**
   * The durable desk behind the AutoQuant Harness. AutoQuant is considered
   * initialized only while this points at an active `auto-quant-v2` Workspace.
   */
  defaultWorkspaceId: z.string().nullable().default(null),
})

const autoPredictionPreferencesSchema = z.object({
  /** The durable desk behind the Auto Prediction Harness. */
  defaultWorkspaceId: z.string().nullable().default(null),
})

const harnessPreferencesSchema = z.object({
  /**
   * Ask Alice and Auto Quant share one roster. Headless-born Sessions that
   * have never opened a TUI/WebPi stay off that roster unless this is true.
   */
  showHeadlessBornSessions: z.boolean().default(false),
  /** Keep Sessions currently owned or occupied by an Issue off shared Harness rosters. */
  showIssueAttachedSessions: z.boolean().default(false),
  /** Also discover stable upstream tags outside OpenAlice's verified catalog. */
  showUnverifiedHarnessReleases: z.boolean().default(false),
})

/** Installation-level launcher pins. Persist ids only — never install state. */
export const AGENT_RUNTIME_QUICK_ACCESS_LIMIT = 4

export function normalizeAgentRuntimeQuickAccessIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of ids) {
    if (typeof id !== 'string') continue
    const trimmed = id.trim()
    if (!trimmed || trimmed.length > 128 || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= AGENT_RUNTIME_QUICK_ACCESS_LIMIT) break
  }
  return result
}

export const customAcpAgentSchema = z.object({
  id: z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9-_]*$/i),
  displayName: z.string().trim().min(1).max(128),
  command: z.string().trim().min(1).max(512),
  args: z.array(z.string()).default([]),
})

export type CustomAcpAgentPreference = z.infer<typeof customAcpAgentSchema>

function normalizeCustomAcpAgents(raw: unknown): CustomAcpAgentPreference[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: CustomAcpAgentPreference[] = []
  for (const item of raw) {
    const parsed = customAcpAgentSchema.safeParse(item)
    if (!parsed.success) continue
    const normalizedId = parsed.data.id.toLowerCase()
    if (seen.has(normalizedId)) continue
    seen.add(normalizedId)
    out.push({ ...parsed.data, id: normalizedId })
  }
  return out
}

const agentRuntimesPreferencesSchema = z.object({
  quickAccessIds: z.unknown().default([]).transform(normalizeAgentRuntimeQuickAccessIds),
  /** Successful Session launches, newest first. This is presentation history, not runtime config. */
  recentAgentIds: z.unknown().default([]).transform(normalizeAgentRuntimeQuickAccessIds),
  /** User-defined external commands that speak ACP over stdio (no secrets stored). */
  customAcpAgents: z.unknown().default([]).transform(normalizeCustomAcpAgents),
})

const preferencesSchema = z.object({
  version: z.literal(1).default(1),
  quickChat: quickChatPreferencesSchema.default({
    lastCredentialByAgent: {},
    recentChatWorkspaceId: null,
    recentLaunch: null,
  }),
  autoQuant: autoQuantPreferencesSchema.default({
    defaultWorkspaceId: null,
  }),
  autoPrediction: autoPredictionPreferencesSchema.default({
    defaultWorkspaceId: null,
  }),
  harness: harnessPreferencesSchema.default({
    showHeadlessBornSessions: false,
    showIssueAttachedSessions: false,
    showUnverifiedHarnessReleases: false,
  }),
  agentRuntimes: agentRuntimesPreferencesSchema.default({
    quickAccessIds: [],
    recentAgentIds: [],
    customAcpAgents: [],
  }),
  /** Optional active workspace slot overrides for custom/third-party templates. */
  activeWorkspaceByTemplate: z.record(z.string(), z.string()).optional(),
})

type ParsedQuickChatPreferences = z.infer<typeof quickChatPreferencesSchema>
export type QuickChatPreferences = Omit<ParsedQuickChatPreferences, 'recentLaunch'> & {
  /** Optional on the wire while older test doubles and rolling upgrades coexist. */
  recentLaunch?: ParsedQuickChatPreferences['recentLaunch']
}
export type AutoQuantPreferences = z.infer<typeof autoQuantPreferencesSchema>
export type AutoPredictionPreferences = z.infer<typeof autoPredictionPreferencesSchema>
export type HarnessPreferences = z.infer<typeof harnessPreferencesSchema>
export type AgentRuntimesPreferences = {
  readonly quickAccessIds: readonly string[]
  readonly recentAgentIds: readonly string[]
  readonly customAcpAgents?: readonly CustomAcpAgentPreference[]
}
export type Preferences = z.infer<typeof preferencesSchema>

function emptyPreferences(): Preferences {
  return preferencesSchema.parse({})
}

export function preferencesPath(): string {
  return dataPath('preferences.json')
}

/** Missing or malformed preferences are equivalent to no preference. */
export async function readPreferences(path = preferencesPath()): Promise<Preferences> {
  try {
    return preferencesSchema.parse(JSON.parse(await readFile(path, 'utf-8')))
  } catch {
    return emptyPreferences()
  }
}

export async function readQuickChatPreferences(path = preferencesPath()): Promise<QuickChatPreferences> {
  const preferences = await readPreferences(path)
  return {
    lastCredentialByAgent: { ...preferences.quickChat.lastCredentialByAgent },
    recentChatWorkspaceId: preferences.quickChat.recentChatWorkspaceId,
    ...(preferences.quickChat.recentLaunch
      ? { recentLaunch: { ...preferences.quickChat.recentLaunch } }
      : {}),
  }
}

export async function readAutoQuantPreferences(path = preferencesPath()): Promise<AutoQuantPreferences> {
  const preferences = await readPreferences(path)
  return { defaultWorkspaceId: preferences.autoQuant.defaultWorkspaceId }
}

export async function readAutoPredictionPreferences(
  path = preferencesPath(),
): Promise<AutoPredictionPreferences> {
  const preferences = await readPreferences(path)
  return { defaultWorkspaceId: preferences.autoPrediction.defaultWorkspaceId }
}

export async function readHarnessPreferences(path = preferencesPath()): Promise<HarnessPreferences> {
  const preferences = await readPreferences(path)
  return {
    showHeadlessBornSessions: preferences.harness.showHeadlessBornSessions,
    showIssueAttachedSessions: preferences.harness.showIssueAttachedSessions,
    showUnverifiedHarnessReleases: preferences.harness.showUnverifiedHarnessReleases,
  }
}

export async function readAgentRuntimesPreferences(
  path = preferencesPath(),
): Promise<AgentRuntimesPreferences> {
  const preferences = await readPreferences(path)
  return {
    quickAccessIds: [...preferences.agentRuntimes.quickAccessIds],
    recentAgentIds: [...preferences.agentRuntimes.recentAgentIds],
    customAcpAgents: preferences.agentRuntimes.customAcpAgents.map((entry) => ({
      ...entry,
      args: [...entry.args],
    })),
  }
}

/**
 * Read the single active Workspace pointer for every template slot.
 * Built-in templates map directly onto their backwards-compatible preference
 * fields; custom/third-party templates live under `activeWorkspaceByTemplate`.
 */
export async function readActiveWorkspaceSlots(
  path = preferencesPath(),
): Promise<Record<string, string | null>> {
  const preferences = await readPreferences(path)
  return {
    ...(preferences.activeWorkspaceByTemplate ?? {}),
    chat: preferences.quickChat.recentChatWorkspaceId,
    'auto-quant-v2': preferences.autoQuant.defaultWorkspaceId,
    'auto-prediction': preferences.autoPrediction.defaultWorkspaceId,
  }
}

// Alice is single-writer at the process level, but two UI requests can still
// arrive together. Serialize the read-modify-write cycle so neither update is
// lost, then use temp+rename so a crash cannot leave truncated JSON behind.
let mutationQueue: Promise<unknown> = Promise.resolve()

async function writePreferences(preferences: Preferences, path: string): Promise<void> {
  await atomicWriteFile(path, JSON.stringify(preferences, null, 2) + '\n', { mode: 0o600 })
}

function copyQuickChatPreferences(preferences: QuickChatPreferences): QuickChatPreferences {
  return {
    lastCredentialByAgent: { ...preferences.lastCredentialByAgent },
    recentChatWorkspaceId: preferences.recentChatWorkspaceId,
    ...(preferences.recentLaunch ? { recentLaunch: { ...preferences.recentLaunch } } : {}),
  }
}

export async function rememberQuickChatLaunch(
  launch: NonNullable<ParsedQuickChatPreferences['recentLaunch']>,
  path = preferencesPath(),
): Promise<QuickChatPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const lastCredentialByAgent = { ...preferences.quickChat.lastCredentialByAgent }
    if (launch.credentialSlug === null) delete lastCredentialByAgent[launch.agent]
    else lastCredentialByAgent[launch.agent] = launch.credentialSlug
    const updated = preferencesSchema.parse({
      ...preferences,
      quickChat: {
        ...preferences.quickChat,
        lastCredentialByAgent,
        recentLaunch: launch,
      },
    })
    await writePreferences(updated, path)
    return copyQuickChatPreferences(updated.quickChat)
  })
  mutationQueue = operation
  return operation
}

export async function rememberQuickChatCredential(
  agentId: string,
  credentialSlug: string | null,
  path = preferencesPath(),
): Promise<QuickChatPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const next = { ...preferences.quickChat.lastCredentialByAgent }
    if (credentialSlug === null) delete next[agentId]
    else next[agentId] = credentialSlug

    const updated = preferencesSchema.parse({
      ...preferences,
      quickChat: {
        ...preferences.quickChat,
        lastCredentialByAgent: next,
      },
    })
    await writePreferences(updated, path)
    return copyQuickChatPreferences(updated.quickChat)
  })
  mutationQueue = operation
  return operation
}

export async function rememberRecentChatWorkspace(
  workspaceId: string | null,
  path = preferencesPath(),
): Promise<QuickChatPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const updated = preferencesSchema.parse({
      ...preferences,
      quickChat: {
        ...preferences.quickChat,
        recentChatWorkspaceId: workspaceId,
      },
    })
    await writePreferences(updated, path)
    return copyQuickChatPreferences(updated.quickChat)
  })
  mutationQueue = operation
  return operation
}

export async function rememberAutoQuantDefaultWorkspace(
  workspaceId: string | null,
  path = preferencesPath(),
): Promise<AutoQuantPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const updated = preferencesSchema.parse({
      ...preferences,
      autoQuant: {
        ...preferences.autoQuant,
        defaultWorkspaceId: workspaceId,
      },
    })
    await writePreferences(updated, path)
    return { defaultWorkspaceId: updated.autoQuant.defaultWorkspaceId }
  })
  mutationQueue = operation
  return operation
}

export async function rememberAutoPredictionDefaultWorkspace(
  workspaceId: string | null,
  path = preferencesPath(),
): Promise<AutoPredictionPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const updated = preferencesSchema.parse({
      ...preferences,
      autoPrediction: {
        ...preferences.autoPrediction,
        defaultWorkspaceId: workspaceId,
      },
    })
    await writePreferences(updated, path)
    return { defaultWorkspaceId: updated.autoPrediction.defaultWorkspaceId }
  })
  mutationQueue = operation
  return operation
}

/**
 * Persist the single active Workspace pointer for a template slot.
 * Built-in templates write directly to their existing preference keys so
 * `preferences.json` stays 100% backwards compatible.
 */
export async function rememberTemplateActiveWorkspace(
  template: string,
  workspaceId: string | null,
  path = preferencesPath(),
): Promise<void> {
  if (template === 'chat') {
    await rememberRecentChatWorkspace(workspaceId, path)
    return
  }
  if (template === 'auto-quant-v2') {
    await rememberAutoQuantDefaultWorkspace(workspaceId, path)
    return
  }
  if (template === 'auto-prediction') {
    await rememberAutoPredictionDefaultWorkspace(workspaceId, path)
    return
  }
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const nextMap = { ...(preferences.activeWorkspaceByTemplate ?? {}) }
    if (workspaceId === null) delete nextMap[template]
    else nextMap[template] = workspaceId
    const { activeWorkspaceByTemplate: _ignored, ...rest } = preferences
    const updated = preferencesSchema.parse({
      ...rest,
      ...(Object.keys(nextMap).length > 0 ? { activeWorkspaceByTemplate: nextMap } : {}),
    })
    await writePreferences(updated, path)
  })
  mutationQueue = operation
  await operation
}

export async function saveHarnessPreferences(
  next: HarnessPreferences,
  path = preferencesPath(),
): Promise<HarnessPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const updated = preferencesSchema.parse({
      ...preferences,
      harness: next,
    })
    await writePreferences(updated, path)
    return {
      showHeadlessBornSessions: updated.harness.showHeadlessBornSessions,
      showIssueAttachedSessions: updated.harness.showIssueAttachedSessions,
      showUnverifiedHarnessReleases: updated.harness.showUnverifiedHarnessReleases,
    }
  })
  mutationQueue = operation
  return operation
}

export async function saveAgentRuntimesPreferences(
  next: Pick<AgentRuntimesPreferences, 'quickAccessIds'> & {
    readonly customAcpAgents?: readonly CustomAcpAgentPreference[]
  },
  path = preferencesPath(),
): Promise<AgentRuntimesPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const updated = preferencesSchema.parse({
      ...preferences,
      agentRuntimes: {
        ...preferences.agentRuntimes,
        quickAccessIds: normalizeAgentRuntimeQuickAccessIds(next.quickAccessIds),
        ...(next.customAcpAgents !== undefined
          ? { customAcpAgents: normalizeCustomAcpAgents(next.customAcpAgents) }
          : {}),
      },
    })
    await writePreferences(updated, path)
    return {
      quickAccessIds: [...updated.agentRuntimes.quickAccessIds],
      recentAgentIds: [...updated.agentRuntimes.recentAgentIds],
      customAcpAgents: updated.agentRuntimes.customAcpAgents.map((entry) => ({
        ...entry,
        args: [...entry.args],
      })),
    }
  })
  mutationQueue = operation
  return operation
}

/** Promote a runtime only after a Session was created successfully. */
export async function rememberAgentRuntimeUse(
  agentId: string,
  path = preferencesPath(),
): Promise<AgentRuntimesPreferences> {
  const operation = mutationQueue.catch(() => undefined).then(async () => {
    const preferences = await readPreferences(path)
    const recentAgentIds = normalizeAgentRuntimeQuickAccessIds([
      agentId,
      ...preferences.agentRuntimes.recentAgentIds.filter((id) => id !== agentId),
    ])
    const updated = preferencesSchema.parse({
      ...preferences,
      agentRuntimes: {
        ...preferences.agentRuntimes,
        recentAgentIds,
      },
    })
    await writePreferences(updated, path)
    return {
      quickAccessIds: [...updated.agentRuntimes.quickAccessIds],
      recentAgentIds: [...updated.agentRuntimes.recentAgentIds],
      customAcpAgents: updated.agentRuntimes.customAcpAgents.map((entry) => ({
        ...entry,
        args: [...entry.args],
      })),
    }
  })
  mutationQueue = operation
  return operation
}
