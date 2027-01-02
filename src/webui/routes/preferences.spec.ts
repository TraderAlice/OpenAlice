import { describe, expect, it, vi } from 'vitest'

import { createPreferencesRoutes } from './preferences.js'
import { createStarterCanvasDocumentV2 } from '../../domain/canvas/scene-graph.js'
import type { CanvasUpdateEvent } from '../../core/canvas-preferences.js'
import { AdapterRegistry, emptyAgentSessionRuntime, type CliAdapter } from '../../workspaces/cli-adapter.js'

const unusedShellStatus = vi.fn(async () => ({ supported: false as const }))
const unusedShellSave = vi.fn(async () => ({ supported: false as const }))
const unusedRecentWorkspace = vi.fn(async () => ({
  lastCredentialByAgent: {},
  recentChatWorkspaceId: null,
}))

describe('preferences routes', () => {
  it('reads the non-sensitive quick-chat preference map', async () => {
    const read = vi.fn(async () => ({
      lastCredentialByAgent: { pi: 'minimax-1' },
      recentChatWorkspaceId: 'chat-calm-river',
    }))
    const app = createPreferencesRoutes({
      readQuickChatPreferences: read,
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })

    const response = await app.request('/quick-chat')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      lastCredentialByAgent: { pi: 'minimax-1' },
      recentChatWorkspaceId: 'chat-calm-river',
    })
    expect(read).toHaveBeenCalledOnce()
  })

  it('persists an explicit provider override for a native-login runtime', async () => {
    const remember = vi.fn(async (agent: string, credentialSlug: string | null) => ({
      lastCredentialByAgent: { [agent]: credentialSlug! },
      recentChatWorkspaceId: null,
    }))
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: remember,
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })

    const response = await app.request('/quick-chat', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agent: 'omp', credentialSlug: 'minimax-1' }),
    })
    expect(response.status).toBe(200)
    expect(remember).toHaveBeenCalledWith('omp', 'minimax-1')
  })

  it('persists the complete recent launch tuple for Quick Start', async () => {
    const remember = vi.fn(async (launch) => ({
      lastCredentialByAgent: { omp: launch.credentialSlug! },
      recentChatWorkspaceId: null,
      recentLaunch: launch,
    }))
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberQuickChatLaunch: remember,
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })
    const legacyLaunch = {
      agent: 'omp',
      credentialSlug: 'deepseek-1',
      model: 'deepseek-v4-flash',
      reasoningEffort: 'high',
    }
    const normalizedLaunch = { ...legacyLaunch, accessMode: 'vault' }

    const response = await app.request('/quick-chat/recent-launch', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(legacyLaunch),
    })

    expect(response.status).toBe(200)
    expect(remember).toHaveBeenCalledWith(normalizedLaunch)
    expect(await response.json()).toMatchObject({ recentLaunch: normalizedLaunch })
  })

  it('accepts a future workspace-required adapter without changing the route schema', async () => {
    const futureAdapter: CliAdapter = {
      id: 'future',
      displayName: 'Future Runtime',
      sessionRuntime: emptyAgentSessionRuntime,
      capabilities: {
        parallelPerCwd: true,
        resumeLast: false,
        resumeById: false,
        transcriptDiscovery: 'none',
        aiProvider: {
          credentialSource: 'workspace-required',
          wirePreference: ['openai-chat'],
        },
      },
      composeCommand: (base) => base,
    }
    const registry = new AdapterRegistry()
    registry.register(futureAdapter, { default: true })
    const remember = vi.fn(async (agent: string, credentialSlug: string | null) => ({
      lastCredentialByAgent: { [agent]: credentialSlug! },
      recentChatWorkspaceId: null,
    }))
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: remember,
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    }, registry)

    const response = await app.request('/quick-chat', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agent: 'future', credentialSlug: 'future-1' }),
    })

    expect(response.status).toBe(200)
    expect(remember).toHaveBeenCalledWith('future', 'future-1')
  })

  it('accepts native-login runtimes but rejects runtimes without provider support and empty slugs', async () => {
    const remember = vi.fn()
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: remember,
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })

    const accepted = await app.request('/quick-chat', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agent: 'codex', credentialSlug: 'openai-1' }),
    })
    expect(accepted.status).toBe(200)

    for (const body of [
      { agent: 'shell', credentialSlug: 'openai-1' },
      { agent: 'pi', credentialSlug: '' },
    ]) {
      const response = await app.request('/quick-chat', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(400)
    }
    expect(remember).toHaveBeenCalledOnce()
  })

  it('persists and clears the recent chat workspace id', async () => {
    const remember = vi.fn(async (workspaceId: string | null) => ({
      lastCredentialByAgent: {},
      recentChatWorkspaceId: workspaceId,
    }))
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: remember,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })

    for (const workspaceId of ['chat-calm-river', null]) {
      const response = await app.request('/quick-chat/recent-workspace', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId }),
      })
      expect(response.status).toBe(200)
    }
    expect(remember).toHaveBeenNthCalledWith(1, 'chat-calm-river')
    expect(remember).toHaveBeenNthCalledWith(2, null)
  })

  it('reads and updates the Windows workspace shell preference', async () => {
    const status = {
      supported: true as const,
      mode: 'auto' as const,
      customPath: null,
      resolvedPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
      source: 'git-for-windows' as const,
      valid: true,
      message: null,
    }
    const read = vi.fn(async () => status)
    const save = vi.fn(async () => ({
      ...status,
      mode: 'custom' as const,
      customPath: 'D:\\Git\\bin\\bash.exe',
      resolvedPath: 'D:\\Git\\bin\\bash.exe',
      source: 'custom' as const,
    }))
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: read,
      saveWorkspaceShellPreference: save,
    })

    expect(await (await app.request('/workspace-shell')).json()).toEqual(status)
    const response = await app.request('/workspace-shell', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'custom', customPath: 'D:\\Git\\bin\\bash.exe' }),
    })
    expect(response.status).toBe(200)
    expect(save).toHaveBeenCalledWith({ mode: 'custom', customPath: 'D:\\Git\\bin\\bash.exe' })
  })

  it('rejects malformed workspace shell preferences', async () => {
    const save = vi.fn()
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: save,
    })
    const response = await app.request('/workspace-shell', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'custom', customPath: '' }),
    })
    expect(response.status).toBe(400)
    expect(save).not.toHaveBeenCalled()
  })

  it('reads and persists harness roster visibility', async () => {
    const read = vi.fn(async () => ({
      showHeadlessBornSessions: false,
      showIssueAttachedSessions: false,
      showUnverifiedHarnessReleases: false,
    }))
    const save = vi.fn(async (next: {
      showHeadlessBornSessions: boolean
      showIssueAttachedSessions: boolean
      showUnverifiedHarnessReleases: boolean
    }) => next)
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      readHarnessPreferences: read,
      saveHarnessPreferences: save,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })

    expect(await (await app.request('/harness')).json()).toEqual({
      showHeadlessBornSessions: false,
      showIssueAttachedSessions: false,
      showUnverifiedHarnessReleases: false,
    })
    const response = await app.request('/harness', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        showHeadlessBornSessions: true,
        showIssueAttachedSessions: true,
        showUnverifiedHarnessReleases: false,
      }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      showHeadlessBornSessions: true,
      showIssueAttachedSessions: true,
      showUnverifiedHarnessReleases: false,
    })
    expect(save).toHaveBeenCalledWith({
      showHeadlessBornSessions: true,
      showIssueAttachedSessions: true,
      showUnverifiedHarnessReleases: false,
    })
  })

  it('reads and persists an ordered agent-runtime quick-access list', async () => {
    const read = vi.fn(async () => ({ quickAccessIds: ['omp', 'codex'], recentAgentIds: ['agy'] }))
    const save = vi.fn(async (next: { quickAccessIds: readonly string[] }) => ({
      quickAccessIds: [...next.quickAccessIds],
      recentAgentIds: ['agy'],
    }))
    const rememberUse = vi.fn(async (agentId: string) => ({
      quickAccessIds: ['agy', 'opencode', 'omp'],
      recentAgentIds: [agentId, 'agy'],
    }))
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      readAgentRuntimesPreferences: read,
      saveAgentRuntimesPreferences: save,
      rememberAgentRuntimeUse: rememberUse,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })

    expect(await (await app.request('/agent-runtimes')).json()).toEqual({
      quickAccessIds: ['omp', 'codex'],
      recentAgentIds: ['agy'],
    })
    const response = await app.request('/agent-runtimes', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quickAccessIds: ['agy', 'opencode', 'omp'] }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      quickAccessIds: ['agy', 'opencode', 'omp'],
      recentAgentIds: ['agy'],
    })
    expect(save).toHaveBeenCalledWith({ quickAccessIds: ['agy', 'opencode', 'omp'] })

    const recentResponse = await app.request('/agent-runtimes/recent', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'claude' }),
    })
    expect(recentResponse.status).toBe(200)
    expect(await recentResponse.json()).toEqual({
      quickAccessIds: ['agy', 'opencode', 'omp'],
      recentAgentIds: ['claude', 'agy'],
    })
    expect(rememberUse).toHaveBeenCalledWith('claude')
  })

  it('rejects unknown, utility, duplicate, or oversized runtime quick-access lists', async () => {
    const save = vi.fn()
    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      saveAgentRuntimesPreferences: save,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
    })

    for (const quickAccessIds of [
      ['shell'],
      ['ghost'],
      ['omp', 'omp'],
      ['omp', 'codex', 'opencode', 'agy', 'claude'],
      [''],
    ]) {
      const response = await app.request('/agent-runtimes', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ quickAccessIds }),
      })
      expect(response.status).toBe(400)
    }
    expect(save).not.toHaveBeenCalled()
  })

  it('reads and persists project-scoped Trading Canvas v2 documents and migrates legacy v1 inputs', async () => {
    const v2Doc = createStarterCanvasDocumentV2()
    const readCanvases = vi
      .fn()
      .mockResolvedValueOnce({ exists: false as const, document: null })
      .mockResolvedValueOnce({ exists: true as const, document: v2Doc })
    const writeCanvases = vi.fn(async (doc) => ({
      exists: true as const,
      document: doc,
    }))

    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
      readCanvasPreferences: readCanvases,
      writeCanvasPreferences: writeCanvases,
    })

    const initialGet = await app.request('/canvases')
    expect(initialGet.status).toBe(200)
    expect(await initialGet.json()).toEqual({ exists: false, document: null })

    // Direct v2 write
    const putV2Res = await app.request('/canvases', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(v2Doc),
    })
    expect(putV2Res.status).toBe(200)
    const putV2Json = await putV2Res.json()
    expect(putV2Json.exists).toBe(true)
    expect(putV2Json.document.schemaVersion).toBe(2)
    expect(writeCanvases).toHaveBeenCalledTimes(1)

    // Legacy v1 input migrates cleanly to v2
    const legacyV1 = {
      version: 1 as const,
      activePageId: 'desk-1',
      pages: [
        {
          id: 'desk-1',
          name: 'Main Trading Desk',
          viewport: { x: 0, y: 0, zoom: 0.88 },
          nodes: [{ id: 'kline-1', kind: 'kline', symbol: 'NVDA', x: 60, y: 90, w: 470, h: 290 }],
        },
      ],
      updatedAt: '2026-12-26T13:30:00.000Z',
    }
    const putLegacyRes = await app.request('/canvases', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(legacyV1),
    })
    expect(putLegacyRes.status).toBe(200)
    const putLegacyJson = await putLegacyRes.json()
    expect(putLegacyJson.document.schemaVersion).toBe(2)
    expect(putLegacyJson.document.children[0].children[0]).toMatchObject({
      id: 'kline-1',
      type: 'INSTANCE',
      componentKey: 'market.kline',
    })
    expect(writeCanvases).toHaveBeenCalledTimes(2)

    // Invalid payload rejected with 400
    const badPut = await app.request('/canvases', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: 2, type: 'DOCUMENT', activePageId: 'desk-1', children: [] }),
    })
    expect(badPut.status).toBe(400)
    expect(writeCanvases).toHaveBeenCalledTimes(2)
  })

  it('streams canvas-ready and canvas-update events over GET /canvases/stream SSE and cleans up on abort', async () => {
    const state: { listener: ((ev: CanvasUpdateEvent) => void) | null } = { listener: null }
    const unsubSpy = vi.fn(() => {
      state.listener = null
    })
    const subscribe = vi.fn((listener: (ev: CanvasUpdateEvent) => void) => {
      state.listener = listener
      return unsubSpy
    })

    const app = createPreferencesRoutes({
      readQuickChatPreferences: vi.fn(),
      rememberQuickChatCredential: vi.fn(),
      rememberRecentChatWorkspace: unusedRecentWorkspace,
      getWorkspaceShellStatus: unusedShellStatus,
      saveWorkspaceShellPreference: unusedShellSave,
      subscribeCanvasUpdates: subscribe,
    })

    const abortController = new AbortController()
    const response = await app.request('/canvases/stream', {
      signal: abortController.signal,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    expect(subscribe).toHaveBeenCalledOnce()

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let accumulated = ''

    const readUntil = async (needle: string) => {
      while (!accumulated.includes(needle)) {
        const { value, done } = await reader.read()
        if (done) break
        accumulated += decoder.decode(value, { stream: true })
      }
    }

    await readUntil('event: canvas-ready')
    expect(accumulated).toContain('event: canvas-ready')
    expect(accumulated).toContain('{"ok":true}')

    const updatePayload: CanvasUpdateEvent = {
      revision: 7,
      activePageId: 'page-main-desk',
      updatedAt: '2026-12-27T04:45:00.000Z',
      source: 'agent',
      viewportCommand: {
        id: 'vp-cmd-1',
        type: 'SCROLL_AND_ZOOM_INTO_VIEW',
        pageId: 'page-main-desk',
        nodeIds: ['kline-main-1'],
        issuedAt: '2026-12-27T04:45:00.000Z',
      },
    }
    state.listener?.(updatePayload)

    await readUntil('event: canvas-update')
    expect(accumulated).toContain('event: canvas-update')
    expect(accumulated).toContain('id: 7')
    expect(accumulated).toContain('"source":"agent"')
    expect(accumulated).toContain('"SCROLL_AND_ZOOM_INTO_VIEW"')

    abortController.abort()
    await reader.cancel().catch(() => undefined)
    // Allow stream.onAbort microtask to settle
    await new Promise((r) => setTimeout(r, 15))
    expect(unsubSpy).toHaveBeenCalledOnce()
  })
})
