import { installExecutionFixture } from '../../../src/webui/routes/workspace-execution-fixture.js';
/**
 * POST /:id/headless — the automation dispatch route. Covers the validation /
 * agent-resolution / dispatch branches against a stubbed WorkspaceService
 * (no real spawn). Modeled on trading-config.spec's harness.
 */
import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createWorkspaceRoutes } from '../../../src/webui/routes/workspaces.js';
import { HeadlessCapacityError, HeadlessResumeError, type WorkspaceService } from '../../../src/workspaces/service.js';
import { AliceHarnessError } from '../../../src/workspaces/alice-harness-sync.js';
import { WorkspaceAbsorbError } from '../../../src/workspaces/workspace-absorb.js';
import { HarnessSourceUpgradeError } from '../../../src/workspaces/harness-source-upgrade.js';
import { readWorkspaceMetadata } from '../../../src/workspaces/workspace-metadata.js';
import { emptyAgentSessionRuntime } from '../../../src/workspaces/cli-adapter.js';
import { readWorkspaceRuntimeSettings } from '../../../src/workspaces/workspace-runtime-settings.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const HEADLESS_RESULT = {
  command: ['claude'],
  cwd: '/w',
  exitCode: 0,
  signal: null,
  killed: false,
  durationMs: 5,
  stdoutTail: 'ok',
  stderrTail: '',
};

function build(
  opts: {
    meta?: any;
    adapters?: Record<string, any>;
    resolveTo?: any;
    dispatch?: any;
    runtimeReadiness?: any;
    resumeIdentity?: any;
    sessionDirectory?: any;
    setSessionPresence?: any;
    setSessionDisplayName?: any;
    deleteSessionPresence?: any;
    lifecycle?: any;
    aliceHarness?: any;
    managedOmp?: any;
    sourceUpgrades?: any;
    workspaceAbsorbs?: any;
    availability?: Record<string, { installed: boolean; path: string | null }>;
    spawnPlan?: any;
    sessionRecord?: any;
    runtimeBinding?: any;
    poolLive?: any;
    runningHeadless?: any;
    recordAgentRuntime?: any;
  } = {},
) {
  const claude = {
    id: 'claude',
    capabilities: { headless: true },
    composeHeadlessCommand: () => [],
    lifecycle: { prepareWorkspace: vi.fn(async () => {}) },
  };
  const meta = opts.meta ?? { id: 'ws-1', dir: '/w' };
  const adapters = opts.adapters ?? { claude };
  const executeWait = vi.fn(async () => HEADLESS_RESULT);
  const executeDispatch = opts.dispatch ?? vi.fn(async () => ({ taskId: 'task-1', resumeId: 'resume-1' }));
  const runtimeReadiness = opts.runtimeReadiness ?? {
    agents: {
      claude: {
        agent: 'claude',
        displayName: 'Claude',
        installed: true,
        binPath: '/usr/bin/claude',
        status: 'unknown',
        ready: false,
        source: 'unknown',
        checkedAt: null,
        durationMs: null,
      },
    },
    overallReady: false,
    checkedAt: null,
  };
  const getAgentRuntimeReadiness = vi.fn(() => runtimeReadiness);
  const replaceRuntimeBinding = vi.fn(async (input: any) => ({
    resumeId: input.resumeId,
    wsId: input.wsId,
    agent: input.agent,
    runtimeBinding: input.runtimeBinding,
  }));
  const probeAgentRuntimeReadiness = vi.fn(async () => ({
    ...runtimeReadiness,
    overallReady: true,
    checkedAt: '2026-07-08T00:00:00.000Z',
    agents: {
      ...runtimeReadiness.agents,
      claude: {
        ...runtimeReadiness.agents.claude,
        status: 'ready',
        ready: true,
        source: 'global-login',
        checkedAt: '2026-07-08T00:00:00.000Z',
      },
    },
  }));
  const lifecycle = opts.lifecycle ?? {
    listDeparted: vi.fn(() => []),
    assess: vi.fn(async () => null),
    offboard: vi.fn(async () => ({ ok: true, workspace: { id: 'ws-1', lifecycle: 'departed' }, assessment: {} })),
    restore: vi.fn(async () => ({ ok: true, workspace: { id: 'ws-1', lifecycle: 'active' }, assessment: {} })),
    purge: vi.fn(async () => ({ ok: true, workspace: { id: 'ws-1', lifecycle: 'purged' }, assessment: {} })),
  };
  const aliceHarness = opts.aliceHarness ?? {
    projectHarnessCatalog: vi.fn(async () => ({ version: '1.0.0', skills: [], workspaces: [], commands: {} })),
    skillProjection: vi.fn(async () => ({ name: 'alice', files: [] })),
    harnessStatus: vi.fn(async () => ({ appliedVersion: '1.0.0', availableVersion: '1.0.0', runtimeAuthority: 'alice-project' })),
    configureHarness: vi.fn(async () => undefined),
    syncWorkspace: vi.fn(async () => ({ status: 'updated', fromVersion: '1.0.0', toVersion: '2.0.0', changedPaths: ['.agents/skills/alice/SKILL.md'] })),
  };
  const managedOmp = opts.managedOmp ?? {
    status: vi.fn(async () => ({ managed: false, offered: false, activePath: null, activeVersion: null, origin: null, external: null, offer: { kind: 'install' }, installing: false, lastCheckedAt: null, updateAvailable: null, error: null })),
    installOrUpdate: vi.fn(async () => ({ managed: true, offered: true, activePath: '/home/.openalice/runtime/omp/bin/omp', activeVersion: '19.9.2', origin: 'managed', external: null, offer: null, installing: false, lastCheckedAt: '2027-01-02T00:00:00Z', updateAvailable: null, error: null })),
    checkForUpdates: vi.fn(async () => ({ managed: true, offered: true, activePath: '/home/.openalice/runtime/omp/bin/omp', activeVersion: '19.9.2', origin: 'managed', external: null, offer: null, installing: false, lastCheckedAt: '2027-01-02T00:00:00Z', updateAvailable: null, error: null })),
    dismissOffer: vi.fn(async () => ({ managed: false, offered: true, activePath: null, activeVersion: null, origin: null, external: null, offer: null, installing: false, lastCheckedAt: null, updateAvailable: null, error: null })),
    stopManaging: vi.fn(async () => ({ managed: false, offered: true, activePath: null, activeVersion: null, origin: null, external: null, offer: null, installing: false, lastCheckedAt: null, updateAvailable: null, error: null })),
  };
  const workspaceAbsorbs = opts.workspaceAbsorbs ?? {
    plan: vi.fn(async () => ({
      source: { id: 'ws-2', tag: 'source' },
      target: { id: 'ws-1', tag: 'target' },
      planDigest: 'absorb-digest-1',
    })),
    apply: vi.fn(async () => ({
      sourceWorkspaceId: 'ws-2', targetWorkspaceId: 'ws-1', commit: 'absorb123',
      changedPaths: ['research/new.md'], skippedPaths: [], departedDir: '/departed/ws-2',
    })),
  };
  const sourceUpgrades = opts.sourceUpgrades ?? {
    plan: vi.fn(async () => ({ workspaceId: 'ws-1', planDigest: 'source-digest-1', toVersion: 'v2.0.0' })),
    apply: vi.fn(async () => ({
      workspaceId: 'ws-1', fromVersion: 'v1.0.0', toVersion: 'v2.0.0',
      commit: 'source123', verified: true,
    })),
  };
  const svc = {
    registry: { get: (id: string) => (id === 'ws-1' ? meta : undefined) },
    resolveRuntimeWorkspace: (id: string) => (id === meta.id ? meta : undefined),
    adapters: {
      get: (a: string) => adapters[a],
      list: () => Object.values(adapters),
    },
    resolveAdapter: (_m: any, a?: string) => opts.resolveTo ?? adapters[a ?? 'claude'] ?? claude,
    detectAgents: () => opts.availability ?? {
      claude: { installed: true, path: '/usr/bin/claude' },
    },
    computeSpawnPlan: vi.fn(() => opts.spawnPlan ?? ({
      resumeMode: 'fresh',
      nativeSessionId: null,
      composedCommand: ['claude', '--settings', '/w/.claude/openalice.json'],
      resolvedCommand: ['/usr/bin/claude', '--settings', '/w/.claude/openalice.json'],
      launchMode: 'direct',
      spawnCwd: '/w',
      envPWD: '/w',
      environment: [
        { key: 'TERM', source: 'terminal', presentation: 'value', value: 'xterm-256color' },
        { key: 'PATH', source: 'tools', presentation: 'path-count', count: 9 },
      ],
      transcriptDir: '/home/alice/.claude/projects/-w',
      projectKey: '-w',
    })),
    config: { launcherRepoRoot: '/repo' },
    executeWait,
    executeDispatch,
    resumeRegistry: {
      get: vi.fn(() => opts.resumeIdentity ?? (opts.sessionRecord ? {
        resumeId: opts.sessionRecord.resumeId,
        wsId: opts.sessionRecord.wsId,
        agent: opts.sessionRecord.agent,
        lifecycle: 'active',
        runtimeBinding: opts.runtimeBinding ?? null,
      } : null)),
      ensure: vi.fn(async (input: any) => ({ resumeId: input.resumeId ?? 'resume-1', ...input })),
      replaceRuntimeBinding,
    },
    sessionRegistry: {
      get: vi.fn(() => opts.sessionRecord),
      findByResumeId: vi.fn((_wsId: string, resumeId: string) => (
        opts.sessionRecord?.resumeId === resumeId ? opts.sessionRecord : undefined
      )),
      update: vi.fn(async () => undefined),
    },
    headlessTasks: {
      latestForResumeId: vi.fn(() => opts.runningHeadless ?? null),
    },
    pool: {
      get: vi.fn(() => opts.poolLive),
      disposeToken: vi.fn(() => Boolean(opts.poolLive)),
    },
    recordAgentRuntime: opts.recordAgentRuntime ?? vi.fn(async () => undefined),
    scrollbackStore: { remove: vi.fn(async () => undefined) },
    getAgentRuntimeReadiness,
    probeAgentRuntimeReadiness,
    lifecycle,
    aliceHarness,
    managedOmp,
    sourceUpgrades,
    workspaceAbsorbs,
    sessionDirectory: vi.fn(async (id: string) => id === 'ws-1'
      ? (opts.sessionDirectory ?? {
          workspace: { id: 'ws-1', tag: 'demo' },
          sessions: [{ resumeId: 'resume-1', agent: 'claude', createdAt: 1, updatedAt: 2, resumable: true, active: false }],
        })
      : null),
    setSessionPresence: opts.setSessionPresence ?? vi.fn(async (input: any) => ({
      resumeId: input.resumeId,
      wsId: input.wsId,
      agent: 'claude',
      createdAt: 1,
      updatedAt: 2,
      lifecycle: 'active',
      ...(input.presence !== 'active' ? { presence: input.presence } : {}),
    })),
    setSessionDisplayName: opts.setSessionDisplayName ?? vi.fn(async (input: any) => ({
      resumeId: input.resumeId,
      wsId: input.wsId,
      agent: 'claude',
      createdAt: 1,
      updatedAt: 2,
      lifecycle: 'active',
      ...(input.displayName ? { displayName: input.displayName } : {}),
    })),
    deleteSessionPresence: opts.deleteSessionPresence ?? vi.fn(async (input: any) => ({
      resumeId: input.resumeId,
      wsId: input.wsId,
      agent: 'claude',
      createdAt: 1,
      updatedAt: 2,
      lifecycle: 'active',
      presence: 'deleted',
    })),
    publicMeta: vi.fn(async (m: any) => {
      const res = await readWorkspaceMetadata(m.dir);
      return { ...m, ...(res.ok ? res.metadata : {}) };
    }),
  } as unknown as WorkspaceService;
  return {
    app: createWorkspaceRoutes(installExecutionFixture(svc), {
      readQuickChatPreferences: async () => ({ lastCredentialByAgent: {}, recentChatWorkspaceId: null }),
      rememberRecentChatWorkspace: async (workspaceId) => ({ lastCredentialByAgent: {}, recentChatWorkspaceId: workspaceId }),
      readHarnessPreferences: async () => ({
        showHeadlessBornSessions: false,
        showIssueAttachedSessions: false,
        showUnverifiedHarnessReleases: false,
      }),
    }),
    executeWait,
    executeDispatch,
    getAgentRuntimeReadiness,
    probeAgentRuntimeReadiness,
    lifecycle,
    aliceHarness,
    managedOmp,
    sourceUpgrades,
    workspaceAbsorbs,
    replaceRuntimeBinding,
  };
}

async function get(app: any, path: string) {
  const res = await app.request(path)
  return { status: res.status, body: await res.json().catch(() => null) as any }
}

describe('GET /:id/resumes', () => {
  it('returns the safe product Session directory', async () => {
    const { app } = build()
    const result = await get(app, '/ws-1/resumes')
    expect(result.status).toBe(200)
    expect(result.body.sessions).toEqual([
      expect.objectContaining({ resumeId: 'resume-1', agent: 'claude', resumable: true }),
    ])
    expect(JSON.stringify(result.body)).not.toContain('agentSessionId')
  })
})

describe('PATCH /:id/resumes/:resumeId', () => {
  async function patch(app: any, path: string, body: unknown) {
    const res = await app.request(path, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => null) as any }
  }

  it('archives a product Session without exposing native ids', async () => {
    const { app } = build()
    const result = await patch(app, '/ws-1/resumes/resume-1', { presence: 'archived' })
    expect(result).toEqual({
      status: 200,
      body: { resumeId: 'resume-1', presence: 'archived', lifecycle: 'active' },
    })
  })

  it('rejects an unknown presence value', async () => {
    const { app } = build()
    const result = await patch(app, '/ws-1/resumes/resume-1', { presence: 'purged' })
    expect(result.status).toBe(400)
    expect(result.body.error).toBe('invalid_presence')
  })
})

describe('PATCH /:id/resumes/:resumeId/metadata', () => {
  async function patch(app: any, path: string, body: unknown) {
    const res = await app.request(path, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await res.json().catch(() => null) as any }
  }

  it('renames a product Session without touching presence', async () => {
    const setSessionDisplayName = vi.fn(async (input: any) => ({
      resumeId: input.resumeId,
      wsId: input.wsId,
      agent: 'claude',
      createdAt: 1,
      updatedAt: 2,
      lifecycle: 'active',
      displayName: 'AAPL desk',
    }))
    const { app } = build({ setSessionDisplayName })
    const result = await patch(app, '/ws-1/resumes/resume-1/metadata', { displayName: 'AAPL desk' })
    expect(result).toEqual({
      status: 200,
      body: { resumeId: 'resume-1', displayName: 'AAPL desk' },
    })
    expect(setSessionDisplayName).toHaveBeenCalledWith({
      wsId: 'ws-1',
      resumeId: 'resume-1',
      displayName: 'AAPL desk',
    })
  })

  it('clears the coworker nametag', async () => {
    const { app } = build()
    const result = await patch(app, '/ws-1/resumes/resume-1/metadata', { displayName: null })
    expect(result).toEqual({
      status: 200,
      body: { resumeId: 'resume-1' },
    })
  })

  it('rejects a missing displayName field', async () => {
    const { app } = build()
    const result = await patch(app, '/ws-1/resumes/resume-1/metadata', {})
    expect(result.status).toBe(400)
    expect(result.body.error).toBe('invalid_display_name')
  })
})

describe('DELETE /:id/sessions/:sid', () => {
  it('keeps the durable roster row and moves its resume identity off the active floor', async () => {
    const deleteSessionPresence = vi.fn(async (input: any) => ({
      ...input,
      presence: 'deleted',
      lifecycle: 'active',
      createdAt: 1,
      updatedAt: 2,
    }))
    const record = {
      id: 'claude-calm-seat',
      resumeId: 'resume-1',
      wsId: 'ws-1',
      agent: 'claude',
      name: 'c1',
      createdAt: new Date(0).toISOString(),
      lastActiveAt: new Date(0).toISOString(),
      state: 'paused',
    }
    const { app } = build({ sessionRecord: record, deleteSessionPresence })

    const res = await app.request('/ws-1/sessions/claude-calm-seat', { method: 'DELETE' })

    expect(res.status).toBe(200)
    expect(deleteSessionPresence).toHaveBeenCalledWith({
      wsId: 'ws-1',
      resumeId: 'resume-1',
    })
  })

  it('records occupancy when a live TUI Session is deleted', async () => {
    const recordAgentRuntime = vi.fn(async () => undefined)
    const record = {
      id: 'claude-calm-seat',
      resumeId: 'resume-1',
      wsId: 'ws-1',
      agent: 'claude',
      name: 'c1',
      createdAt: new Date(0).toISOString(),
      lastActiveAt: new Date(0).toISOString(),
      state: 'running',
      surface: 'terminal',
    }
    const { app } = build({
      sessionRecord: record,
      poolLive: { pid: 9 },
      recordAgentRuntime,
    })

    const res = await app.request('/ws-1/sessions/claude-calm-seat', { method: 'DELETE' })

    expect(res.status).toBe(200)
    expect(recordAgentRuntime).toHaveBeenCalledWith('runtime.stopped', {
      workspaceId: 'ws-1',
      resumeId: 'resume-1',
      agent: 'claude',
      sessionRecordId: 'claude-calm-seat',
      surface: 'terminal',
      status: 'interrupted',
    })
  })
})

describe('GET /:id/launch-plan', () => {
  it('returns the safe fresh launch plan for a registered runtime', async () => {
    const { app } = build()
    const result = await get(app, '/ws-1/launch-plan?agent=claude')

    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      workspace: { id: 'ws-1', tag: undefined, dir: '/w' },
      agent: {
        id: 'claude',
        displayName: undefined,
        kind: 'agent',
        installed: true,
        binPath: '/usr/bin/claude',
        capabilities: { headless: true },
      },
      launch: {
        intent: 'fresh',
        mode: 'direct',
        composedCommand: ['claude', '--settings', '/w/.claude/openalice.json'],
        resolvedCommand: ['/usr/bin/claude', '--settings', '/w/.claude/openalice.json'],
        cwd: '/w',
        envPWD: '/w',
        environment: [
          { key: 'TERM', source: 'terminal', presentation: 'value', value: 'xterm-256color' },
          { key: 'PATH', source: 'tools', presentation: 'path-count', count: 9 },
        ],
        transcriptDir: '/home/alice/.claude/projects/-w',
      },
    })
  })

  it('rejects missing and unknown adapters while permitting any registered adapter', async () => {
    const codex = {
      id: 'codex',
      displayName: 'Codex',
      capabilities: {},
    }
    const shell = {
      id: 'shell',
      displayName: 'Shell',
      kind: 'utility',
      capabilities: {
        parallelPerCwd: true,
        resumeLast: false,
        resumeById: false,
        transcriptDiscovery: 'none',
      },
    }
    const { app } = build({ adapters: { claude: {
      id: 'claude',
      displayName: 'Claude Code',
      capabilities: { headless: true },
    }, codex, shell } })

    expect((await get(app, '/ws-1/launch-plan')).body.error).toBe('agent_required')
    expect((await get(app, '/ws-1/launch-plan?agent=ghost')).body.error).toBe('unknown_agent')
    expect(await get(app, '/ws-1/launch-plan?agent=codex')).toMatchObject({
      status: 200,
      body: { agent: { id: 'codex' } },
    })
    expect(await get(app, '/ws-1/launch-plan?agent=shell')).toMatchObject({
      status: 200,
      body: {
        agent: {
          id: 'shell',
          kind: 'utility',
        },
      },
    })
  })

  it('redacts secret-like command assignments and following flag values', async () => {
    const { app } = build({
      spawnPlan: {
        resumeMode: 'fresh',
        nativeSessionId: null,
        composedCommand: ['agent', '--api-key', 'secret-a', 'AUTH_TOKEN=secret-b', 'OPENALICE_WORKSPACE_KEY=secret-c'],
        resolvedCommand: ['agent', '--api-key', 'secret-a', 'AUTH_TOKEN=secret-b', 'OPENALICE_WORKSPACE_KEY=secret-c'],
        launchMode: 'direct',
        spawnCwd: '/w',
        envPWD: '/w',
        environment: [
          { key: 'API_KEY', source: 'adapter', presentation: 'redacted' },
        ],
        transcriptDir: null,
        projectKey: null,
      },
    })
    const result = await get(app, '/ws-1/launch-plan?agent=claude')

    expect(result.body.launch.composedCommand).toEqual([
      'agent',
      '--api-key',
      '<redacted>',
      'AUTH_TOKEN=<redacted>',
      'OPENALICE_WORKSPACE_KEY=<redacted>',
    ])
    expect(JSON.stringify(result.body)).not.toContain('secret-a')
    expect(JSON.stringify(result.body)).not.toContain('secret-b')
    expect(JSON.stringify(result.body)).not.toContain('secret-c')
  })
})

describe('GET /signatures/:resumeId', () => {
  it('resolves a globally signed Session without exposing its native runtime id', async () => {
    const { app } = build({ resumeIdentity: {
      resumeId: 'resume-kind-owl-abc123', wsId: 'ws-peer', agent: 'codex', agentSessionId: 'native-secret',
    } })
    const result = await get(app, '/signatures/resume-kind-owl-abc123')
    expect(result.status).toBe(200)
    expect(result.body).toEqual({
      signature: '@resume-kind-owl-abc123',
      resumeId: 'resume-kind-owl-abc123',
      workspaceId: 'ws-peer',
      agent: 'codex',
      resumable: true,
    })
    expect(JSON.stringify(result.body)).not.toContain('native-secret')
  })
})

async function post(app: any, path: string, body?: unknown) {
  const res = await app.request(path, {
    method: 'POST',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, body: json as any };
}

async function patch(app: any, path: string, body?: unknown) {
  const res = await app.request(path, {
    method: 'PATCH',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json as any };
}

async function put(app: any, path: string, body?: unknown) {
  const res = await app.request(path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

async function del(app: any, path: string) {
  const res = await app.request(path, { method: 'DELETE' });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

describe('Workspace lifecycle routes', () => {
  it('lists departed Workspaces and restores one through the lifecycle manager', async () => {
    const lifecycle = {
      listDeparted: vi.fn(() => [{ id: 'ws-old', lifecycle: 'departed' }]),
      restore: vi.fn(async () => ({ ok: true, workspace: { id: 'ws-old', lifecycle: 'active' }, assessment: {} })),
      assess: vi.fn(), offboard: vi.fn(), purge: vi.fn(),
    };
    const { app } = build({ lifecycle });
    expect(await get(app, '/departed')).toMatchObject({
      status: 200,
      body: { workspaces: [{ id: 'ws-old', lifecycle: 'departed' }] },
    });
    expect((await post(app, '/departed/ws-old/restore')).status).toBe(200);
    expect(lifecycle.restore).toHaveBeenCalledWith('ws-old');
  });

  it('maps a live-run offboarding blocker to 409 without deleting state', async () => {
    const lifecycle = {
      listDeparted: vi.fn(), restore: vi.fn(), assess: vi.fn(), purge: vi.fn(),
      offboard: vi.fn(async () => ({
        ok: false, code: 'blocked', message: '1 headless run is still active',
        assessment: { canOffboard: false },
      })),
    };
    const { app } = build({ lifecycle });
    const result = await del(app, '/ws-1');
    expect(result).toMatchObject({
      status: 409,
      body: { error: 'blocked', assessment: { canOffboard: false } },
    });
  });

  it('purges only through the departed route', async () => {
    const lifecycle = {
      listDeparted: vi.fn(), restore: vi.fn(), assess: vi.fn(), offboard: vi.fn(),
      purge: vi.fn(async () => ({ ok: true, workspace: { id: 'ws-old', lifecycle: 'purged' }, assessment: {} })),
    };
    const { app } = build({ lifecycle });
    expect((await del(app, '/departed/ws-old')).status).toBe(200);
    expect(lifecycle.purge).toHaveBeenCalledWith('ws-old');
  });
});

describe('Zero-Git Alice Harness Skill sync & Managed omp routes', () => {
  it('validates Skill projection sync actions and rejects unknown skills or busy workspaces', async () => {
    const manager = {
      projectHarnessCatalog: vi.fn(async () => ({ version: '1.0.0', skills: [], workspaces: [], commands: {} })),
      skillProjection: vi.fn(async () => ({ name: 'alice', files: [] })),
      harnessStatus: vi.fn(async () => ({ appliedVersion: '1.0.0', availableVersion: '1.0.0' })),
      configureHarness: vi.fn(async () => undefined),
      syncWorkspace: vi.fn(async () => ({ status: 'updated', fromVersion: '1.0.0', toVersion: '2.0.0', changedPaths: ['.agents/skills/alice/SKILL.md'] })),
    };
    const { app } = build({ aliceHarness: manager });
    expect((await post(app, '/ws-1/alice-harness/sync', { projection: { skill: 'alice', action: 'restore' } })).status).toBe(200);
    expect(manager.syncWorkspace).toHaveBeenCalledWith('ws-1', { skill: 'alice', action: 'restore' });
    expect((await post(app, '/ws-1/alice-harness/sync', { projection: { skill: 'other', action: 'restore' } })).status).toBe(400);
    expect((await post(app, '/ws-1/alice-harness/sync', { projection: { skill: 'alice', action: 'delete-everything' } })).status).toBe(400);
    expect(manager.syncWorkspace).toHaveBeenCalledTimes(1);

    manager.syncWorkspace.mockRejectedValueOnce(new AliceHarnessError('busy', 'Workspace is busy'));
    expect((await post(app, '/ws-1/alice-harness/sync', {})).status).toBe(409);
  });

  it('serves Managed omp status, install, check, dismiss-offer, and stop endpoints', async () => {
    const { app, managedOmp } = build();
    expect((await get(app, '/omp/status')).status).toBe(200);
    expect(managedOmp.status).toHaveBeenCalledOnce();
    expect((await post(app, '/omp/install', {})).status).toBe(200);
    expect(managedOmp.installOrUpdate).toHaveBeenCalledOnce();
    expect((await post(app, '/omp/check', {})).status).toBe(200);
    expect(managedOmp.checkForUpdates).toHaveBeenCalledOnce();
    expect((await post(app, '/omp/dismiss-offer', {})).status).toBe(200);
    expect(managedOmp.dismissOffer).toHaveBeenCalledOnce();
    expect((await post(app, '/omp/stop', {})).status).toBe(200);
    expect(managedOmp.stopManaging).toHaveBeenCalledOnce();
  });
});

describe('Workspace Harness source upgrade routes', () => {
  it.each(['auto-quant-v2', 'auto-prediction'])('keeps upstream %s candidates reviewable without automatic-apply permission', async (template) => {
    const { app, sourceUpgrades } = build({ meta: { id: 'ws-1', dir: '/w', template } });
    await get(app, '/ws-1/source-upgrade?targetVersion=v2.0.0');
    expect(sourceUpgrades.plan).toHaveBeenCalledWith('ws-1', true, 'v2.0.0');
    expect(sourceUpgrades.apply).not.toHaveBeenCalled();
    await post(app, '/ws-1/source-upgrade', { planDigest: 'reviewed', targetVersion: 'v2.0.0' });
    expect(sourceUpgrades.apply).toHaveBeenCalledWith('ws-1', true, {
      planDigest: 'reviewed', targetVersion: 'v2.0.0',
    });
  });

  it('uses the same reviewed source plan contract for AQ and AP workspaces', async () => {
    const sourceUpgrades = {
      plan: vi.fn(async () => ({
        workspaceId: 'ws-1', planDigest: 'source-digest-1', toVersion: 'v1.1.0', verified: true,
      })),
      apply: vi.fn(async () => ({
        workspaceId: 'ws-1', fromVersion: 'v1.0.0', toVersion: 'v1.1.0', commit: 'source123', verified: true,
      })),
    };
    const { app } = build({ sourceUpgrades });

    expect(await get(app, '/ws-1/source-upgrade')).toMatchObject({
      status: 200,
      body: { plan: { planDigest: 'source-digest-1', verified: true } },
    });
    const applied = await post(app, '/ws-1/source-upgrade', {
      planDigest: 'source-digest-1',
      targetVersion: 'v1.1.0',
    });
    expect(applied.status).toBe(200);
    expect(sourceUpgrades.plan).toHaveBeenCalledWith('ws-1', false, undefined);
    expect(sourceUpgrades.apply).toHaveBeenCalledWith('ws-1', false, {
      planDigest: 'source-digest-1',
      targetVersion: 'v1.1.0',
    });
  });

  it('returns the refreshed source plan when the reviewed digest is stale', async () => {
    const refreshed = { workspaceId: 'ws-1', planDigest: 'source-digest-2' } as any;
    const sourceUpgrades = {
      plan: vi.fn(),
      apply: vi.fn(async () => {
        throw new HarnessSourceUpgradeError('stale_plan', 'Review again.', refreshed);
      }),
    };
    const { app } = build({ sourceUpgrades });
    const result = await post(app, '/ws-1/source-upgrade', {
      planDigest: 'source-digest-1',
      targetVersion: 'v1.1.0',
    });
    expect(result).toMatchObject({
      status: 409,
      body: { error: 'stale_plan', plan: { planDigest: 'source-digest-2' } },
    });
  });
});

describe('Workspace absorb routes', () => {
  it('previews a direction and passes only supported conflict resolutions', async () => {
    const workspaceAbsorbs = {
      plan: vi.fn(async () => ({
        source: { id: 'ws-2', tag: 'source' }, target: { id: 'ws-1', tag: 'target' },
        planDigest: 'absorb-digest-1',
      })),
      apply: vi.fn(async () => ({
        sourceWorkspaceId: 'ws-2', targetWorkspaceId: 'ws-1', commit: 'abc123',
        changedPaths: ['research/new.md'], skippedPaths: [], departedDir: '/departed/ws-2',
      })),
    };
    const { app } = build({ workspaceAbsorbs });

    expect(await get(app, '/ws-1/absorb/ws-2')).toMatchObject({
      status: 200,
      body: { plan: { planDigest: 'absorb-digest-1' } },
    });
    const applied = await post(app, '/ws-1/absorb/ws-2', {
      planDigest: 'absorb-digest-1',
      resolutions: {
        'research/a.md': 'both',
        'research/b.md': 'source',
        'research/c.md': 'target',
        'research/d.md': 'delete',
      },
    });
    expect(applied.status).toBe(200);
    expect(workspaceAbsorbs.apply).toHaveBeenCalledWith({
      targetWorkspaceId: 'ws-1',
      sourceWorkspaceId: 'ws-2',
      planDigest: 'absorb-digest-1',
      resolutions: {
        'research/a.md': 'both',
        'research/b.md': 'source',
        'research/c.md': 'target',
      },
    });
  });

  it('returns a refreshed plan when the reviewed digest is stale', async () => {
    const refreshed = { source: { id: 'ws-2' }, target: { id: 'ws-1' }, planDigest: 'new' } as any;
    const workspaceAbsorbs = {
      plan: vi.fn(),
      apply: vi.fn(async () => {
        throw new WorkspaceAbsorbError(
          'stale_plan',
          'One Workspace changed after preview.',
          refreshed,
        );
      }),
    };
    const { app } = build({ workspaceAbsorbs });
    const result = await post(app, '/ws-1/absorb/ws-2', { planDigest: 'old' });
    expect(result).toMatchObject({
      status: 409,
      body: { error: 'stale_plan', plan: { planDigest: 'new' } },
    });
  });
});

describe('PATCH /:id/metadata', () => {
  it('writes workspace-owned display metadata without changing launcher identity', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workspace-route-meta-'));
    try {
      const meta = { id: 'ws-1', tag: 'aapl-q1', dir };
      const { app } = build({ meta });

      const r = await patch(app, '/ws-1/metadata', { displayName: 'AAPL earnings review' });
      expect(r.status).toBe(200);
      expect(r.body.workspace).toMatchObject({
        id: 'ws-1',
        tag: 'aapl-q1',
        displayName: 'AAPL earnings review',
      });

      const readBack = await readWorkspaceMetadata(dir);
      expect(readBack).toEqual({ ok: true, metadata: { displayName: 'AAPL earnings review' } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('ignores attempts to smuggle registry fields into workspace metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workspace-route-meta-'));
    try {
      const { app } = build({ meta: { id: 'ws-1', tag: 'stable-tag', dir } });
      const r = await patch(app, '/ws-1/metadata', { displayName: 'Nice label', id: 'different' });

      expect(r.status).toBe(200);
      expect(r.body.workspace.id).toBe('ws-1');
      expect(r.body.workspace.tag).toBe('stable-tag');
      expect(r.body.workspace.displayName).toBe('Nice label');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects runtime preferences in display metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workspace-route-runtime-'));
    try {
      const { app } = build({ meta: { id: 'ws-1', tag: 'stable-tag', dir } });
      expect((await patch(app, '/ws-1/metadata', { defaultAgent: 'codex' })).status).toBe(400);
      expect(await readWorkspaceMetadata(dir)).toEqual({ ok: false, reason: 'absent' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects utility and unknown adapters as a Workspace default runtime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workspace-route-runtime-'));
    try {
      const shell = { id: 'shell', kind: 'utility', capabilities: {} };
      const { app } = build({
        meta: { id: 'ws-1', tag: 'stable-tag', dir },
        adapters: { shell },
      });

      expect((await patch(app, '/ws-1/metadata', { defaultAgent: 'shell' })).status).toBe(400);
      expect((await patch(app, '/ws-1/metadata', { defaultAgent: 'future-runtime' })).status).toBe(400);
      expect(await readWorkspaceMetadata(dir)).toEqual({ ok: false, reason: 'absent' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('PUT /:id/runtime-settings', () => {
  it('persists secret-free fixed defaults without replacing recent history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workspace-route-ai-preferences-'));
    try {
      const codex = {
        id: 'codex',
        capabilities: { headless: true },
        composeHeadlessCommand: () => [],
      };
      const { app } = build({ meta: { id: 'ws-1', tag: 'stable-tag', dir }, adapters: { codex } });
      const saved = await put(app, '/ws-1/runtime-settings', {
        interactive: { defaultAgent: null, agents: {} },
        headless: {
          defaultAgent: 'codex',
          agents: {
            codex: { accessMode: 'native', model: 'gpt-5.6-terra', reasoningEffort: 'low' },
          },
        },
      });
      expect(saved.status).toBe(200);
      expect(saved.body.settings.runtime.headless).toMatchObject({
        defaultAgent: 'codex',
        agents: { codex: { accessMode: 'native', model: 'gpt-5.6-terra', reasoningEffort: 'low' } },
        recent: { agents: {} },
      });
      expect(await readWorkspaceRuntimeSettings(dir)).toMatchObject({
        ok: true,
        settings: { version: 3, runtime: { headless: { defaultAgent: 'codex' } } },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects non-headless runtimes for headless launches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'workspace-route-ai-preferences-'));
    try {
      const pi = { id: 'pi', capabilities: { headless: false } };
      const { app } = build({ meta: { id: 'ws-1', dir }, adapters: { pi } });
      const result = await put(app, '/ws-1/runtime-settings', {
        interactive: { defaultAgent: null, agents: {} },
        headless: { defaultAgent: 'pi', agents: {} },
      });
      expect(result).toMatchObject({ status: 400, body: { error: 'invalid_agent' } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('agent runtime readiness routes', () => {
  it('GET returns the cached snapshot without triggering a probe', async () => {
    const { app, getAgentRuntimeReadiness, probeAgentRuntimeReadiness } = build();
    const res = await app.request('/agent-runtime-readiness');
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.overallReady).toBe(false);
    expect(getAgentRuntimeReadiness).toHaveBeenCalledOnce();
    expect(probeAgentRuntimeReadiness).not.toHaveBeenCalled();
  });

  it('POST /probe runs all runtimes by default or one requested runtime', async () => {
    const { app, probeAgentRuntimeReadiness } = build();
    const all = await post(app, '/agent-runtime-readiness/probe', {});
    const one = await post(app, '/agent-runtime-readiness/probe', { agent: 'claude' });

    expect(all.status).toBe(200);
    expect(all.body.overallReady).toBe(true);
    expect(one.status).toBe(200);
    expect(probeAgentRuntimeReadiness).toHaveBeenNthCalledWith(1, undefined);
    expect(probeAgentRuntimeReadiness).toHaveBeenNthCalledWith(2, 'claude');
  });

  it('POST /probe rejects unknown or utility agents before probing', async () => {
    const shell = { id: 'shell', kind: 'utility', capabilities: {} };
    const { app, probeAgentRuntimeReadiness } = build({ adapters: { shell } });
    const unknown = await post(app, '/agent-runtime-readiness/probe', { agent: 'ghost' });
    const utility = await post(app, '/agent-runtime-readiness/probe', { agent: 'shell' });

    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe('unknown_agent');
    expect(utility.status).toBe(400);
    expect(utility.body.error).toBe('unknown_agent');
    expect(probeAgentRuntimeReadiness).not.toHaveBeenCalled();
  });
});

describe('POST /:id/headless', () => {
  it('404 on a malformed workspace id', async () => {
    const { app } = build();
    expect((await post(app, '/bad.id/headless', { prompt: 'x' })).status).toBe(404);
  });

  it('400 prompt_required on empty or whitespace-only prompt', async () => {
    const { app } = build();
    expect((await post(app, '/ws-1/headless', { prompt: '' })).body.error).toBe('prompt_required');
    expect((await post(app, '/ws-1/headless', { prompt: '   ' })).body.error).toBe('prompt_required');
  });

  it('400 prompt_too_long over 16000 chars', async () => {
    const { app } = build();
    expect((await post(app, '/ws-1/headless', { prompt: 'a'.repeat(16001) })).body.error).toBe('prompt_too_long');
  });

  it('404 workspace_not_found for an unknown workspace', async () => {
    const { app } = build();
    const r = await post(app, '/ws-nope/headless', { prompt: 'x' });
    expect(r.status).toBe(404);
    expect(r.body.error).toBe('workspace_not_found');
  });

  it('400 unknown_agent when the agent is not a registered adapter', async () => {
    const { app } = build();
    expect((await post(app, '/ws-1/headless', { prompt: 'x', agent: 'ghost' })).body.error).toBe('unknown_agent');
  });

  it('accepts a registered headless agent without a Workspace allowlist', async () => {
    const codex = { id: 'codex', capabilities: { headless: true }, composeHeadlessCommand: () => [] };
    const { app } = build({
      meta: { id: 'ws-1', dir: '/w' },
      adapters: { claude: { id: 'claude', capabilities: { headless: true } }, codex },
    });
    expect((await post(app, '/ws-1/headless', { prompt: 'x', agent: 'codex' })).status).toBe(202);
  });

  it('400 no_headless when the resolved adapter has no headless mode', async () => {
    const shell = { id: 'shell', capabilities: {} };
    const { app } = build({ meta: { id: 'ws-1', dir: '/w' }, adapters: { shell }, resolveTo: shell });
    expect((await post(app, '/ws-1/headless', { prompt: 'x', agent: 'shell' })).body.error).toBe('no_headless');
  });

  it('enables the watchdog only for an explicit timeoutMs', async () => {
    const { app, executeDispatch } = build();
    await post(app, '/ws-1/headless', { prompt: 'x', timeoutMs: 42_000 });
    expect(executeDispatch).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'x',
      { kind: 'user', entry: 'headless-api' },
      42_000,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { kind: 'headless', surface: 'api' },
    );
    await post(app, '/ws-1/headless', { prompt: 'x' });
    expect(executeDispatch).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      'x',
      { kind: 'user', entry: 'headless-api' },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { kind: 'headless', surface: 'api' },
    );
  });

  it('continues a headless conversation by product resumeId only', async () => {
    const { app, executeDispatch } = build({
      resumeIdentity: {
        resumeId: 'resume-1', wsId: 'ws-1', agent: 'claude', agentSessionId: 'native-hidden',
      },
    });
    const response = await post(app, '/ws-1/headless', { prompt: 'follow up', resumeId: 'resume-1' });
    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ taskId: 'task-1', resumeId: 'resume-1' });
    expect(executeDispatch).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), 'follow up', { kind: 'user', entry: 'headless-api' }, undefined, undefined, 'resume-1',
    );
  });

  it('stamps headless birth when allocating a fresh product Session', async () => {
    const { app, executeDispatch } = build();
    await post(app, '/ws-1/headless', { prompt: 'one-shot' });
    expect(executeDispatch).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'one-shot',
      { kind: 'user', entry: 'headless-api' },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { kind: 'headless', surface: 'api' },
    );
  });

  it('does not allow wait:true to bypass recorded resume lineage', async () => {
    const { app, executeDispatch } = build({
      resumeIdentity: { resumeId: 'resume-1', wsId: 'ws-1', agent: 'claude' },
    });
    const response = await post(app, '/ws-1/headless', {
      prompt: 'follow up', resumeId: 'resume-1', wait: true,
    });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('resume_requires_async');
    expect(executeDispatch).not.toHaveBeenCalled();
  });

  it('async by default → 202 + taskId, dispatches in the background', async () => {
    const { app, executeDispatch, executeWait } = build();
    const r = await post(app, '/ws-1/headless', { prompt: 'do the thing' });
    expect(r.status).toBe(202);
    expect(r.body.taskId).toBe('task-1');
    expect(r.body.status).toBe('running');
    expect(executeDispatch).toHaveBeenCalledOnce();
    expect(executeWait).not.toHaveBeenCalled(); // async path doesn't await the run
  });

  it('wait:true → 200 + the full sync result', async () => {
    const { app, executeWait, executeDispatch } = build();
    const r = await post(app, '/ws-1/headless', { prompt: 'do the thing', wait: true });
    expect(r.status).toBe(200);
    expect(r.body.exitCode).toBe(0);
    expect(executeWait).toHaveBeenCalledOnce();
    expect(executeDispatch).not.toHaveBeenCalled();
  });

  it('429 when the concurrency cap is hit', async () => {
    const dispatch = vi.fn(async () => {
      throw new HeadlessCapacityError(8);
    });
    const { app } = build({ dispatch });
    const r = await post(app, '/ws-1/headless', { prompt: 'x' });
    expect(r.status).toBe(429);
    expect(r.body.error).toBe('capacity');
  });
});

describe('POST /:id/headless/:taskId/session', () => {
  function buildHeadlessSession(opts: { task?: any } = {}) {
    const records = new Map<string, any>();
    const live = new Map<string, any>();
    const adapter = {
      id: 'codex',
      namePrefix: 'x',
      capabilities: { resumeById: true, resumeLast: true },
      lifecycle: { prepareWorkspace: vi.fn(async () => {}) },
      sessionRuntime: emptyAgentSessionRuntime,
    };
    const task = opts.task ?? {
      taskId: 'run-1',
      resumeId: 'resume-run-1',
      wsId: 'ws-1',
      agent: 'codex',
      prompt: 'Investigate the earnings anomaly',
      status: 'done',
      agentSessionId: '019eb75e-0b1b-7fa2',
    };
    const spawn = vi.fn((_wsId: string, ctx: any) => {
      const session = {
        recordId: ctx.recordId,
        wsId: 'ws-1',
        name: ctx.recordName,
        pid: 4242,
        startedAt: 123,
        agentSessionId: '019eb75e-0b1b-7fa2',
      };
      live.set(ctx.recordId, session);
      return session;
    });
    const sessionRegistry = {
      ensureLoaded: vi.fn(async () => {}),
      findByResumeId: (_wsId: string, resumeId: string) =>
        Array.from(records.values()).find((record) => record.resumeId === resumeId),
      findBySourceRunId: (_wsId: string, runId: string) =>
        Array.from(records.values()).find((record) => record.sourceRunId === runId),
      findById: (id: string) => records.get(id),
      nextName: () => 'x1',
      create: vi.fn(async (record: any) => { records.set(record.id, record); }),
      get: (_wsId: string, id: string) => records.get(id),
      remove: vi.fn(async (_wsId: string, id: string) => records.delete(id)),
    };
    const resumeRecords = new Map<string, any>();
    if (task.resumeId) {
      resumeRecords.set(task.resumeId, {
        resumeId: task.resumeId,
        wsId: task.wsId ?? 'ws-1',
        agent: task.agent ?? 'codex',
        agentSessionId: task.agentSessionId ?? '019eb75e-0b1b-7fa2',
        latestTaskId: task.taskId,
        runtimeBinding: { version: 1, credential: { source: 'native' } },
      });
    }
    let coordinatorTail: Promise<unknown> = Promise.resolve();
    const sessionCoordinator = {
      ensure: vi.fn((input: any) => {
        const operation = coordinatorTail.then(async () => {
          const prior = resumeRecords.get(input.resumeId) ?? {};
          const identity = { ...prior, ...input, resumeId: input.resumeId ?? 'resume-created' };
          resumeRecords.set(identity.resumeId, identity);
          const existing = sessionRegistry.findByResumeId(input.wsId, identity.resumeId);
          if (existing) {
            Object.assign(existing, { state: input.state, surface: input.surface });
            return { identity, session: existing, created: false };
          }
          const record = {
            id: 'codex-test-session',
            resumeId: identity.resumeId,
            wsId: input.wsId,
            agent: input.agent,
            name: 'x1',
            createdAt: '2026-07-12T00:00:00.000Z',
            lastActiveAt: '2026-07-12T00:00:00.000Z',
            state: input.state,
            surface: input.surface,
            ...(input.fallbackTitle ? { fallbackTitle: input.fallbackTitle } : {}),
            ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
            ...(input.agentSessionId
              ? { resumeHint: { kind: 'agent-session-id', value: input.agentSessionId } }
              : {}),
          };
          await sessionRegistry.create(record);
          return { identity, session: record, created: true };
        });
        coordinatorTail = operation.then(() => undefined, () => undefined);
        return operation;
      }),
      transition: vi.fn(async (input: any) => {
        const record = sessionRegistry.findByResumeId(input.wsId, input.resumeId);
        if (!record) throw new Error('missing test SessionRecord');
        Object.assign(record, { state: input.state, surface: input.surface });
        return record;
      }),
    };
    const svc = {
      registry: { get: (id: string) => id === 'ws-1' ? { id, dir: '/w' } : undefined },
      headlessTasks: {
        get: (id: string) => id === task.taskId ? task : null,
        latestForResumeId: (resumeId: string) => resumeId === task.resumeId ? task : null,
      },
      sessionRegistry,
      sessionCoordinator,
      resumeRegistry: {
        get: (id: string) => resumeRecords.get(id) ?? null,
        ensure: vi.fn(async (input: any) => {
          const prior = resumeRecords.get(input.resumeId) ?? {};
          const record = { ...prior, ...input, resumeId: input.resumeId ?? 'resume-created' };
          resumeRecords.set(record.resumeId, record);
          return record;
        }),
      },
      adapters: { get: (id: string) => id === 'codex' ? adapter : undefined },
      resolveAdapter: () => adapter,
      getAgentRuntimeReadiness: () => ({
        agents: { codex: { ready: true, source: 'global-login' } },
      }),
      config: { launcherRepoRoot: '/repo' },
      pool: { get: (id: string) => live.get(id), spawn },
      isResumeActive: vi.fn(() => false),
    } as unknown as WorkspaceService;
    return { app: createWorkspaceRoutes(installExecutionFixture(svc)), records, spawn };
  }

  it('returns one persistent Session and reuses it on repeated opens', async () => {
    const { app, records, spawn } = buildHeadlessSession();
    const first = await post(app, '/ws-1/headless/run-1/session');
    const second = await post(app, '/ws-1/headless/run-1/session');

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.session.id).toBe(first.body.session.id);
    expect(spawn).toHaveBeenCalledOnce();
    expect(Array.from(records.values())[0]).toMatchObject({
      sourceRunId: 'run-1',
      resumeId: 'resume-run-1',
      fallbackTitle: 'Investigate the earnings anomaly',
      resumeHint: { kind: 'agent-session-id', value: '019eb75e-0b1b-7fa2' },
    });
  });

  it('coalesces simultaneous opens so one native conversation gets one Session', async () => {
    const { app, spawn } = buildHeadlessSession();
    const [first, second] = await Promise.all([
      post(app, '/ws-1/headless/run-1/session'),
      post(app, '/ws-1/headless/run-1/session'),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.session.id).toBe(second.body.session.id);
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('opens the same conversation directly by resumeId without a native id in the request', async () => {
    const { app, records } = buildHeadlessSession();
    const opened = await post(app, '/ws-1/resumes/resume-run-1/session', {
      title: 'Durable Inbox report',
    });

    expect(opened.status).toBe(201);
    expect(opened.body.session).toMatchObject({
      sourceRunId: 'run-1',
      resumeId: 'resume-run-1',
      runtime: { credentialSource: 'native' },
    });
    expect(Array.from(records.values())[0]).toMatchObject({
      fallbackTitle: 'Durable Inbox report',
    });
  });

  it('does not resume a headless run while it is still writing the conversation', async () => {
    const { app, spawn } = buildHeadlessSession({
      task: {
        taskId: 'run-1',
        resumeId: 'resume-run-1',
        wsId: 'ws-1',
        agent: 'codex',
        prompt: 'Still running',
        status: 'running',
        agentSessionId: '019eb75e-0b1b-7fa2',
      },
    });
    const opened = await post(app, '/ws-1/headless/run-1/session');

    expect(opened.status).toBe(409);
    expect(opened.body.error).toBe('run_still_running');
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('PUT /:id/resumes/:resumeId/runtime', () => {
  const resumeIdentity = {
    resumeId: 'resume-issue-owner',
    wsId: 'ws-1',
    agent: 'claude',
    lifecycle: 'active' as const,
  };
  const adapter = {
    id: 'claude',
    displayName: 'Claude Code',
    capabilities: {
      aiProvider: {
        credentialSource: 'runtime-or-workspace',
        wirePreference: ['anthropic'],
      },
    },
    sessionRuntime: emptyAgentSessionRuntime,
  };

  it('replaces credential, model, and effort on an idle headless Session', async () => {
    const { app, replaceRuntimeBinding } = build({
      resumeIdentity,
      adapters: { claude: adapter },
    });

    const result = await put(app, '/ws-1/resumes/resume-issue-owner/runtime', {
      credentialSource: 'native',
      model: 'claude-sonnet-4-5',
      reasoningEffort: 'low',
    });

    expect(result).toMatchObject({
      status: 200,
      body: {
        resumeId: 'resume-issue-owner',
        agent: 'claude',
        runtime: {
          credentialSource: 'native',
          model: 'claude-sonnet-4-5',
          reasoningEffort: 'low',
        },
      },
    });
    expect(replaceRuntimeBinding).toHaveBeenCalledWith(expect.objectContaining({
      resumeId: 'resume-issue-owner',
      agent: 'claude',
      runtimeBinding: {
        version: 1,
        credential: { source: 'native' },
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'low',
      },
    }));
  });

  it('rejects edits while a headless turn is running', async () => {
    const { app, replaceRuntimeBinding } = build({
      resumeIdentity,
      adapters: { claude: adapter },
      runningHeadless: { taskId: 'task-1', status: 'running', resumeId: 'resume-issue-owner' },
    });

    const result = await put(app, '/ws-1/resumes/resume-issue-owner/runtime', {
      credentialSource: 'native',
    });

    expect(result).toMatchObject({ status: 409, body: { error: 'session_busy' } });
    expect(replaceRuntimeBinding).not.toHaveBeenCalled();
  });

  it('rejects edits while the interactive Session is running', async () => {
    const { app, replaceRuntimeBinding } = build({
      resumeIdentity,
      adapters: { claude: adapter },
      sessionRecord: {
        id: 'claude-sunny-amber-spring',
        resumeId: 'resume-issue-owner',
        wsId: 'ws-1',
        agent: 'claude',
        state: 'running',
      },
      poolLive: { pid: 42 },
    });

    const result = await put(app, '/ws-1/resumes/resume-issue-owner/runtime', {
      credentialSource: 'native',
    });

    expect(result).toMatchObject({ status: 409, body: { error: 'session_busy' } });
    expect(replaceRuntimeBinding).not.toHaveBeenCalled();
  });

  it('rejects a missing resume identity', async () => {
    const { app, replaceRuntimeBinding } = build({
      adapters: { claude: adapter },
    });

    const result = await put(app, '/ws-1/resumes/resume-missing/runtime', {
      credentialSource: 'native',
    });

    expect(result).toMatchObject({ status: 404, body: { error: 'resume_not_found' } });
    expect(replaceRuntimeBinding).not.toHaveBeenCalled();
  });
});

describe('PUT /:id/sessions/:sid/runtime', () => {
  const TOKEN = 'claude-sunny-amber-spring';
  const pausedRecord = {
    id: TOKEN,
    resumeId: 'resume-session-runtime',
    wsId: 'ws-1',
    agent: 'claude',
    name: 'c1',
    createdAt: '2026-08-11T00:00:00.000Z',
    lastActiveAt: '2026-08-11T00:01:00.000Z',
    state: 'paused',
    surface: 'terminal',
  };
  const adapter = {
    id: 'claude',
    displayName: 'Claude Code',
    capabilities: {
      aiProvider: {
        credentialSource: 'runtime-or-workspace',
        wirePreference: ['anthropic'],
      },
    },
    sessionRuntime: emptyAgentSessionRuntime,
  };

  it('replaces the persisted binding for a paused Session without resuming it', async () => {
    const { app, replaceRuntimeBinding } = build({
      sessionRecord: pausedRecord,
      adapters: { claude: adapter },
    });

    const result = await put(app, `/ws-1/sessions/${TOKEN}/runtime`, {
      credentialSource: 'native',
      model: 'claude-sonnet-4-5',
      reasoningEffort: 'low',
    });

    expect(result).toMatchObject({
      status: 200,
      body: {
        session: {
          id: TOKEN,
          state: 'paused',
          runtime: {
            credentialSource: 'native',
            model: 'claude-sonnet-4-5',
            reasoningEffort: 'low',
          },
        },
      },
    });
    expect(replaceRuntimeBinding).toHaveBeenCalledWith(expect.objectContaining({
      resumeId: 'resume-session-runtime',
      runtimeBinding: {
        version: 1,
        credential: { source: 'native' },
        model: 'claude-sonnet-4-5',
        reasoningEffort: 'low',
      },
    }));
  });

  it('rejects edits while the Session is running', async () => {
    const { app, replaceRuntimeBinding } = build({
      sessionRecord: { ...pausedRecord, state: 'running' },
      adapters: { claude: adapter },
      poolLive: { pid: 42 },
    });

    const result = await put(app, `/ws-1/sessions/${TOKEN}/runtime`, {
      credentialSource: 'native',
    });

    expect(result).toMatchObject({ status: 409, body: { error: 'session_not_paused' } });
    expect(replaceRuntimeBinding).not.toHaveBeenCalled();
  });

  it('requires a saved credential when vault management is selected', async () => {
    const { app, replaceRuntimeBinding } = build({
      sessionRecord: pausedRecord,
      adapters: { claude: adapter },
    });

    const result = await put(app, `/ws-1/sessions/${TOKEN}/runtime`, {
      credentialSource: 'vault',
    });

    expect(result).toMatchObject({ status: 400, body: { error: 'bad_request' } });
    expect(replaceRuntimeBinding).not.toHaveBeenCalled();
  });
});

describe('POST /:id/sessions/:sid/resume — concurrent coalescing (ANG-120)', () => {
  const TOKEN = 'claude-calm-amber-river';

  function buildResume(workspaceId = 'ws-1', resolverOnly = false, adapterOverride?: any) {
    const session = {
      recordId: TOKEN,
      wsId: workspaceId,
      name: 'c1',
      pid: 4242,
      startedAt: 1,
      waitForFirstExit: vi.fn(async () => null), // stays up
    };
    let live: unknown = undefined; // what pool.get returns; set once spawned
    const spawn = vi.fn(() => {
      live = session;
      return session;
    });
    const adapter = adapterOverride ?? {
      id: 'claude',
      capabilities: { resumeById: true, resumeLast: false },
      sessionRuntime: emptyAgentSessionRuntime,
    };
    const record = {
      id: TOKEN,
      resumeId: 'resume-aid',
      wsId: workspaceId,
      agent: adapter.id,
      name: 'c1',
      state: 'paused',
      resumeHint: { kind: 'agent-session-id', value: 'aid' },
    };
    const svc = {
      sessionRegistry: { get: () => record, update: vi.fn(async () => {}) },
      resumeRegistry: {
        get: () => ({
          agentSessionId: 'aid',
          runtimeBinding: { version: 1, credential: { source: 'native' } },
        }),
        ensure: vi.fn(async (input: any) => input),
      },
      pool: { get: () => live, spawn, disposeToken: vi.fn() },
      registry: { get: () => resolverOnly ? undefined : ({ id: workspaceId, dir: '/w' }) },
      resolveRuntimeWorkspace: resolverOnly
        ? () => ({ id: workspaceId, dir: '/w' })
        : undefined,
      adapters: { get: () => adapter },
      computeSpawnPlan: () => ({
        spawnCwd: '/w',
        envPWD: '/w',
        transcriptDir: null,
        projectKey: 'k',
        composedCommand: ['claude'],
        resumeMode: 'by-id',
        nativeSessionId: 'aid',
      }),
      config: { launcherRepoRoot: '/repo' },
      recordAgentRuntime: vi.fn(async () => undefined),
    } as unknown as WorkspaceService;
    return { app: createWorkspaceRoutes(installExecutionFixture(svc)), spawn, svc };
  }

  it('two simultaneous resumes spawn the agent exactly once', async () => {
    const { app, spawn } = buildResume();
    const path = `/ws-1/sessions/${TOKEN}/resume`;
    const [a, b] = await Promise.all([post(app, path), post(app, path)]);

    expect(spawn).toHaveBeenCalledOnce(); // no double-spawn racing one transcript
    // both succeed: one really resumed, the other coalesced to alreadyRunning
    expect(a.body.ok).toBe(true);
    expect(b.body.ok).toBe(true);
    expect([a.body, b.body].filter((x) => x.alreadyRunning)).toHaveLength(1);
  });

  it('resumes a native Commander runtime through the reserved runtime resolver', async () => {
    const { app, spawn } = buildResume('commander', true);
    const result = await post(app, `/commander/sessions/${TOKEN}/resume`);

    expect(result.body.ok).toBe(true);
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('resumes a native-login runtime with an empty Workspace config without injecting a vault credential', async () => {
    const opencode = {
      id: 'opencode',
      capabilities: {
        resumeById: true,
        resumeLast: false,
        aiProvider: {
          credentialSource: 'runtime-or-workspace',
          wirePreference: ['openai-chat'],
        },
      },
      readAiConfig: vi.fn(async () => null),
      writeAiConfig: vi.fn(async () => {}),
      sessionRuntime: emptyAgentSessionRuntime,
    };
    const { app, spawn } = buildResume('ws-1', false, opencode);

    const result = await post(app, `/ws-1/sessions/${TOKEN}/resume`);

    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(opencode.readAiConfig).not.toHaveBeenCalled();
    expect(opencode.writeAiConfig).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledWith('ws-1', expect.objectContaining({
      sessionRuntime: expect.objectContaining({
        binding: { version: 1, credential: { source: 'native' } },
      }),
    }));
  });

  it('records TUI occupancy when Play resumes a paused Session', async () => {
    const { app, svc } = buildResume();
    const result = await post(app, `/ws-1/sessions/${TOKEN}/resume`);

    expect(result.status).toBe(200);
    expect(svc.recordAgentRuntime).toHaveBeenCalledWith('runtime.started', {
      workspaceId: 'ws-1',
      resumeId: 'resume-aid',
      agent: 'claude',
      sessionRecordId: TOKEN,
      surface: 'terminal',
      cause: { kind: 'ui' },
    });
  });

  it('records a TUI spawn failure when resume dies in the startup window', async () => {
    const { app, spawn, svc } = buildResume();
    spawn.mockImplementationOnce(() => ({
      recordId: TOKEN,
      wsId: 'ws-1',
      name: 'c1',
      pid: 4242,
      startedAt: 1,
      waitForFirstExit: vi.fn(async () => ({ code: 1, signal: null })),
    } as never));

    const result = await post(app, `/ws-1/sessions/${TOKEN}/resume`);

    expect(result.status).toBe(500);
    expect(result.body.error).toBe('resume_failed');
    expect(svc.recordAgentRuntime).toHaveBeenCalledWith('runtime.spawn_failed', expect.objectContaining({
      workspaceId: 'ws-1',
      resumeId: 'resume-aid',
      surface: 'terminal',
      cause: { kind: 'ui' },
    }));
  });
});

describe('Web surface routes', () => {
  const TOKEN = 'pi-calm-amber-river';

  function buildWeb(agent = 'pi', capabilities: Record<string, unknown> = { resumeById: true, web: { wire: 'pi-rpc', permissionPrompts: false, freshSession: true } }) {
    const order: string[] = [];
    const record = {
      id: TOKEN,
      resumeId: 'resume-web',
      wsId: 'ws-1',
      agent,
      name: 'p1',
      createdAt: '2026-07-12T00:00:00.000Z',
      lastActiveAt: '2026-07-12T00:00:00.000Z',
      state: 'running',
      surface: 'terminal',
    };
    const snapshot = {
      recordId: TOKEN,
      wsId: 'ws-1',
      resumeId: 'resume-web',
      agent,
      wire: 'pi-rpc',
      nativeSessionId: 'native-pi',
      pid: 9001,
      startedAt: 1,
      phase: 'idle',
      messages: [],
      streamingMessage: null,
      requests: [],
      error: null,
      stderrTail: '',
      revision: 1,
    };
    const adapter = {
      id: agent,
      displayName: agent,
      capabilities,
      composeWebCommand: capabilities['web'] ? vi.fn(() => [agent]) : undefined,
      readAiConfig: vi.fn(async () => ({ baseUrl: 'https://example.test', apiKey: 'test', model: 'model' })),
      writeAiConfig: vi.fn(async () => undefined),
      lifecycle: { prepareWorkspace: vi.fn(async () => { order.push('prepare-workspace'); }) },
    };
    const web = {
      get: vi.fn(() => snapshot),
      has: vi.fn(() => false),
      stop: vi.fn(async () => false),
      prompt: vi.fn(async () => ({ ...snapshot, phase: 'working' })),
      abort: vi.fn(async () => snapshot),
      respond: vi.fn(async () => ({ ...snapshot, requests: [] })),
    };
    const svc = {
      registry: { get: () => ({ id: 'ws-1', dir: '/w' }) },
      sessionRegistry: {
        get: () => record,
        update: vi.fn(async (_wsId: string, _id: string, patch: any) => Object.assign(record, patch)),
      },
      resumeRegistry: { get: () => ({ agentSessionId: 'native-pi' }) },
      adapters: { get: () => adapter },
      pool: {
        get: vi.fn(() => ({ pid: 123, startedAt: 1 })),
        disposeToken: vi.fn(() => { order.push('terminal-stopped'); return true; }),
      },
      web,
      executeWeb: vi.fn(async () => { order.push('web-started'); return snapshot; }),
      isResumeActive: vi.fn(() => false),
      config: { launcherRepoRoot: '/repo' },
    } as unknown as WorkspaceService;
    return { app: createWorkspaceRoutes(installExecutionFixture(svc)), order, svc, web };
  }

  it('hands an existing Session from its PTY to the Web surface', async () => {
    const { app, order, svc } = buildWeb();
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/open`);
    expect(result.status).toBe(200);
    expect(result.body.snapshot).toMatchObject({ resumeId: 'resume-web', phase: 'idle' });
    expect(order).toEqual(['prepare-workspace', 'web-started']);
    expect(svc.executions.web).toHaveBeenCalledOnce();
  });

  it('passes a complete model/effort binding to the same Web Session restart', async () => {
    const { app, svc } = buildWeb();
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/open`, {
      credentialSource: 'native', model: 'test-model', reasoningEffort: 'high',
    });
    expect(result.status).toBe(200);
    expect(svc.executions.web).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: TOKEN }), { kind: 'user', entry: 'web-reconfigure' }, {
      runtimeSelection: { credentialSource: 'native', model: 'test-model', reasoningEffort: 'high' },
    });
  });

  it('rejects malformed configuration before changing the running Session', async () => {
    const { app, svc } = buildWeb();
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/open`, { credentialSource: 'vault' });
    expect(result.status).toBe(400);
    expect(svc.executions.web).not.toHaveBeenCalled();
    expect(svc.sessionRegistry.update).not.toHaveBeenCalled();
  });

  it('retains the running Session when replacement credentials fail validation', async () => {
    const { app, svc, web } = buildWeb();
    web.has.mockReturnValue(true);
    vi.mocked(svc.executions.web).mockRejectedValue(new Error('Credential is unavailable'));
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/open`, { credentialSource: 'native' });
    expect(result.status).toBe(400);
    expect(svc.sessionRegistry.update).not.toHaveBeenCalled();
  });

  it('disconnects a live interactive Session without deleting its identity', async () => {
    const { app, svc } = buildWeb();
    const disposeAndWait = vi.fn(async () => undefined);
    vi.mocked(svc.pool.get).mockReturnValue({ disposeAndWait } as never);
    const result = await post(app, `/ws-1/sessions/${TOKEN}/pause`);
    expect(result.status).toBe(200);
    expect(svc.executions.stop).toHaveBeenCalledWith('resume-web', 'user-pause');
    expect(svc.sessionRegistry.update).toHaveBeenCalledWith('ws-1', TOKEN,
      expect.objectContaining({ state: 'paused' }));
  });

  it('does not overwrite background occupancy when Web loses the launch race', async () => {
    const { app, svc } = buildWeb();
    vi.mocked(svc.executions.web).mockRejectedValue(new HeadlessResumeError('busy', 'running turn'));
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/open`);
    expect(result.status).toBe(409);
    expect(svc.sessionRegistry.update).not.toHaveBeenCalled();
  });

  it('opens any runtime that declares a Web capability, not only Pi', async () => {
    const { app, svc } = buildWeb('codex', { resumeById: true, web: { wire: 'codex-app-server', permissionPrompts: true, freshSession: true } });
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/open`);
    expect(result.status).toBe(200);
    expect(svc.executions.web).toHaveBeenCalledOnce();
  });

  it('refuses runtimes without a Web capability instead of checking the agent id', async () => {
    const { app, svc } = buildWeb('agy', { resumeById: true });
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/open`);
    expect(result.status).toBe(409);
    expect(result.body.error).toBe('unsupported_surface');
    expect(svc.executions.web).not.toHaveBeenCalled();
  });

  it('passes browser prompts straight to the live host', async () => {
    const { app, web } = buildWeb();
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/prompt`, { message: 'hello Pi' });
    expect(result.status).toBe(200);
    expect(web.prompt).toHaveBeenCalledWith(TOKEN, 'hello Pi');
    expect(result.body.snapshot.phase).toBe('working');
  });

  it('answers runtime permission requests with the chosen option', async () => {
    const { app, web } = buildWeb();
    const result = await post(app, `/ws-1/sessions/${TOKEN}/web/respond`, { requestId: 'acp-7', optionId: 'allow_once' });
    expect(result.status).toBe(200);
    expect(web.respond).toHaveBeenCalledWith(TOKEN, 'acp-7', 'allow_once', undefined);
    const bad = await post(app, `/ws-1/sessions/${TOKEN}/web/respond`, { requestId: 'acp-7' });
    expect(bad.status).toBe(400);
    const answer = await post(app, `/ws-1/sessions/${TOKEN}/web/respond`, { requestId: 'q1', optionId: '', text: 'Alice' });
    expect(answer.status).toBe(200);
    expect(web.respond).toHaveBeenCalledWith(TOKEN, 'q1', '', 'Alice');
    const invalid = await post(app, `/ws-1/sessions/${TOKEN}/web/respond`, { requestId: 'q1', optionId: '', text: 123 });
    expect(invalid.status).toBe(400);
  });

  it('returns a tiny unchanged response when the browser already has the revision', async () => {
    const { app } = buildWeb();
    const result = await get(app, `/ws-1/sessions/${TOKEN}/web?revision=1`);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ unchanged: true, revision: 1 });
  });
});

describe('Global Commander surface routes', () => {
  it('diagnoses a Commander Session through the reserved runtime workspace', async () => {
    const meta = {
      id: 'commander',
      tag: 'Commander',
      dir: '/floor/workspaces',
      createdAt: new Date(0).toISOString(),
    };
    const session = {
      id: 'opencode-commander-test',
      resumeId: 'resume-commander-test',
      wsId: meta.id,
      agent: 'opencode',
      name: 'o1',
      createdAt: '2026-07-16T00:00:00.000Z',
      lastActiveAt: '2026-07-16T00:01:00.000Z',
      state: 'running',
      surface: 'terminal',
      resumeHint: { kind: 'agent-session-id', value: 'native-opencode' },
    };
    const adapter = {
      id: 'opencode',
      capabilities: { resumeById: true, resumeLast: true },
    };
    const computeSpawnPlan = vi.fn(() => ({
      spawnCwd: meta.dir,
      envPWD: meta.dir,
      transcriptDir: null,
      projectKey: 'commander-key',
      composedCommand: ['opencode', '--session', 'native-opencode'],
      resumeMode: 'by-id',
      nativeSessionId: 'native-opencode',
    }));
    const svc = {
      registry: { get: vi.fn(() => undefined) },
      resolveRuntimeWorkspace: vi.fn((id: string) => id === meta.id ? meta : undefined),
      sessionRegistry: {
        ensureLoaded: vi.fn(async () => undefined),
        get: vi.fn((_wsId: string, id: string) => id === session.id ? session : undefined),
      },
      resumeRegistry: { get: vi.fn(() => ({ agentSessionId: 'native-opencode' })) },
      adapters: { get: vi.fn(() => adapter) },
      computeSpawnPlan,
      pool: {
        liveSessionsFor: vi.fn(() => [{
          id: session.id,
          pid: 92,
          startedAt: 2,
          agentSessionId: 'native-opencode',
        }]),
      },
      config: { launcherRepoRoot: '/repo' },
    } as unknown as WorkspaceService;

    const result = await get(
      createWorkspaceRoutes(installExecutionFixture(svc)),
      `/commander/sessions/${session.id}/diagnostics`,
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      workspace: { id: 'commander', dir: '/floor/workspaces' },
      record: { id: session.id, agent: 'opencode' },
      wouldResume: {
        mode: 'by-id',
        nativeSessionId: 'native-opencode',
        composedCommand: ['opencode', '--session', 'native-opencode'],
      },
    });
    expect(computeSpawnPlan).toHaveBeenCalledWith(
      meta,
      adapter,
      { sessionId: 'native-opencode' },
    );
  });

  it('initializes and idempotently reopens the single Commander Web session with the commander contract', async () => {
    const meta = {
      id: 'commander',
      tag: 'Commander',
      dir: '/floor/workspaces',
      createdAt: new Date(0).toISOString(),
    };
    let createdRecord: any = null;
    const adapter = {
      id: 'pi',
      namePrefix: 'p',
      capabilities: { resumeById: true, web: { wire: 'pi-rpc', permissionPrompts: false, freshSession: true } },
      composeWebCommand: vi.fn(() => ['pi', '--mode', 'rpc']),
      lifecycle: { prepareWorkspace: vi.fn(async () => undefined) },
      sessionRuntime: emptyAgentSessionRuntime,
    };
    const idleSnapshot = {
      recordId: 'pi-commander-test',
      wsId: meta.id,
      resumeId: 'resume-commander-test',
      pid: 91,
      startedAt: 1,
      phase: 'idle',
      state: {},
      messages: [],
      streamingMessage: null,
      error: null,
      stderrTail: '',
      revision: 1,
    };
    const workingSnapshot = { ...idleSnapshot, phase: 'working', revision: 2 };
    let liveWebSnapshot: any = null;
    const executeWeb = vi.fn(async () => {
      liveWebSnapshot = idleSnapshot;
      return idleSnapshot;
    });
    const prompt = vi.fn(async () => {
      liveWebSnapshot = workingSnapshot;
      return workingSnapshot;
    });
    const disposeToken = vi.fn(() => true);
    const ensureCommanderSession = vi.fn(async (input: any) => {
      const identity = {
        resumeId: 'resume-commander-test',
        wsId: input.wsId,
        agent: input.agent,
      };
      if (!createdRecord) {
        const createdAt = new Date().toISOString();
        createdRecord = {
          id: 'pi-commander-test',
          resumeId: identity.resumeId,
          wsId: input.wsId,
          agent: input.agent,
          name: 'p1',
          createdAt,
          lastActiveAt: createdAt,
          state: input.state,
          surface: input.surface,
          fallbackTitle: input.fallbackTitle,
        };
      }
      return { identity, session: createdRecord, created: true };
    });
    const svc = {
      commanderWorkspace: meta,
      commanderMailbox: {
        pendingFor: vi.fn(() => [{ id: 'mail-1' }]),
      },
      orchestration: {
        listTasks: vi.fn(() => [{ dispatchId: 'd-1', status: 'running' }, { dispatchId: 'd-2', status: 'done' }]),
      },
      listActiveWorkspaces: vi.fn(async () => [{ id: 'ws-1' }, { id: 'ws-2' }]),
      registry: {
        list: () => [{ id: 'ws-1' }, { id: 'ws-2' }],
        get: () => undefined,
      },
      adapters: {
        get: (id: string) => id === 'pi' ? adapter : undefined,
        list: () => [adapter],
      },
      resolveAdapter: () => adapter,
      getAgentRuntimeReadiness: () => ({
        agents: { pi: { ready: true, source: 'managed-runtime' } },
      }),
      resumeRegistry: {
        get: vi.fn(() => null),
        ensure: vi.fn(async () => ({ resumeId: 'resume-commander-test' })),
      },
      sessionCoordinator: {
        ensure: ensureCommanderSession,
        transition: vi.fn(async (input: any) => {
          Object.assign(createdRecord, input);
          return createdRecord;
        }),
      },
      sessionRegistry: {
        ensureLoaded: vi.fn(async () => undefined),
        findById: vi.fn(() => undefined),
        findByResumeId: vi.fn(() => createdRecord ?? undefined),
        nextName: vi.fn(() => 'p1'),
        create: vi.fn(async (record: any) => { createdRecord = record; }),
        get: vi.fn(() => createdRecord),
        listFor: vi.fn(() => createdRecord ? [createdRecord] : []),
        update: vi.fn(async (_wsId: string, _recordId: string, patch: any) => {
          Object.assign(createdRecord, patch);
          return createdRecord;
        }),
        remove: vi.fn(async () => undefined),
      },
      pool: {
        get: vi.fn(() => undefined),
        spawn: vi.fn((_wsId: string, ctx: any) => ({
          recordId: ctx.recordId,
          wsId: meta.id,
          name: ctx.recordName,
          pid: 90,
          startedAt: 1,
        })),
        disposeToken,
      },
      isResumeActive: vi.fn(() => false),
      executeWeb,
      web: { get: vi.fn(() => liveWebSnapshot), prompt },
      config: { launcherRepoRoot: '/repo' },
    } as unknown as WorkspaceService;
    const app = createWorkspaceRoutes(installExecutionFixture(svc));

    expect(await get(app, '/commander')).toMatchObject({
      status: 200,
      body: {
        commander: {
          id: 'commander',
          tag: 'Commander',
          initialized: false,
          session: null,
          unreadReports: 0,
          activeWorkers: 0,
          activeWorkspaceCount: 2,
        },
      },
    });

    const result = await post(app, '/commander/open', { prompt: 'Audit the floor.' });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      commander: {
        id: 'commander',
        tag: 'Commander',
        initialized: true,
        unreadReports: 1,
        activeWorkers: 1,
        activeWorkspaceCount: 2,
      },
      session: { wsId: 'commander', agent: 'pi', surface: 'webpi' },
      snapshot: { phase: 'working' },
    });
    expect(disposeToken).not.toHaveBeenCalled();
    expect(executeWeb).toHaveBeenCalledWith(
      meta,
      createdRecord,
      { kind: 'user', entry: 'commander-open' },
      expect.objectContaining({
        approveProject: true,
        appendSystemPrompt: expect.stringContaining('OpenAlice Commander'),
        skills: [join('/repo', 'default', 'skills', 'commander')],
      }),
    );
    expect(prompt).toHaveBeenCalledWith(createdRecord.id, 'Audit the floor.');

    // Reopening returns 200 and reuses the single persistent Commander session without creating another
    const reopened = await post(app, '/commander/open', {});
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({
      commander: { id: 'commander', initialized: true },
      session: { id: createdRecord.id, wsId: 'commander' },
    });
    expect(ensureCommanderSession).toHaveBeenCalledTimes(1);
  });

  it('starts a terminal-only agent runtime in its native TUI with the commander contract', async () => {
    const meta = {
      id: 'commander',
      tag: 'Commander',
      dir: '/floor/workspaces',
      createdAt: new Date(0).toISOString(),
    };
    const records = new Map<string, any>();
    const adapter = {
      id: 'codex',
      namePrefix: 'x',
      capabilities: { resumeById: true },
      lifecycle: { prepareWorkspace: vi.fn(async () => undefined) },
      sessionRuntime: emptyAgentSessionRuntime,
    };
    let spawnedContext: any = null;
    let liveSession: any = null;
    const executeWeb = vi.fn();
    const ensureCommanderSession = vi.fn(async (input: any) => {
      const identity = {
        resumeId: 'resume-commander-codex',
        wsId: input.wsId,
        agent: input.agent,
      };
      const createdAt = new Date().toISOString();
      const record = records.get('codex-commander-test') ?? {
        id: 'codex-commander-test',
        resumeId: identity.resumeId,
        wsId: input.wsId,
        agent: input.agent,
        name: 'x1',
        createdAt,
        lastActiveAt: createdAt,
        state: input.state,
        surface: input.surface,
        fallbackTitle: input.fallbackTitle,
      };
      records.set(record.id, record);
      return { identity, session: record, created: true };
    });
    const svc = {
      commanderWorkspace: meta,
      registry: { list: () => [{ id: 'ws-1' }], get: () => undefined },
      adapters: {
        get: (id: string) => id === 'codex'
          ? adapter
          : id === 'shell'
            ? { id: 'shell', kind: 'utility', capabilities: {} }
            : undefined,
        list: () => [adapter],
      },
      resolveAdapter: () => adapter,
      getAgentRuntimeReadiness: () => ({
        agents: { codex: { ready: true, source: 'global-login' } },
      }),
      resumeRegistry: {
        get: vi.fn(() => null),
        ensure: vi.fn(async () => ({ resumeId: 'resume-commander-codex' })),
      },
      sessionCoordinator: {
        ensure: ensureCommanderSession,
        transition: vi.fn(async (input: any) => {
          const record = records.get('codex-commander-test');
          Object.assign(record, input);
          return record;
        }),
      },
      sessionRegistry: {
        ensureLoaded: vi.fn(async () => undefined),
        findById: vi.fn((id: string) => records.get(id)),
        findByResumeId: vi.fn((_wsId: string, rid: string) => [...records.values()].find((r) => r.resumeId === rid)),
        nextName: vi.fn(() => 'x1'),
        create: vi.fn(async (record: any) => { records.set(record.id, record); }),
        get: vi.fn((_wsId: string, id: string) => records.get(id)),
        listFor: vi.fn(() => [...records.values()]),
        update: vi.fn(async (_wsId: string, id: string, patch: any) => {
          const record = records.get(id);
          Object.assign(record, patch);
          return record;
        }),
        remove: vi.fn(async () => undefined),
      },
      pool: {
        get: vi.fn((id: string) => liveSession?.recordId === id ? liveSession : undefined),
        spawn: vi.fn((_wsId: string, ctx: any) => {
          spawnedContext = ctx;
          liveSession = {
            recordId: ctx.recordId,
            wsId: meta.id,
            name: ctx.recordName,
            pid: 92,
            startedAt: 2,
          };
          return liveSession;
        }),
      },
      isResumeActive: vi.fn(() => false),
      executeWeb,
      web: { get: vi.fn(() => null) },
      config: { launcherRepoRoot: '/repo' },
    } as unknown as WorkspaceService;
    const app = createWorkspaceRoutes(installExecutionFixture(svc));

    const result = await post(app, '/commander/open', {
      prompt: 'Map ownership.',
      agent: 'codex',
      model: 'gpt-5.6-terra',
      reasoningEffort: 'high',
    });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      session: { wsId: 'commander', agent: 'codex', surface: 'terminal' },
      snapshot: null,
    });
    expect(spawnedContext).toMatchObject({
      agentId: 'codex',
      sessionRuntime: {
        binding: {
          credential: { source: 'native' },
          model: 'gpt-5.6-terra',
          reasoningEffort: 'high',
        },
        ai: {
          model: 'gpt-5.6-terra',
          reasoningEffort: 'high',
        },
      },
    });
    expect(result.body).toMatchObject({ session: { title: 'Map ownership.' } });
    expect(spawnedContext.initialPrompt).toContain('OpenAlice Commander');
    expect(spawnedContext.initialPrompt).toContain('User request:\nMap ownership.');
    expect(executeWeb).not.toHaveBeenCalled();

    // Non-agent runtime rejected when uninitialized
    const svcFresh = {
      ...svc,
      sessionRegistry: { ...svc.sessionRegistry, listFor: vi.fn(() => []), findByResumeId: vi.fn(() => undefined) },
    } as unknown as WorkspaceService;
    const appFresh = createWorkspaceRoutes(installExecutionFixture(svcFresh));
    const unsupported = await post(appFresh, '/commander/open', {
      prompt: 'Open a shell.',
      agent: 'shell',
    });
    expect(unsupported).toMatchObject({
      status: 400,
      body: { error: 'unsupported_agent_runtime' },
    });
  });
});

describe('native provider model directory', () => {
  it('discovers through any adapter in the selected Workspace and returns model capabilities together', async () => {
    const discoverModels = vi.fn(async () => [{ id: 'runtime-alias', label: 'Native', semantics: { reasoning: { efforts: ['high'] } } }]);
    const { app } = build({ adapters: { fixture: { id: 'fixture', binary: 'fixture-missing', discoverModels } } });
    const response = await app.request('/agents/fixture/models?workspaceId=ws-1', { method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ discoverySupported: true, refreshing: false, models: [{ id: 'runtime-alias', semantics: { reasoning: { efforts: ['high'] } } }] });
    expect(discoverModels).toHaveBeenCalledWith(resolve('/w'));
    expect((await app.request('/agents/missing/models')).status).toBe(404);
    expect((await app.request('/agents/fixture/models?workspaceId=missing')).status).toBe(404);
  });
});
