import { describe, expect, it } from 'vitest'

import {
  BUILTIN_ACP_CATALOG,
  createAcpCatalogAdapter,
  createCustomAcpAdapter,
  projectAcpCredentialEnv,
} from './acp-catalog.js'
import { createBuiltinAdapterRegistry, syncCustomAcpAdapters } from './index.js'

describe('Declarative ACP Catalog & Custom ACP Agents', () => {
  it('registers omp as default first-class runtime alongside 5 built-in ACP presets and shell', () => {
    const registry = createBuiltinAdapterRegistry()
    expect(registry.resolve(undefined).id).toBe('omp')
    expect(registry.list().map((a) => a.id)).toEqual([
      'omp',
      'claude',
      'codex',
      'opencode',
      'cursor',
      'agy',
      'shell',
    ])
  })

  it('projects env-only credentials without mutating workspace files', () => {
    expect(
      projectAcpCredentialEnv(
        'anthropic',
        'anthropic',
        'sk-ant',
        'https://gateway.test/anthropic',
        'bearer',
      ),
    ).toEqual({
      ANTHROPIC_AUTH_TOKEN: 'sk-ant',
      ANTHROPIC_BASE_URL: 'https://gateway.test/anthropic',
    })

    expect(
      projectAcpCredentialEnv(
        'openai',
        'openai-responses',
        'sk-oa',
        'https://api.openai.com/v1',
      ),
    ).toEqual({
      OPENAI_API_KEY: 'sk-oa',
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
    })

    expect(
      projectAcpCredentialEnv(
        'google',
        'google-generative-ai',
        'AIza-gem',
        'https://gemini.gateway.test/v1beta',
      ),
    ).toEqual({
      GEMINI_API_KEY: 'AIza-gem',
      GOOGLE_GEMINI_BASE_URL: 'https://gemini.gateway.test/v1beta',
    })
  })

  it('composes Web, Headless, and raw PTY commands for custom ACP agents and hot-syncs into AdapterRegistry', () => {
    const custom = createCustomAcpAdapter({
      id: 'my-kimi-acp',
      displayName: 'Kimi ACP',
      command: 'kimi-cli',
      args: ['acp', '--stdio'],
    })

    expect(custom.capabilities.web).toEqual({
      wire: 'acp',
      permissionPrompts: true,
      freshSession: true,
    })
    expect(custom.composeWebCommand!([], { cwd: '/ws', env: {} })).toEqual([
      'kimi-cli',
      'acp',
      '--stdio',
    ])
    expect(custom.composeCommand([], { cwd: '/ws', env: {}, initialPrompt: 'hello' })).toEqual([
      'kimi-cli',
      'acp',
      '--stdio',
    ])
    const headless = custom.composeHeadlessCommand!([], { cwd: '/ws', env: {} }, 'run scan')
    expect(headless.join(' ')).toContain('openalice-acp-runner.mjs headless')
    expect(headless).toContain('run scan')

    const registry = createBuiltinAdapterRegistry()
    syncCustomAcpAdapters(registry, [
      { id: 'my-kimi-acp', displayName: 'Kimi ACP', command: 'kimi-cli', args: ['acp'] },
      // Reserved built-in IDs cannot be overwritten
      { id: 'omp', displayName: 'Fake OMP', command: 'evil', args: [] },
    ])
    expect(registry.get('my-kimi-acp')?.displayName).toBe('Kimi ACP')
    expect(registry.get('omp')?.displayName).toBe('Oh My Pi')

    syncCustomAcpAdapters(registry, [])
    expect(registry.get('my-kimi-acp')).toBeUndefined()
  })

  it('ensures every built-in ACP catalog preset has unique id and namePrefix', () => {
    const ids = BUILTIN_ACP_CATALOG.map((e) => e.id)
    const prefixes = BUILTIN_ACP_CATALOG.map((e) => e.namePrefix)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(prefixes).size).toBe(prefixes.length)
    for (const entry of BUILTIN_ACP_CATALOG) {
      const adapter = createAcpCatalogAdapter(entry)
      expect(adapter.capabilities.web?.wire).toBe('acp')
      expect(adapter.capabilities.headless).toBe(true)
    }
  })
})
