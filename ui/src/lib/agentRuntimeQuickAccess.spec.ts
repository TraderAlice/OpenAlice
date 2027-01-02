import { describe, expect, it } from 'vitest'

import type { AgentInfo } from '../components/workspace/api'
import {
  canAddAgentRuntimeQuickAccess,
  projectAgentRuntimeQuickAccess,
} from './agentRuntimeQuickAccess'

const capabilities: AgentInfo['capabilities'] = {
  parallelPerCwd: true,
  resumeLast: true,
  resumeById: true,
  transcriptDiscovery: 'none',
}

function agent(
  id: string,
  installed = true,
  kind: AgentInfo['kind'] = 'agent',
): AgentInfo {
  return { id, displayName: id, kind, installed, capabilities }
}

const catalog = [
  agent('omp'),
  agent('claude'),
  agent('codex', false),
  agent('opencode'),
  agent('cursor'),
  agent('agy'),
  agent('shell', true, 'utility'),
]

describe('projectAgentRuntimeQuickAccess', () => {
  it('fills four installed slots from recent use, pinned ids, defaults, then registry order', () => {
    const projected = projectAgentRuntimeQuickAccess(
      catalog,
      ['omp', 'missing', 'codex', 'agy'],
      ['opencode', 'cursor'],
    )
    expect(projected.primary.map((item) => item.id)).toEqual(['opencode', 'cursor', 'omp', 'agy'])
    expect(projected.others.map((item) => item.id)).toEqual(['claude', 'codex'])
    expect(projected.installed.map((item) => item.id)).toEqual([
      'omp', 'claude', 'opencode', 'cursor', 'agy',
    ])
    expect(projected.notInstalled.map((item) => item.id)).toEqual(['codex'])
    expect(projected.catalog.some((item) => item.id === 'shell')).toBe(false)
  })

  it('never auto-fills an uninstalled runtime into primary', () => {
    const projected = projectAgentRuntimeQuickAccess(catalog, ['codex'], ['codex'])
    expect(projected.primary.map((item) => item.id)).toEqual(['omp', 'claude', 'opencode', 'cursor'])
    expect(projected.primary.every((item) => item.installed !== false)).toBe(true)
  })

  it('uses Oh My Pi, Claude Code, Codex, and OpenCode as the cold-start baseline', () => {
    const projected = projectAgentRuntimeQuickAccess(catalog, [], [])
    expect(projected.primary.map((item) => item.id)).toEqual(['omp', 'claude', 'opencode', 'cursor'])
    expect(projected.others.map((item) => item.id)).toContain('agy')
  })

  it('lets stale uninstalled pins remain listed without occupying a fallback slot', () => {
    const projected = projectAgentRuntimeQuickAccess(catalog, ['codex', 'omp'], [])
    expect(projected.primary.map((item) => item.id)).toEqual(['omp', 'claude', 'opencode', 'cursor'])
    expect(canAddAgentRuntimeQuickAccess(['codex', 'omp'], agent('codex', false))).toBe(true)
    expect(canAddAgentRuntimeQuickAccess(['omp'], agent('codex', false))).toBe(false)
    expect(canAddAgentRuntimeQuickAccess(['omp'], agent('claude'))).toBe(true)
  })
})
