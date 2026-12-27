import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exec as gitExec } from './git-execution.js'
import { WorkspaceOperationGuard } from './workspace-operation-guard.js'
import { syncWorkspaceAliceHarness } from './alice-harness-sync.js'
import type { WorkspaceMeta } from './workspace-registry.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function initGitWorkspace(): Promise<{ dir: string; ws: WorkspaceMeta }> {
  const dir = await mkdtemp(join(tmpdir(), 'oa-harness-sync-'))
  dirs.push(dir)
  await gitExec(['init', '-q'], dir)
  await gitExec(['config', 'user.email', 'test@local'], dir)
  await gitExec(['config', 'user.name', 'Test'], dir)
  await writeFile(join(dir, 'README.md'), '# User workspace\n', 'utf8')
  await mkdir(join(dir, '.agents/skills/market-data'), { recursive: true })
  await writeFile(join(dir, '.agents/skills/market-data/SKILL.md'), '# old market-data\n', 'utf8')
  await mkdir(join(dir, '.agents/skills/my-custom-skill'), { recursive: true })
  await writeFile(join(dir, '.agents/skills/my-custom-skill/SKILL.md'), '# user custom skill\n', 'utf8')
  await mkdir(join(dir, '.pi/skills/market-data'), { recursive: true })
  await writeFile(join(dir, '.pi/skills/market-data/SKILL.md'), '# legacy pi copy\n', 'utf8')
  await gitExec(['add', '-A'], dir)
  await gitExec(['commit', '-q', '-m', 'init'], dir)
  return {
    dir,
    ws: {
      id: 'ws-test',
      tag: 'Test WS',
      dir,
      template: 'chat',
      createdAt: new Date().toISOString(),
    } as WorkspaceMeta,
  }
}

const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never

const testCatalog = async () => [
  {
    name: 'market-data',
    files: [
      { path: 'SKILL.md', content: '# new market-data v2\n' },
      { path: 'references/custom-datafeed.md', content: '# custom datafeed ref\n' },
    ],
  },
  {
    name: 'self-scheduling',
    files: [{ path: 'SKILL.md', content: '# self-scheduling v2\n' }],
  },
]

describe('syncWorkspaceAliceHarness', () => {
  it('syncs built-in skills cleanly, keeps unstaged user files untouched, preserves custom skills, and removes legacy .pi copy', async () => {
    const { dir, ws } = await initGitWorkspace()
    // Simulate unstaged user edit to README.md
    await writeFile(join(dir, 'README.md'), '# User workspace (edited)\n', 'utf8')

    const res = await syncWorkspaceAliceHarness({
      workspace: ws,
      template: { name: 'chat', injectTools: true } as never,
      operationGuard: new WorkspaceOperationGuard(),
      logger: mockLogger,
      catalog: testCatalog,
      sourceVersion: async () => '2.0.0+abc123',
    })

    expect(res.status).toBe('updated')
    if (res.status === 'updated') {
      expect(res.toVersion).toBe('2.0.0+abc123')
      expect(res.commit).toBeTruthy()
    }

    // Updated built-in skill files present in both roots
    expect(await readFile(join(dir, '.agents/skills/market-data/SKILL.md'), 'utf8')).toBe('# new market-data v2\n')
    expect(await readFile(join(dir, '.claude/skills/market-data/references/custom-datafeed.md'), 'utf8')).toBe('# custom datafeed ref\n')
    // Legacy .pi copy removed
    expect(existsSync(join(dir, '.pi/skills/market-data/SKILL.md'))).toBe(false)
    // User custom skill untouched
    expect(await readFile(join(dir, '.agents/skills/my-custom-skill/SKILL.md'), 'utf8')).toBe('# user custom skill\n')
    // User unstaged README edit was NOT committed
    const status = String((await gitExec(['status', '--porcelain=v1'], dir)).stdout).trim()
    expect(status).toBe('M README.md')

    // Second run is a pure no-op
    const res2 = await syncWorkspaceAliceHarness({
      workspace: ws,
      template: { name: 'chat', injectTools: true } as never,
      operationGuard: new WorkspaceOperationGuard(),
      logger: mockLogger,
      catalog: testCatalog,
      sourceVersion: async () => '2.0.0+abc123',
    })
    expect(res2).toEqual({ status: 'current', version: '2.0.0+abc123' })
  })

  it('respects disabled skills in .alice/alice-harness-config.json', async () => {
    const { dir, ws } = await initGitWorkspace()
    await mkdir(join(dir, '.alice'), { recursive: true })
    await writeFile(join(dir, '.alice/alice-harness-config.json'), JSON.stringify({
      schemaVersion: 1,
      skills: { 'market-data': false },
      cli: {},
    }), 'utf8')

    const res = await syncWorkspaceAliceHarness({
      workspace: ws,
      template: { name: 'chat', injectTools: true } as never,
      operationGuard: new WorkspaceOperationGuard(),
      logger: mockLogger,
      catalog: testCatalog,
      sourceVersion: async () => '2.0.0+abc123',
    })

    expect(res.status).toBe('updated')
    expect(existsSync(join(dir, '.agents/skills/market-data/SKILL.md'))).toBe(false)
    expect(existsSync(join(dir, '.claude/skills/market-data/SKILL.md'))).toBe(false)
    expect(await readFile(join(dir, '.agents/skills/self-scheduling/SKILL.md'), 'utf8')).toBe('# self-scheduling v2\n')
  })

  it('defers quietly when workspace has staged git changes or active lock', async () => {
    const { dir, ws } = await initGitWorkspace()
    await writeFile(join(dir, 'README.md'), '# staged edit\n', 'utf8')
    await gitExec(['add', 'README.md'], dir)

    const guard = new WorkspaceOperationGuard()
    const deferredStaged = await syncWorkspaceAliceHarness({
      workspace: ws,
      template: { name: 'chat', injectTools: true } as never,
      operationGuard: guard,
      logger: mockLogger,
      catalog: testCatalog,
      sourceVersion: async () => '2.0.0+abc123',
    })
    expect(deferredStaged).toEqual({ status: 'deferred', reason: 'staged_changes', version: '2.0.0+abc123' })

    const lease = guard.acquire(ws.id, 'other-op')!
    const deferredBusy = await syncWorkspaceAliceHarness({
      workspace: ws,
      template: { name: 'chat', injectTools: true } as never,
      operationGuard: guard,
      logger: mockLogger,
      catalog: testCatalog,
      sourceVersion: async () => '2.0.0+abc123',
    })
    lease.release()
    expect(deferredBusy).toEqual({ status: 'deferred', reason: 'busy', version: '2.0.0+abc123' })
  })
})
