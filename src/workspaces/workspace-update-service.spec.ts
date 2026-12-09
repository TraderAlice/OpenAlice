import { selectVersion } from '@traderalice/update-lifecycle'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readUpdatePreferences } from '../core/update-preferences.js'
import { readHarnessSource } from './harness-source.js'
import { WorkspaceUpdateService } from './workspace-update-service.js'
import type { WorkspaceMeta } from './workspace-registry.js'

vi.mock('../core/update-preferences.js', () => ({ readUpdatePreferences: vi.fn() }))
vi.mock('./harness-source.js', () => ({ readHarnessSource: vi.fn() }))

const defaultPrefs = {
  schemaVersion: 2 as const,
  autoCheckApp: true,
  autoUpdateWorkspaces: true,
  autoUpdateAutoQuant: true,
  autoUpdateAutoPrediction: true,
}

function makeWorkspace(id: string, template: string): WorkspaceMeta {
  return {
    id,
    tag: id,
    dir: `/workspace/${id}`,
    template,
    createdAt: '2026-01-01T00:00:00Z',
  } as WorkspaceMeta
}

function makeService(workspaces: WorkspaceMeta[]) {
  const currentVersion = vi.fn(async () => '1.2.0')
  const autoApplyIfClean = vi.fn(async (workspaceId: string) => ({
    status: 'updated' as const,
    result: { workspaceId, fromVersion: '1.2.0', toVersion: '1.3.0', commit: 'abc', changedPaths: ['AGENTS.md'], keptPaths: [] },
  }))
  const syncAliceHarness = vi.fn(async () => ({
    status: 'updated' as const,
    fromVersion: '1.0.0',
    toVersion: '2.0.0',
    changedPaths: ['.agents/skills/market-data/SKILL.md'],
    commit: 'skill-sha',
  }))

  return {
    registry: {
      list: vi.fn(() => workspaces),
      get: vi.fn((id: string) => workspaces.find((w) => w.id === id)),
    },
    templates: {
      get: vi.fn((name: string) => {
        if (name === 'chat') return { name: 'chat', version: '1.3.0', upgradeStrategy: 'managed-context', injectTools: true }
        if (name === 'auto-quant-v2' || name === 'auto-prediction') {
          return { name, version: '1.3.0', source: { repository: `org/${name}`, versions: [] }, injectTools: true }
        }
        return undefined
      }),
    },
    templateUpgrades: {
      currentVersion,
      check: vi.fn(async () => {
        const fromVersion = await currentVersion()
        return { fromVersion, toVersion: '1.3.0', decision: selectVersion(fromVersion, '1.3.0') }
      }),
      plan: vi.fn(),
      autoApplyIfClean,
    },
    sourceUpgrades: {
      latest: vi.fn().mockResolvedValue({ version: '1.3.0', verified: true }),
      plan: vi.fn().mockResolvedValue({ blocked: false, blockers: [], planDigest: 'reviewed-digest' }),
      apply: vi.fn().mockResolvedValue({ workspaceId: 'aq' }),
    },
    syncAliceHarness,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readUpdatePreferences).mockResolvedValue({ ...defaultPrefs })
  vi.mocked(readHarnessSource).mockResolvedValue({ version: '1.2.0' } as Awaited<ReturnType<typeof readHarnessSource>>)
})

describe('WorkspaceUpdateService (all-workspace 3-layer auto-upgrade)', () => {
  it('auto-upgrades ALL active Workspaces across Skills, Chat template, and Harness sources', async () => {
    const svc = makeService([
      makeWorkspace('chat-1', 'chat'),
      makeWorkspace('chat-2', 'chat'),
      makeWorkspace('aq-1', 'auto-quant-v2'),
    ])
    const updates = new WorkspaceUpdateService(svc as never)
    await updates.refreshAndApplyPolicy()

    // Layer 1 Skills ran on every workspace
    expect(svc.syncAliceHarness).toHaveBeenCalledTimes(3)
    // Layer 2 Chat templates auto-applied on BOTH chat workspaces (not just 1 default!)
    expect(svc.templateUpgrades.autoApplyIfClean).toHaveBeenCalledWith('chat-1')
    expect(svc.templateUpgrades.autoApplyIfClean).toHaveBeenCalledWith('chat-2')
    // Layer 3 Source harness auto-applied
    expect(svc.sourceUpgrades.apply).toHaveBeenCalledWith('aq-1', true, {
      planDigest: 'reviewed-digest',
      targetVersion: '1.3.0',
    })

    expect(updates.list()).toMatchObject([
      { workspaceId: 'chat-1', phase: 'updated', layers: { skills: 'updated', template: 'updated' } },
      { workspaceId: 'chat-2', phase: 'updated', layers: { skills: 'updated', template: 'updated' } },
      { workspaceId: 'aq-1', phase: 'updated', layers: { skills: 'updated', source: 'updated' } },
    ])
  })

  it('still syncs built-in Skills even when a Chat template has a conflict', async () => {
    const svc = makeService([makeWorkspace('chat-conflict', 'chat')])
    svc.templateUpgrades.autoApplyIfClean.mockResolvedValue({
      status: 'blocked',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      reason: 'managed_file_conflicts',
    } as never)

    const updates = new WorkspaceUpdateService(svc as never)
    await updates.refreshAndApplyPolicy()

    expect(svc.syncAliceHarness).toHaveBeenCalledTimes(1)
    expect(updates.list()).toMatchObject([
      {
        workspaceId: 'chat-conflict',
        phase: 'blocked',
        reason: 'managed_file_conflicts',
        layers: { skills: 'updated', template: 'blocked' },
      },
    ])
  })

  it('defers quietly on busy/staged workspaces without marking failed', async () => {
    const svc = makeService([
      makeWorkspace('chat-busy', 'chat'),
      makeWorkspace('aq-busy', 'auto-quant-v2'),
    ])
    svc.templateUpgrades.autoApplyIfClean.mockResolvedValue({
      status: 'deferred',
      fromVersion: '1.2.0',
      toVersion: '1.3.0',
      reason: 'active_sessions',
    } as never)
    svc.sourceUpgrades.plan.mockResolvedValue({
      blocked: true,
      blockers: ['active_runtime'],
      planDigest: 'd',
    })

    const updates = new WorkspaceUpdateService(svc as never)
    await updates.refreshAndApplyPolicy()

    expect(svc.sourceUpgrades.apply).not.toHaveBeenCalled()
    expect(updates.list()).toMatchObject([
      { workspaceId: 'chat-busy', phase: 'blocked', reason: 'active_sessions', layers: { template: 'deferred' } },
      { workspaceId: 'aq-busy', phase: 'blocked', reason: 'active_runtime', layers: { source: 'deferred' } },
    ])
  })

  it('performs check-only discovery when autoUpdateWorkspaces is disabled', async () => {
    vi.mocked(readUpdatePreferences).mockResolvedValue({
      ...defaultPrefs,
      autoUpdateWorkspaces: false,
      autoUpdateAutoQuant: false,
      autoUpdateAutoPrediction: false,
    })
    const svc = makeService([makeWorkspace('chat-1', 'chat'), makeWorkspace('aq-1', 'auto-quant-v2')])
    const updates = new WorkspaceUpdateService(svc as never)

    await updates.refreshAndApplyPolicy()

    expect(svc.syncAliceHarness).not.toHaveBeenCalled()
    expect(svc.templateUpgrades.autoApplyIfClean).not.toHaveBeenCalled()
    expect(svc.sourceUpgrades.apply).not.toHaveBeenCalled()
    expect(updates.list()).toMatchObject([
      { workspaceId: 'chat-1', phase: 'available', toVersion: '1.3.0' },
      { workspaceId: 'aq-1', phase: 'available', toVersion: '1.3.0' },
    ])
  })

  it('manual check() never mutates even when autoUpdateWorkspaces is enabled', async () => {
    const svc = makeService([makeWorkspace('aq-1', 'auto-quant-v2')])
    const updates = new WorkspaceUpdateService(svc as never)

    await updates.check()

    expect(svc.syncAliceHarness).not.toHaveBeenCalled()
    expect(svc.sourceUpgrades.plan).not.toHaveBeenCalled()
    expect(svc.sourceUpgrades.apply).not.toHaveBeenCalled()
    expect(updates.list()).toMatchObject([{ workspaceId: 'aq-1', phase: 'available', toVersion: '1.3.0' }])
  })

  it('halts merge if autoUpdateWorkspaces is revoked mid-plan', async () => {
    const svc = makeService([makeWorkspace('aq-1', 'auto-quant-v2')])
    svc.sourceUpgrades.plan.mockImplementation(async () => {
      vi.mocked(readUpdatePreferences).mockResolvedValue({ ...defaultPrefs, autoUpdateWorkspaces: false })
      return { blocked: false, blockers: [], planDigest: 'reviewed-digest' }
    })

    const updates = new WorkspaceUpdateService(svc as never)
    await updates.refreshAndApplyPolicy()

    expect(svc.sourceUpgrades.apply).not.toHaveBeenCalled()
    expect(updates.list()).toMatchObject([{ workspaceId: 'aq-1', phase: 'available' }])
  })
})
