import { createHash } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import type { Credential } from '@/core/config.js'

import {
  emptyAgentSessionRuntime,
  type CliAdapter,
  type ResolvedSessionRuntimeBinding,
  type WorkspaceAiCred,
} from './cli-adapter.js'
import { BUILTIN_ACP_ADAPTERS } from './adapters/index.js'
import { ompAdapter } from './adapters/omp.js'
import {
  mergeSessionRuntimeSelection,
  createNativeSessionRuntimeBinding,
  createSessionRuntimeBinding,
  resolveSessionRuntimeBinding,
} from './session-runtime-binding.js'

const byId = Object.fromEntries(BUILTIN_ACP_ADAPTERS.map((a) => [a.id, a]))
const claudeAdapter = byId['claude']!
const codexAdapter = byId['codex']!
const cursorAdapter = byId['cursor']!
const agyAdapter = byId['agy']!
const opencodeAdapter = byId['opencode']!

const openai: Credential = {
  vendor: 'openai',
  authType: 'api-key',
  apiKey: 'sk-session-secret',
  wires: { 'openai-responses': 'https://api.openai.test/v1' },
  lastModel: 'gpt-5.6-terra',
}

function fakeAdapter(readAiConfig: () => Promise<WorkspaceAiCred | null>): CliAdapter {
  return {
    id: 'fake',
    displayName: 'Fake',
    capabilities: {
      parallelPerCwd: true,
      resumeLast: false,
      resumeById: true,
      transcriptDiscovery: 'none',
      aiProvider: {
        credentialSource: 'runtime-or-workspace',
        wirePreference: ['openai-responses'],
      },
    },
    sessionRuntime: emptyAgentSessionRuntime,
    composeCommand: (base) => base,
    readAiConfig,
  }
}

describe('durable Session runtime binding', () => {
  it('represents native credentials as an explicit optional binding with independent model and effort', () => {
    const readAiConfig = vi.fn(async (): Promise<WorkspaceAiCred> => ({
      apiKey: 'workspace-secret-that-must-not-be-read',
      model: 'workspace-model',
      wireShape: 'openai-responses',
    }))
    const adapter = fakeAdapter(readAiConfig)

    expect(
      createNativeSessionRuntimeBinding({
        adapter,
        selection: { model: 'native-model-override', reasoningEffort: 'low' },
      }),
    ).toEqual({
      binding: {
        version: 1,
        credential: { source: 'native' },
        model: 'native-model-override',
        reasoningEffort: 'low',
      },
      ai: {
        model: 'native-model-override',
        reasoningEffort: 'low',
      },
    })
    expect(readAiConfig).not.toHaveBeenCalled()
  })

  it('explicit native access bypasses an existing Workspace provider', async () => {
    const readAiConfig = vi.fn(async (): Promise<WorkspaceAiCred> => ({
      apiKey: 'workspace-secret-that-must-not-be-read',
      model: 'workspace-model',
      wireShape: 'openai-responses',
    }))
    const adapter = fakeAdapter(readAiConfig)

    await expect(
      createSessionRuntimeBinding({
        adapter,
        cwd: '/workspace',
        selection: {
          credentialSource: 'native',
          model: 'native-model',
          reasoningEffort: 'high',
        },
        credentials: { 'openai-1': openai },
      }),
    ).resolves.toEqual({
      binding: {
        version: 1,
        credential: { source: 'native' },
        model: 'native-model',
        reasoningEffort: 'high',
      },
      ai: { model: 'native-model', reasoningEffort: 'high' },
    })
    expect(readAiConfig).not.toHaveBeenCalled()
  })

  it('rejects a conflicting native and vault credential selection', async () => {
    await expect(
      createSessionRuntimeBinding({
        adapter: fakeAdapter(vi.fn(async () => null)),
        cwd: '/workspace',
        selection: { credentialSource: 'native', credentialSlug: 'openai-1' },
        credentials: { 'openai-1': openai },
      }),
    ).rejects.toMatchObject({ code: 'credential_selection_conflict' })
  })

  it('persists a vault reference and resolved model without persisting its key', async () => {
    const resolved = await createSessionRuntimeBinding({
      adapter: codexAdapter,
      cwd: '/workspace',
      selection: { credentialSlug: 'openai-1', reasoningEffort: 'high' },
      credentials: { 'openai-1': openai },
    })

    expect(resolved.binding).toEqual({
      version: 1,
      credential: {
        source: 'vault',
        credentialSlug: 'openai-1',
        wireShape: 'openai-responses',
      },
      model: 'gpt-5.6-terra',
      reasoningEffort: 'high',
    })
    expect(JSON.stringify(resolved.binding)).not.toContain('sk-session-secret')
    expect(resolved.ai?.apiKey).toBe('sk-session-secret')

    const resumed = await resolveSessionRuntimeBinding({
      adapter: codexAdapter,
      cwd: '/workspace',
      binding: resolved.binding,
      credentials: { 'openai-1': { ...openai, apiKey: 'rotated-key' } },
    })
    expect(resumed.binding).toEqual(resolved.binding)
    expect(resumed.ai?.apiKey).toBe('rotated-key')
  })

  it('persists a Cursor provider credential without a synthetic wire shape', async () => {
    const credential: Credential = {
      vendor: 'cursor',
      authType: 'api-key',
      apiKey: 'cursor-dashboard-key',
      baseUrl: 'https://api.cursor.example',
      lastModel: 'cursor-grok-4.6-high-fast',
    }
    const resolved = await createSessionRuntimeBinding({
      adapter: cursorAdapter,
      cwd: '/workspace',
      selection: { credentialSlug: 'cursor-1' },
      credentials: { 'cursor-1': credential },
    })

    expect(resolved.binding).toEqual({
      version: 1,
      credential: { source: 'vault', credentialSlug: 'cursor-1' },
      model: 'cursor-grok-4.6-high-fast',
    })
    expect(JSON.stringify(resolved.binding)).not.toContain('cursor-dashboard-key')
    expect(resolved.ai).toMatchObject({
      apiKey: 'cursor-dashboard-key',
      baseUrl: 'https://api.cursor.example',
      model: 'cursor-grok-4.6-high-fast',
    })
    expect(resolved.ai).not.toHaveProperty('wireShape')
  })

  it('still refuses to silently resume a persisted legacy Workspace provider after replacement', async () => {
    const original: WorkspaceAiCred = {
      baseUrl: 'https://gateway.test/v1',
      apiKey: 'first-key',
      wireShape: 'openai-responses',
      model: 'private-model',
    }
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          baseUrl: original.baseUrl,
          apiKey: original.apiKey,
          wireShape: original.wireShape,
          authMode: null,
        }),
      )
      .digest('hex')
    const read = vi.fn(async (): Promise<WorkspaceAiCred> => original)
    const adapter = fakeAdapter(read)

    read.mockResolvedValue({
      baseUrl: 'https://gateway.test/v1',
      apiKey: 'replacement-key',
      wireShape: 'openai-responses',
      model: 'private-model',
    })
    await expect(
      resolveSessionRuntimeBinding({
        adapter,
        cwd: '/workspace',
        binding: {
          version: 1,
          credential: { source: 'workspace', fingerprint },
          model: original.model ?? undefined,
        },
        credentials: {},
      }),
    ).rejects.toMatchObject({
      code: 'workspace_binding_changed',
    })
  })
})

describe('built-in Agent Session runtime projection (in-memory omp + env-only ACP)', () => {
  const runtime: ResolvedSessionRuntimeBinding = {
    binding: {
      version: 1,
      credential: {
        source: 'vault',
        credentialSlug: 'provider-1',
        wireShape: 'anthropic',
      },
      model: 'session-model',
      reasoningEffort: 'high',
    },
    ai: {
      baseUrl: 'https://provider.test',
      apiKey: 'must-not-enter-argv',
      wireShape: 'anthropic',
      authMode: 'bearer',
      model: 'session-model',
      reasoning: true,
      reasoningEffort: 'high',
    },
  }
  const ctx = {
    cwd: '/workspace',
    env: { AQ_LAUNCHER_REPO_ROOT: '/openalice' },
  }

  it.each([ompAdapter, claudeAdapter, codexAdapter, cursorAdapter, agyAdapter, opencodeAdapter])(
    '$id never leaks API keys into argv',
    (adapter) => {
      const projected = adapter.sessionRuntime!.project(ctx, runtime)
      const interactive = adapter.composeCommand([adapter.id], {
        ...ctx,
        env: { ...ctx.env, ...projected.env },
        sessionRuntime: projected,
      })
      const headless = adapter.composeHeadlessCommand!(
        [adapter.id],
        {
          ...ctx,
          env: { ...ctx.env, ...projected.env },
          sessionRuntime: projected,
        },
        'work',
      )
      expect(
        [
          ...projected.interactiveArgs,
          ...projected.headlessArgs,
          ...(projected.webArgs ?? []),
          ...interactive,
          ...headless,
        ].join(' '),
      ).not.toContain('must-not-enter-argv')
    },
  )

  it('projects full in-memory provider extension on omp and env-only API keys on ACP presets', () => {
    const ompProj = ompAdapter.sessionRuntime!.project(ctx, runtime)
    expect(ompProj.env['OPENALICE_PI_SESSION_PROVIDER']).toContain('must-not-enter-argv')
    expect(ompProj.interactiveArgs).toEqual([
      '--extension',
      expect.stringMatching(/pi-session-provider\.ts$/),
      '--model',
      'openalice-session/session-model',
      '--thinking',
      'high',
    ])

    const claudeProj = claudeAdapter.sessionRuntime!.project(ctx, runtime)
    expect(claudeProj.env).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: 'must-not-enter-argv',
      ANTHROPIC_BASE_URL: 'https://provider.test',
    })
  })
})

describe('Session follow-up selection', () => {
  const binding = {
    version: 1 as const,
    credential: { source: 'vault' as const, credentialSlug: 'a' },
    model: 'model-a',
    reasoningEffort: 'medium' as const,
  }
  it('retains the Session selection on partial edits', () => {
    expect(mergeSessionRuntimeSelection(binding, { reasoningEffort: 'high' })).toEqual({
      credentialSlug: 'a',
      model: 'model-a',
      reasoningEffort: 'high',
    })
  })
  it('does not transfer the old model to a different credential', () => {
    expect(mergeSessionRuntimeSelection(binding, { credentialSlug: 'b' })).toEqual({ credentialSlug: 'b' })
    expect(mergeSessionRuntimeSelection(binding, { credentialSource: 'native' })).toEqual({ credentialSource: 'native' })
  })
  it('clears the persisted model when "default" is requested', async () => {
    expect(mergeSessionRuntimeSelection(binding, { model: 'default' })).toEqual({
      credentialSlug: 'a',
      reasoningEffort: 'medium',
    })
  })
})

it('projects provider-resolved capabilities into omp launch and resume without injecting a default effort', async () => {
  const { AIProvider } = await import('../ai-providers/provider.js')
  const resolve = vi.spyOn(AIProvider.prototype, 'resolveModel').mockReturnValue({
    id: 'private-model',
    label: 'Private',
    semantics: {
      contextWindow: 12345,
      reasoning: { supported: true, efforts: ['low', 'high'], defaultEffort: 'high' },
    },
  })
  try {
    const credential: Credential = {
      ...openai,
      vendor: 'custom',
      lastModel: 'private-model',
      wires: { 'openai-chat': 'https://private.test/v1' },
    }
    const resolved = await createSessionRuntimeBinding({
      adapter: ompAdapter,
      cwd: '/workspace',
      selection: { credentialSlug: 'private' },
      credentials: { private: credential },
    })
    expect(resolved.ai).toMatchObject({ model: 'private-model', contextWindow: 12345, reasoning: true })
    expect(resolved.ai).not.toHaveProperty('reasoningEffort')
    const resumed = await resolveSessionRuntimeBinding({
      adapter: ompAdapter,
      cwd: '/workspace',
      binding: { ...resolved.binding, reasoningEffort: 'low' },
      credentials: { private: credential },
    })
    expect(resumed.ai).toMatchObject({ reasoning: true, reasoningEffort: 'low', contextWindow: 12345 })
    expect(resolve).toHaveBeenCalledWith('private-model')
  } finally {
    resolve.mockRestore()
  }
})
