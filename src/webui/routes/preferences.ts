import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { readUpdatePreferences, saveUpdatePreferences } from '../../core/update-preferences.js'
import {
  experimentsPatchSchema,
  readExperimentsPreferences,
  saveExperimentsPreferencesPatch,
  type ExperimentsPreferences,
} from '../../core/experiments-preferences.js'
import {
  canvasWritePayloadSchema,
  readCanvasPreferences,
  subscribeCanvasUpdates,
  writeCanvasPreferences,
  type CanvasDocumentV2,
  type CanvasPreferencesResult,
  type CanvasUpdateEvent,
  type CanvasWriteInput,
} from '../../core/canvas-preferences.js'

import {
  AGENT_RUNTIME_QUICK_ACCESS_LIMIT,
  customAcpAgentSchema,
  normalizeAgentRuntimeQuickAccessIds,
  readAgentRuntimesPreferences,
  readHarnessPreferences,
  readQuickChatPreferences,
  rememberAgentRuntimeUse,
  rememberQuickChatCredential,
  rememberQuickChatLaunch,
  rememberRecentChatWorkspace,
  saveAgentRuntimesPreferences,
  saveHarnessPreferences,
  type AgentRuntimesPreferences,
  type CustomAcpAgentPreference,
  type HarnessPreferences,
  type QuickChatPreferences,
} from '../../core/preferences.js'
import { isAgentRuntime } from '../../workspaces/cli-adapter.js'
import {
  getWindowsWorkspaceShellStatus,
  InvalidWindowsWorkspaceShellPathError,
  saveWindowsWorkspaceShellPreference,
  type WindowsWorkspaceShellStatus,
} from '../../core/windows-workspace-shell.js'
import type { AdapterRegistry } from '../../workspaces/cli-adapter.js'
import { createBuiltinAdapterRegistry, syncCustomAcpAdapters } from '../../workspaces/adapters/index.js'

const quickChatPreferenceUpdateSchema = z.object({
  agent: z.string().trim().min(1).max(128),
  credentialSlug: z.string().trim().min(1).max(128).nullable(),
})

const recentChatWorkspaceUpdateSchema = z.object({
  workspaceId: z.string().trim().min(1).max(128).nullable(),
})

const modelReasoningEffortSchema = z.enum([
  'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
])

const recentQuickChatLaunchUpdateSchema = z.object({
  agent: z.string().trim().min(1).max(128),
  accessMode: z.enum(['auto', 'native', 'vault']).optional(),
  credentialSlug: z.string().trim().min(1).max(128).nullable(),
  model: z.string().trim().min(1).max(256).nullable(),
  reasoningEffort: modelReasoningEffortSchema.nullable(),
}).transform((value) => ({
  ...value,
  accessMode: value.accessMode ?? (value.credentialSlug === null ? 'auto' as const : 'vault' as const),
})).refine(
  (value) => value.accessMode === 'vault' ? value.credentialSlug !== null : value.credentialSlug === null,
  { message: 'access mode and credential must agree' },
)

const harnessPreferenceUpdateSchema = z.object({
  showHeadlessBornSessions: z.boolean(),
  showIssueAttachedSessions: z.boolean(),
  showUnverifiedHarnessReleases: z.boolean(),
})
const updatePreferenceSchema = z.object({
  autoCheckApp: z.boolean(),
  autoUpdateWorkspaces: z.boolean().optional(),
  autoUpdateAutoQuant: z.boolean().optional(),
  autoUpdateAutoPrediction: z.boolean().optional(),
}).refine(
  (value) => value.autoUpdateWorkspaces !== undefined
    || (value.autoUpdateAutoQuant !== undefined && value.autoUpdateAutoPrediction !== undefined),
  { message: 'autoUpdateWorkspaces (or legacy autoUpdateAutoQuant + autoUpdateAutoPrediction) is required' },
)

const agentRuntimesPreferenceUpdateSchema = z.object({
  quickAccessIds: z.array(z.string().trim().min(1).max(128)).max(AGENT_RUNTIME_QUICK_ACCESS_LIMIT),
  customAcpAgents: z.array(customAcpAgentSchema).max(32).optional(),
})

const workspaceShellPreferenceUpdateSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('auto'), customPath: z.null().optional() }),
  z.object({ mode: z.literal('custom'), customPath: z.string().trim().min(1).max(1024) }),
])

interface PreferenceRouteDeps {
  readQuickChatPreferences(): Promise<QuickChatPreferences>
  rememberQuickChatCredential(agent: string, credentialSlug: string | null): Promise<QuickChatPreferences>
  rememberQuickChatLaunch?(launch: NonNullable<QuickChatPreferences['recentLaunch']>): Promise<QuickChatPreferences>
  rememberRecentChatWorkspace(workspaceId: string | null): Promise<QuickChatPreferences>
  readHarnessPreferences?(): Promise<HarnessPreferences>
  saveHarnessPreferences?(next: HarnessPreferences): Promise<HarnessPreferences>
  readAgentRuntimesPreferences?(): Promise<AgentRuntimesPreferences>
  saveAgentRuntimesPreferences?(next: {
    quickAccessIds: readonly string[]
    customAcpAgents?: readonly CustomAcpAgentPreference[]
  }): Promise<AgentRuntimesPreferences>
  rememberAgentRuntimeUse?(agentId: string): Promise<AgentRuntimesPreferences>
  getWorkspaceShellStatus(): Promise<WindowsWorkspaceShellStatus>
  saveWorkspaceShellPreference(input: {
    mode: 'auto' | 'custom'
    customPath?: string | null
  }): Promise<WindowsWorkspaceShellStatus>
  readExperimentsPreferences?(): Promise<ExperimentsPreferences>
  saveExperimentsPreferencesPatch?(patch: z.infer<typeof experimentsPatchSchema>): Promise<ExperimentsPreferences>
  readCanvasPreferences?(): Promise<CanvasPreferencesResult>
  writeCanvasPreferences?(doc: CanvasWriteInput): Promise<{ exists: true; document: CanvasDocumentV2 }>
  subscribeCanvasUpdates?(listener: (event: CanvasUpdateEvent) => void): () => void
}

const defaultDeps: PreferenceRouteDeps = {
  readQuickChatPreferences: () => readQuickChatPreferences(),
  rememberQuickChatCredential: (agent, credentialSlug) =>
    rememberQuickChatCredential(agent, credentialSlug),
  rememberQuickChatLaunch: (launch) => rememberQuickChatLaunch(launch),
  rememberRecentChatWorkspace: (workspaceId) => rememberRecentChatWorkspace(workspaceId),
  readHarnessPreferences: () => readHarnessPreferences(),
  saveHarnessPreferences: (next) => saveHarnessPreferences(next),
  readAgentRuntimesPreferences: () => readAgentRuntimesPreferences(),
  saveAgentRuntimesPreferences: (next) => saveAgentRuntimesPreferences(next),
  rememberAgentRuntimeUse: (agentId) => rememberAgentRuntimeUse(agentId),
  getWorkspaceShellStatus: () => getWindowsWorkspaceShellStatus(),
  saveWorkspaceShellPreference: (input) => saveWindowsWorkspaceShellPreference(input),
  readExperimentsPreferences: () => readExperimentsPreferences(),
  saveExperimentsPreferencesPatch: (patch) => saveExperimentsPreferencesPatch(patch),
  readCanvasPreferences: () => readCanvasPreferences(),
  writeCanvasPreferences: (doc) => writeCanvasPreferences(doc, undefined, { source: 'ui' }),
  subscribeCanvasUpdates: (listener) => subscribeCanvasUpdates(listener),
}

export function createPreferencesRoutes(
  deps: PreferenceRouteDeps = defaultDeps,
  adapterRegistry: AdapterRegistry = createBuiltinAdapterRegistry(),
  onUpdatePolicyChanged?: () => void,
) {
  const app = new Hono()

  app.get('/updates', async (c) => c.json(await readUpdatePreferences()))
  app.put('/updates', async (c) => {
    const parsed = updatePreferenceSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid_update_preferences' }, 400)
    try {
      const saved = await saveUpdatePreferences(parsed.data)
      onUpdatePolicyChanged?.()
      return c.json(saved)
    }
    catch (error) { return c.json({ error: 'preferences_write_failed', message: String(error) }, 500) }
  })

  app.get('/quick-chat', async (c) => {
    try {
      return c.json(await deps.readQuickChatPreferences())
    } catch (error) {
      return c.json({ error: 'preferences_read_failed', message: String(error) }, 500)
    }
  })

  app.put('/quick-chat', async (c) => {
    const parsed = quickChatPreferenceUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: 'invalid_quick_chat_preference' }, 400)
    }
    const adapter = adapterRegistry.get(parsed.data.agent)
    if (!adapter?.capabilities.aiProvider) {
      return c.json({ error: 'invalid_quick_chat_preference' }, 400)
    }
    try {
      return c.json(await deps.rememberQuickChatCredential(
        parsed.data.agent,
        parsed.data.credentialSlug,
      ))
    } catch (error) {
      return c.json({ error: 'preferences_write_failed', message: String(error) }, 500)
    }
  })

  app.put('/quick-chat/recent-workspace', async (c) => {
    const parsed = recentChatWorkspaceUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: 'invalid_quick_chat_workspace_preference' }, 400)
    }
    try {
      return c.json(await deps.rememberRecentChatWorkspace(parsed.data.workspaceId))
    } catch (error) {
      return c.json({ error: 'preferences_write_failed', message: String(error) }, 500)
    }
  })

  app.put('/quick-chat/recent-launch', async (c) => {
    const parsed = recentQuickChatLaunchUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success || !adapterRegistry.get(parsed.data?.agent ?? '')?.capabilities.aiProvider) {
      return c.json({ error: 'invalid_quick_chat_launch_preference' }, 400)
    }
    try {
      return c.json(await (deps.rememberQuickChatLaunch ?? defaultDeps.rememberQuickChatLaunch!)(parsed.data))
    } catch (error) {
      return c.json({ error: 'preferences_write_failed', message: String(error) }, 500)
    }
  })

  app.get('/harness', async (c) => {
    try {
      return c.json(await (deps.readHarnessPreferences ?? defaultDeps.readHarnessPreferences!)())
    } catch (error) {
      return c.json({ error: 'preferences_read_failed', message: String(error) }, 500)
    }
  })

  app.put('/harness', async (c) => {
    const parsed = harnessPreferenceUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid_harness_preference' }, 400)
    try {
      return c.json(await (deps.saveHarnessPreferences ?? defaultDeps.saveHarnessPreferences!)(parsed.data))
    } catch (error) {
      return c.json({ error: 'preferences_write_failed', message: String(error) }, 500)
    }
  })

  app.get('/agent-runtimes', async (c) => {
    try {
      return c.json(await (deps.readAgentRuntimesPreferences ?? defaultDeps.readAgentRuntimesPreferences!)())
    } catch (error) {
      return c.json({ error: 'preferences_read_failed', message: String(error) }, 500)
    }
  })

  app.put('/agent-runtimes', async (c) => {
    const parsed = agentRuntimesPreferenceUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid_agent_runtime_preference' }, 400)
    const quickAccessIds = normalizeAgentRuntimeQuickAccessIds(parsed.data.quickAccessIds)
    if (quickAccessIds.length !== parsed.data.quickAccessIds.length) {
      return c.json({ error: 'invalid_agent_runtime_preference' }, 400)
    }
    if (parsed.data.customAcpAgents !== undefined) {
      syncCustomAcpAdapters(adapterRegistry, parsed.data.customAcpAgents)
    }
    for (const agentId of quickAccessIds) {
      const adapter = adapterRegistry.get(agentId)
      if (!adapter || !isAgentRuntime(adapter)) {
        return c.json({ error: 'invalid_agent_runtime_preference' }, 400)
      }
    }
    try {
      return c.json(await (deps.saveAgentRuntimesPreferences ?? defaultDeps.saveAgentRuntimesPreferences!)({
        quickAccessIds,
        ...(parsed.data.customAcpAgents !== undefined ? { customAcpAgents: parsed.data.customAcpAgents } : {}),
      }))
    } catch (error) {
      return c.json({ error: 'preferences_write_failed', message: String(error) }, 500)
    }
  })

  app.put('/agent-runtimes/recent', async (c) => {
    const parsed = z.object({
      agentId: z.string().trim().min(1).max(128),
    }).safeParse(await c.req.json().catch(() => null))
    const adapter = parsed.success ? adapterRegistry.get(parsed.data.agentId) : null
    if (!parsed.success || !adapter || !isAgentRuntime(adapter)) {
      return c.json({ error: 'invalid_agent_runtime_preference' }, 400)
    }
    try {
      return c.json(await (deps.rememberAgentRuntimeUse ?? defaultDeps.rememberAgentRuntimeUse!)(
        parsed.data.agentId,
      ))
    } catch (error) {
      return c.json({ error: 'preferences_write_failed', message: String(error) }, 500)
    }
  })

  app.get('/workspace-shell', async (c) => {
    try {
      return c.json(await deps.getWorkspaceShellStatus())
    } catch (error) {
      return c.json({ error: 'workspace_shell_read_failed', message: String(error) }, 500)
    }
  })

  app.put('/workspace-shell', async (c) => {
    const parsed = workspaceShellPreferenceUpdateSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'invalid_workspace_shell_preference' }, 400)
    try {
      const status = await deps.saveWorkspaceShellPreference(parsed.data)
      if (!status.supported) return c.json({ error: 'unsupported_platform' }, 400)
      return c.json(status)
    } catch (error) {
      if (error instanceof InvalidWindowsWorkspaceShellPathError) {
        return c.json({ error: 'invalid_workspace_shell_path', message: error.message }, 400)
      }
      return c.json({ error: 'workspace_shell_write_failed', message: String(error) }, 500)
    }
  })

  app.get('/experiments', async (c) => {
    try {
      return c.json(await (deps.readExperimentsPreferences ?? defaultDeps.readExperimentsPreferences!)())
    } catch (error) {
      return c.json({ error: 'experiments_read_failed', message: String(error) }, 500)
    }
  })

  app.put('/experiments', async (c) => {
    const parsed = experimentsPatchSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: 'invalid_experiments_preferences' }, 400)
    }
    try {
      return c.json(await (deps.saveExperimentsPreferencesPatch ?? defaultDeps.saveExperimentsPreferencesPatch!)(parsed.data))
    } catch (error) {
      return c.json({ error: 'experiments_write_failed', message: String(error) }, 500)
    }
  })

  app.get('/canvases', async (c) => {
    try {
      return c.json(await (deps.readCanvasPreferences ?? defaultDeps.readCanvasPreferences!)())
    } catch (error) {
      return c.json({ error: 'canvases_read_failed', message: String(error) }, 500)
    }
  })

  app.put('/canvases', async (c) => {
    const parsed = canvasWritePayloadSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json({ error: 'invalid_canvas_preferences' }, 400)
    }
    try {
      return c.json(await (deps.writeCanvasPreferences ?? defaultDeps.writeCanvasPreferences!)(parsed.data))
    } catch (error) {
      return c.json({ error: 'canvases_write_failed', message: String(error) }, 500)
    }
  })

  app.get('/canvases/stream', (c) => {
    // Electron child IPC buffers whole responses via arrayBuffer(); avoid infinite streams on IPC transport.
    if (process.env['OPENALICE_WEB_TRANSPORT'] === 'ipc') {
      return c.body(null, 204)
    }
    const subscribe = deps.subscribeCanvasUpdates ?? defaultDeps.subscribeCanvasUpdates!
    return streamSSE(c, async (stream) => {
      let closed = false
      const unsub = subscribe((event) => {
        if (closed) return
        void stream
          .writeSSE({
            event: 'canvas-update',
            id: String(event.revision),
            data: JSON.stringify({
              revision: event.revision,
              activePageId: event.activePageId,
              updatedAt: event.updatedAt,
              source: event.source,
              viewportCommand: event.viewportCommand,
            }),
          })
          .catch(() => {})
      })

      const keepAlive = setInterval(() => {
        if (closed) return
        void stream.writeSSE({ event: 'ping', data: '' }).catch(() => {})
      }, 25_000)

      await stream
        .writeSSE({
          event: 'canvas-ready',
          data: JSON.stringify({ ok: true }),
        })
        .catch(() => {})

      await new Promise<void>((resolveWait) => {
        stream.onAbort(() => {
          closed = true
          clearInterval(keepAlive)
          unsub()
          resolveWait()
        })
      })
    })
  })

  return app
}
