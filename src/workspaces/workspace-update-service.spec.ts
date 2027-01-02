import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readUpdatePreferences } from '../core/update-preferences.js'
import { readHarnessSource } from './harness-source.js'
import { aliceHarnessSourceVersion } from './alice-harness-assets.js'
import { WorkspaceUpdateService } from './workspace-update-service.js'
import type { WorkspaceMeta } from './workspace-registry.js'

vi.mock('../core/update-preferences.js', () => ({ readUpdatePreferences: vi.fn() }))
vi.mock('./harness-source.js', () => ({ readHarnessSource: vi.fn() }))
vi.mock('./alice-harness-assets.js', () => ({ aliceHarnessSourceVersion: vi.fn(async () => 'skills-2.0.0') }))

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
  const currentVersion = vi.fn(async () => 'skills-1.0.0')
  const syncAliceHarness = vi.fn(async () => ({
    status: 'updated' as const,
    fromVersion: 'skills-1.0.0',
    toVersion: 'skills-2.0.0',
    changedPaths: ['.agents/skills/market-data/SKILL.md'],
  }))

  return {
    registry: {
      list: vi.fn(() => workspaces),
      get: vi.fn((id: string) => workspaces.find((w) => w.id === id)),
    },
    templates: {
      get: vi.fn((name: string) => {
        if (name === 'chat') return { name: 'chat', version: '1.3.0', injectTools: true }
        if (name === 'auto-quant-v2' || name === 'auto-prediction') {
          return { name, version: '1.3.0', source: { repository: `org/${name}`, versions: [] }, injectTools: true }
        }
        return undefined
      }),
    },
    aliceHarness: {
      currentVersion,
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
  vi.mocked(aliceHarnessSourceVersion).mockResolvedValue('skills-2.0.0')
})

describe('WorkspaceUpdateService (2-layer skills + satellite source auto-upgrade)', () => {
  it('auto-upgrades ALL active Workspaces across .agents/skills and satellite Harness sources', async () => {
    const svc = makeService([
      makeWorkspace('chat-1', 'chat'),
      makeWorkspace('chat-2', 'chat'),
      makeWorkspace('aq-1', 'auto-quant-v2'),
    ])
    const updates = new WorkspaceUpdateService(svc as never)
    await updates.refreshAndApplyPolicy()

    // Layer 1 Skills ran on every workspace without any 3-way Git template merge
    expect(svc.syncAliceHarness).toHaveBeenCalledTimes(3)
    // Layer 2 Source harness auto-applied on satellite repo workspace
    expect(svc.sourceUpgrades.apply).toHaveBeenCalledWith('aq-1', true, {
      planDigest: 'reviewed-digest',
      targetVersion: '1.3.0',
    })

    expect(updates.list()).toMatchObject([
      { workspaceId: 'chat-1', phase: 'current', layers: { skills: 'updated' } },
      { workspaceId: 'chat-2', phase: 'current', layers: { skills: 'updated' } },
      { workspaceId: 'aq-1', phase: 'updated', layers: { skills: 'updated', source: 'updated' } },
    ])
  })

  it('defers quietly on busy satellite workspaces while still syncing .agents/skills', async () => {
    const svc = makeService([
      makeWorkspace('aq-busy', 'auto-quant-v2'),
    ])
    svc.sourceUpgrades.plan.mockResolvedValue({
      blocked: true,
      blockers: ['active_runtime'],
      planDigest: 'd',
    })

    const updates = new WorkspaceUpdateService(svc as never)
    await updates.refreshAndApplyPolicy()

    expect(svc.syncAliceHarness).toHaveBeenCalledTimes(1)
    expect(svc.sourceUpgrades.apply).not.toHaveBeenCalled()
    expect(updates.list()).toMatchObject([
      { workspaceId: 'aq-busy', phase: 'blocked', reason: 'active_runtime', layers: { skills: 'updated', source: 'deferred' } },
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
    expect(svc.sourceUpgrades.apply).not.toHaveBeenCalled()
    expect(updates.list()).toMatchObject([
      { workspaceId: 'chat-1', phase: 'current' },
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
