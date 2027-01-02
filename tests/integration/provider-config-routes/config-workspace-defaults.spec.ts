import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProviderModelCatalogStore } from '../../../src/ai-providers/model-catalog.js'
/**
 * config routes — GET/PUT /workspace-credential-defaults (the per-agent
 * "inject my usual key on every new workspace" setting).
 *
 * Mocks core/config.js read/write with an in-memory store so we don't touch the
 * real data/ dir; the real `compatibleCredentials` wire funnel is exercised so
 * the GET's per-agent options reflect actual wire compatibility.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { Credential, WorkspaceCredentialDefault } from '../../../src/core/config.js'

let credStore: Record<string, Credential> = {}
let defaultsStore: Record<string, WorkspaceCredentialDefault> = {}
let defaultAgentStore: string | null = null
let issueDefaultAgentStore: string | null = null

const { probeByWireShapeMock } = vi.hoisted(() => ({
  probeByWireShapeMock: vi.fn(async () => ({ text: 'real probe' })),
}))

vi.mock('../../../src/core/config.js', async () => {
  const actual = await vi.importActual<typeof import('../../../src/core/config.js')>('../../../src/core/config.js')
  return {
    ...actual,
    readCredentials: vi.fn(async () => ({ ...credStore })),
    readWorkspaceCredentialDefaults: vi.fn(async () => ({ ...defaultsStore })),
    readWorkspaceDefaultAgent: vi.fn(async () => defaultAgentStore),
    readIssueDefaultAgent: vi.fn(async () => issueDefaultAgentStore),
    writeWorkspaceCreationDefaults: vi.fn(async (
      next: Record<string, WorkspaceCredentialDefault>,
    ) => {
      // Mirror the real writer: drop empty slugs.
      const cleaned: Record<string, WorkspaceCredentialDefault> = {}
      for (const [k, v] of Object.entries(next)) if (v.credentialSlug) cleaned[k] = v
      defaultsStore = cleaned
    }),
    writeWorkspaceDefaultAgent: vi.fn(async (agent: string | null) => {
      defaultAgentStore = agent
    }),
    writeIssueDefaultAgent: vi.fn(async (agent: string | null) => {
      issueDefaultAgentStore = agent
    }),
    addCredential: vi.fn(async (credential: Credential) => {
      const slug = `${credential.vendor}-${Object.keys(credStore).length + 1}`
      credStore[slug] = credential
      return slug
    }),
    resolveCredential: vi.fn(async (slug: string) => {
      const cred = credStore[slug]
      if (!cred) throw new Error(`Unknown credential: "${slug}"`)
      return cred
    }),
    writeCredential: vi.fn(async (slug: string, credential: Credential) => {
      credStore[slug] = credential
    }),
  }
})

vi.mock('../../../src/workspaces/agent-probe.js', () => ({
  probeByWireShape: probeByWireShapeMock,
}))

import { createConfigRoutes } from '../../../src/webui/routes/config.js'

async function req(routes: ReturnType<typeof createConfigRoutes>, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const res = await routes.request(path, init)
  const json = await res.json().catch(() => null)
  return { status: res.status, body: json as Record<string, unknown> | null }
}

beforeEach(() => {
  delete process.env.OPENALICE_ONBOARDING_TEST
  delete process.env.OPENALICE_CREDENTIAL_TEST_MODE
  probeByWireShapeMock.mockClear()
  probeByWireShapeMock.mockResolvedValue({ text: 'real probe' })
  credStore = {
    'anthropic-1': { vendor: 'anthropic', authType: 'api-key', apiKey: 'sk-ant', wires: { anthropic: '' } },
    'openai-1': { vendor: 'openai', authType: 'api-key', apiKey: 'sk-oa', wires: { 'openai-responses': '', 'openai-chat': '' } },
    'chat-1': { vendor: 'custom', authType: 'api-key', apiKey: 'k', wires: { 'openai-chat': 'https://gw/v1' } },
    'cursor-1': { vendor: 'cursor', authType: 'api-key', apiKey: 'cursor-key', lastModel: 'auto' },
  }
  defaultsStore = {}
  defaultAgentStore = null
  issueDefaultAgentStore = null
})

describe('generic config sections', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('discovers saved credential models on its compatible wire and rejects unknown accounts and protocols', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ data: [{ id: 'account-model' }] }))
    vi.stubGlobal('fetch', fetcher)
    const directory = await mkdtemp(join(tmpdir(), 'catalog-route-'))
    const routes = createConfigRoutes({ modelCatalog: new ProviderModelCatalogStore({ directory }) })
    const response = await req(routes, 'POST', '/credentials/chat-1/models?agent=omp')
    expect(response).toMatchObject({
      status: 200, body: { models: [{ id: 'account-model', label: 'account-model' }], source: 'snapshot', refreshing: false, error: null },
    })
    expect((await req(routes, 'GET', '/credentials/chat-1/models?agent=omp')).body).toEqual(response.body)
    await rm(directory, { recursive: true, force: true })
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://gw/v1/models')
    expect(fetcher.mock.calls[0]![1].headers).toEqual({ Authorization: 'Bearer k' })
    expect((await req(routes, 'GET', '/credentials/missing/models')).status).toBe(404)
    expect((await req(routes, 'GET', '/credentials/chat-1/models?agent=invalid')).status).toBe(400)
    expect((await req(routes, 'POST', '/credentials/models', { wireShape: 'invalid', apiKey: 'secret' })).status).toBe(400)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('uses provider defaults for unsupported saved and draft discovery without network requests', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    credStore['glm-1'] = { vendor: 'glm', authType: 'api-key', apiKey: 'fixture', wires: { 'openai-chat': 'https://example.test/v1' } }
    const routes = createConfigRoutes()
    for (const method of ['GET', 'POST'] as const) {
      const result = await req(routes, method, '/credentials/glm-1/models?agent=omp')
      expect(result).toMatchObject({ status: 200, body: { discoverySupported: false, refreshing: false, source: 'bundled', error: null } })
      expect(result.body!.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: expect.any(String) })]))
    }
    const draft = await req(routes, 'POST', '/credentials/models', { vendor: 'glm', wireShape: 'openai-chat', apiKey: 'fixture' })
    expect(draft).toMatchObject({ status: 200, body: { discoverySupported: false } })
    expect(draft.body!.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: expect.any(String) })]))
    expect((await req(routes, 'GET', '/credentials/cursor-1/models')).body).toMatchObject({ discoverySupported: false })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('uses the provider directory for drafts even when the form primary wire is Anthropic', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ data: [{ id: 'private' }] }))
    vi.stubGlobal('fetch', fetcher)
    const result = await req(createConfigRoutes(), 'POST', '/credentials/models', {
      vendor: 'minimax', wireShape: 'anthropic', apiKey: 'fixture', baseUrl: 'https://example.test/anthropic',
      wires: { anthropic: 'https://example.test/anthropic', 'openai-chat': 'https://example.test/v1' },
    })
    expect(result).toMatchObject({ status: 200, body: { discoverySupported: true, models: [{ id: 'private', label: 'private' }] } })
    expect(String(fetcher.mock.calls[0]![0])).toBe('https://example.test/v1/models')
  })

  it('rejects the retired global compaction policy', async () => {
    const routes = createConfigRoutes()
    const { status, body } = await req(routes, 'PUT', '/compaction', {
      maxContextTokens: 200_000,
      maxOutputTokens: 20_000,
    })

    expect(status).toBe(400)
    expect(body!.error).toContain('Invalid section "compaction"')
  })
})

describe('GET /workspace-credential-defaults', () => {
  it('returns current defaults + per-agent compatible slugs (wire funnel)', async () => {
    const routes = createConfigRoutes()
    defaultsStore = { opencode: { credentialSlug: 'openai-1', model: 'gpt-5.5' } }

    const { status, body } = await req(routes, 'GET', '/workspace-credential-defaults')
    expect(status).toBe(200)
    expect(body!.defaults).toEqual({ opencode: { credentialSlug: 'openai-1', model: 'gpt-5.5' } })
    expect(body).not.toHaveProperty('contextWindow')

    const compat = body!.compatibleByAgent as Record<string, string[]>
    // claude speaks anthropic only.
    expect(compat.claude).toEqual(['anthropic-1'])
    // codex is Responses-only → only the openai key qualifies (chat-only excluded).
    expect(compat.codex).toEqual(['openai-1'])
    // opencode/omp speak chat|anthropic|responses → every key qualifies.
    expect(new Set(compat.opencode)).toEqual(new Set(['anthropic-1', 'openai-1', 'chat-1']))
    expect(new Set(compat.omp)).toEqual(new Set(['anthropic-1', 'openai-1', 'chat-1']))
    // Cursor consumes its own provider credential directly, without claiming
    // that the Dashboard key speaks an OpenAI-compatible protocol.
    expect(compat.cursor).toEqual(['cursor-1'])
  })
})

describe('POST /credentials', () => {
  it('stores lastModel so custom provider injection has a default model', async () => {
    const routes = createConfigRoutes()

    const { status, body } = await req(routes, 'POST', '/credentials', {
      vendor: 'custom',
      label: 'Gateway',
      apiKey: 'sk-gw',
      wires: { 'openai-chat': 'https://gw/v1' },
      lastModel: 'longmao-chat',
    })

    expect(status).toBe(201)
    const slug = body!.slug
    expect(typeof slug).toBe('string')
    expect(credStore[slug as string]).toMatchObject({ lastModel: 'longmao-chat' })
  })
})

describe('GET /credentials', () => {
  it('returns the remembered model so editing does not replace it with the catalog default', async () => {
    const routes = createConfigRoutes()
    credStore['openai-1'] = {
      ...credStore['openai-1']!,
      lastModel: 'gpt-account-specific',
    }

    const { status, body } = await req(routes, 'GET', '/credentials')

    expect(status).toBe(200)
    const credentials = body!.credentials as Array<Record<string, unknown>>
    expect(credentials.find((credential) => credential.slug === 'openai-1')).toMatchObject({
      lastModel: 'gpt-account-specific',
    })
  })
})

describe('PUT /credentials/:slug', () => {
  it('does not let an edit invalidate an explicit Workspace default protocol', async () => {
    const routes = createConfigRoutes()
    defaultsStore = {
      omp: { credentialSlug: 'openai-1', wireShape: 'openai-chat' },
    }
    const before = credStore['openai-1']

    const { status, body } = await req(routes, 'PUT', '/credentials/openai-1', {
      vendor: 'openai',
      wires: { anthropic: 'https://gateway.example/anthropic' },
      apiKey: 'sk-oa',
    })

    expect(status).toBe(400)
    expect(body!.error).toContain('Workspace default')
    expect(credStore['openai-1']).toEqual(before)
  })

  it('clears an optional direct-provider endpoint override', async () => {
    const routes = createConfigRoutes()
    credStore['cursor-1'] = {
      ...credStore['cursor-1']!,
      baseUrl: 'https://api.cursor.example',
    }

    const { status } = await req(routes, 'PUT', '/credentials/cursor-1', {
      vendor: 'cursor',
      wires: {},
      baseUrl: '',
      lastModel: 'auto',
    })

    expect(status).toBe(200)
    expect(credStore['cursor-1']).toMatchObject({
      vendor: 'cursor',
      apiKey: 'cursor-key',
      lastModel: 'auto',
    })
    expect(credStore['cursor-1']).not.toHaveProperty('baseUrl')
  })
})

describe('POST /credentials/test', () => {
  const mockBody = {
    wireShape: 'openai-chat',
    baseUrl: 'http://127.0.0.1:0/v1',
    apiKey: 'oa_test_ok',
    model: 'openalice-onboarding-test',
  }

  it('uses the onboarding mock provider only when the test env enables it', async () => {
    process.env.OPENALICE_ONBOARDING_TEST = '1'
    process.env.OPENALICE_CREDENTIAL_TEST_MODE = 'mock'
    const routes = createConfigRoutes()

    const { body } = await req(routes, 'POST', '/credentials/test', mockBody)

    expect(body).toEqual({ ok: true, response: 'OpenAlice onboarding mock credential is ready.' })
    expect(probeByWireShapeMock).not.toHaveBeenCalled()
  })

  it('rejects the onboarding mock provider with the wrong test key', async () => {
    process.env.OPENALICE_ONBOARDING_TEST = '1'
    process.env.OPENALICE_CREDENTIAL_TEST_MODE = 'mock'
    const routes = createConfigRoutes()

    const { body } = await req(routes, 'POST', '/credentials/test', { ...mockBody, apiKey: 'wrong' })

    expect(body).toEqual({ ok: false, error: 'Use the onboarding test key "oa_test_ok".' })
    expect(probeByWireShapeMock).not.toHaveBeenCalled()
  })

  it('falls back to the real probe outside onboarding mock mode', async () => {
    const routes = createConfigRoutes()

    const { body } = await req(routes, 'POST', '/credentials/test', mockBody)

    expect(body).toEqual({ ok: true, response: 'real probe' })
    expect(probeByWireShapeMock).toHaveBeenCalledOnce()
  })
})

describe('GET/PUT /workspace-default-agent', () => {
  it('round-trips a valid agent runtime default', async () => {
    const routes = createConfigRoutes()
    const put = await req(routes, 'PUT', '/workspace-default-agent', { agent: 'codex' })
    expect(put.status).toBe(200)
    expect(put.body).toEqual({ agent: 'codex' })
    expect(defaultAgentStore).toBe('codex')

    const get = await req(routes, 'GET', '/workspace-default-agent')
    expect(get.body).toEqual({ agent: 'codex' })
  })

  it('does not persist shell or unknown ids as a default workload', async () => {
    const routes = createConfigRoutes()
    defaultAgentStore = 'codex'

    const shell = await req(routes, 'PUT', '/workspace-default-agent', { agent: 'shell' })
    expect(shell.body).toEqual({ agent: null })
    expect(defaultAgentStore).toBeNull()

    const unknown = await req(routes, 'PUT', '/workspace-default-agent', { agent: 'bogus' })
    expect(unknown.body).toEqual({ agent: null })
    expect(defaultAgentStore).toBeNull()
  })
})

describe('GET/PUT /issue-default-agent', () => {
  it('round-trips a valid issue runtime default', async () => {
    const routes = createConfigRoutes()
    const put = await req(routes, 'PUT', '/issue-default-agent', { agent: 'omp' })
    expect(put.status).toBe(200)
    expect(put.body).toEqual({ agent: 'omp' })
    expect(issueDefaultAgentStore).toBe('omp')

    const get = await req(routes, 'GET', '/issue-default-agent')
    expect(get.body).toEqual({ agent: 'omp' })
  })

  it('does not persist shell or unknown ids as an issue default', async () => {
    const routes = createConfigRoutes()
    issueDefaultAgentStore = 'omp'

    const shell = await req(routes, 'PUT', '/issue-default-agent', { agent: 'shell' })
    expect(shell.body).toEqual({ agent: null })
    expect(issueDefaultAgentStore).toBeNull()

    const unknown = await req(routes, 'PUT', '/issue-default-agent', { agent: 'bogus' })
    expect(unknown.body).toEqual({ agent: null })
    expect(issueDefaultAgentStore).toBeNull()
  })
})

describe('PUT /workspace-credential-defaults', () => {
  it('replaces the map, keeps optional model and wire, and derives known reasoning', async () => {
    const routes = createConfigRoutes()
    const { status, body } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: {
        opencode: { credentialSlug: 'openai-1', model: 'gpt-5.5', wireShape: 'openai-responses', contextWindow: 512_000, reasoning: false },
        omp: { credentialSlug: 'anthropic-1', reasoning: true },
      },
    })
    expect(status).toBe(200)
    expect(body!.defaults).toEqual({
      opencode: { credentialSlug: 'openai-1', model: 'gpt-5.5', wireShape: 'openai-responses', contextWindow: 512_000 },
      omp: { credentialSlug: 'anthropic-1' },
    })
    expect(defaultsStore).toEqual(body!.defaults)
  })

  it('binds an unknown-model reasoning override to the selected model id', async () => {
    const routes = createConfigRoutes()
    const { status, body } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: {
        opencode: { credentialSlug: 'chat-1', model: 'private-model', reasoning: false },
      },
    })

    expect(status).toBe(200)
    expect(body!.defaults).toEqual({
      opencode: {
        credentialSlug: 'chat-1',
        model: 'private-model',
        reasoning: false,
        reasoningModel: 'private-model',
      },
    })
  })

  it('drops an agent whose credentialSlug is empty ("don\'t seed")', async () => {
    const routes = createConfigRoutes()
    const { body } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: { opencode: { credentialSlug: 'openai-1' }, omp: { credentialSlug: '' } },
    })
    expect(body!.defaults).toEqual({ opencode: { credentialSlug: 'openai-1' } })
  })

  it('persists a runtime-direct provider default without inventing a wire shape', async () => {
    const routes = createConfigRoutes()
    const { status, body } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: { cursor: { credentialSlug: 'cursor-1', model: 'auto' } },
    })

    expect(status).toBe(200)
    expect(body!.defaults).toEqual({ cursor: { credentialSlug: 'cursor-1', model: 'auto' } })
  })

  it('rejects a provider credential that belongs to a different runtime', async () => {
    const routes = createConfigRoutes()
    const { status, body } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: { cursor: { credentialSlug: 'openai-1' } },
    })

    expect(status).toBe(400)
    expect(body!.error).toContain('cursor cannot use openai-1')
    expect(defaultsStore).toEqual({})
  })

  it('rejects an explicit protocol the selected credential or agent cannot speak', async () => {
    const routes = createConfigRoutes()
    const { status, body } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: { codex: { credentialSlug: 'openai-1', wireShape: 'openai-chat' } },
    })
    expect(status).toBe(400)
    expect(body!.error).toContain('codex cannot use openai-chat')
    expect(defaultsStore).toEqual({})
  })

  it('validates context before writing either default', async () => {
    const routes = createConfigRoutes()
    const { status } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: { opencode: { credentialSlug: 'openai-1', contextWindow: -1 } },
    })
    expect(status).toBe(400)
    expect(defaultsStore).toEqual({})
  })

  it('ignores unknown agent keys (only registered defaultable agents pass through)', async () => {
    const routes = createConfigRoutes()
    const { body } = await req(routes, 'PUT', '/workspace-credential-defaults', {
      defaults: { shell: { credentialSlug: 'openai-1' }, bogus: { credentialSlug: 'x' } },
    })
    expect(body!.defaults).toEqual({})
  })

  it('clears all defaults on an empty body', async () => {
    const routes = createConfigRoutes()
    defaultsStore = { opencode: { credentialSlug: 'openai-1' } }
    const { body } = await req(routes, 'PUT', '/workspace-credential-defaults', { defaults: {} })
    expect(body!.defaults).toEqual({})
    expect(defaultsStore).toEqual({})
  })
})
