import { describe, expect, it } from 'vitest'

import type { CliAdapter, SpawnContext } from '../cli-adapter.js'
import { BUILTIN_ACP_ADAPTERS } from './index.js'
import { ompAdapter } from './omp.js'

const ctx = (overrides: Partial<SpawnContext> = {}): SpawnContext => ({
  cwd: '/w',
  env: { AQ_WS_ID: 'ws-1' },
  resume: undefined,
  ...overrides,
})

const webAdapters: readonly CliAdapter[] = [ompAdapter, ...BUILTIN_ACP_ADAPTERS]

describe('Web surface command composition', () => {
  it('declares a wire (`pi-rpc` for omp, `acp` for external presets) for every Web adapter', () => {
    expect(ompAdapter.capabilities.web?.wire).toBe('pi-rpc')
    expect(typeof ompAdapter.composeWebCommand).toBe('function')
    for (const adapter of BUILTIN_ACP_ADAPTERS) {
      expect(adapter.capabilities.web?.wire, adapter.id).toBe('acp')
      expect(typeof adapter.composeWebCommand, adapter.id).toBe('function')
    }
  })

  it('never resumes "last": the Web surface must reopen the exact recorded Session', () => {
    for (const adapter of webAdapters) {
      expect(() => adapter.composeWebCommand!(['x'], ctx({ resume: 'last' })), adapter.id).toThrow()
    }
  })

  it('lets every Web runtime compose a fresh Session without a pre-assigned native id', () => {
    for (const adapter of webAdapters) {
      expect(() => adapter.composeWebCommand!([], ctx()), adapter.id).not.toThrow()
    }
  })

  it('composes omp RPC with auto-approve and by-id resume', () => {
    const resumed = ompAdapter.composeWebCommand!([], ctx({ resume: { sessionId: 'omp-1' } }))
    expect(resumed.slice(1)).toEqual(['--mode', 'rpc', '--auto-approve', '--resume', 'omp-1'])
    const fresh = ompAdapter.composeWebCommand!([], ctx())
    expect(fresh.slice(1)).toEqual(['--mode', 'rpc', '--auto-approve'])
  })

  it('composes native ACP agents (`opencode`, `cursor`, `agy`) and npm-bridge ACP agents (`claude`, `codex`)', () => {
    const byId = Object.fromEntries(BUILTIN_ACP_ADAPTERS.map((a) => [a.id, a]))
    expect(byId['opencode']!.composeWebCommand!([], ctx())).toEqual(['opencode', 'acp'])
    expect(byId['cursor']!.composeWebCommand!([], ctx())).toEqual(['agent', 'acp'])
    expect(byId['agy']!.composeWebCommand!([], ctx())).toEqual(['agy', 'acp'])

    const claudeWeb = byId['claude']!.composeWebCommand!([], ctx())
    expect(claudeWeb.join(' ')).toContain('openalice-acp-runner.mjs bridge')
    expect(claudeWeb).toContain('@agentclientprotocol/claude-agent-acp')

    const codexWeb = byId['codex']!.composeWebCommand!([], ctx())
    expect(codexWeb.join(' ')).toContain('openalice-acp-runner.mjs bridge')
    expect(codexWeb).toContain('@agentclientprotocol/codex-acp')
  })
})
