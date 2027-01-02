import { beforeEach, expect, it, vi } from 'vitest'
import {
  getHarnessSourceUpgradePlan,
  HarnessSourceUpgradeApiError,
  type HarnessSourceUpgradePlan,
  type Workspace,
} from '../../components/workspace/api'
import { WorkspacePlanStore, workspacePlanIsCurrent, workspacePlanKey, workspacePlanRequest } from './workspacePlans'

vi.mock('../../components/workspace/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/workspace/api')>()),
  getHarnessSourceUpgradePlan: vi.fn(),
}))

const request = { workspaceId: 'aq', kind: 'source' as const }
const plan: HarnessSourceUpgradePlan = {
  workspaceId: 'aq',
  template: 'auto-quant-v2',
  fromVersion: 'v1.0.0',
  fromCommit: 'a'.repeat(40),
  toVersion: 'v1.1.0',
  toCommit: 'b'.repeat(40),
  verified: true,
  strategy: 'source-merge',
  protocolCompatible: true,
  manifestVersion: 1,
  planDigest: 'one',
  blocked: false,
  blockers: [],
  activity: { busy: false, sessions: [], headless: [] },
  changedPaths: ['README.md'],
  conflictedPaths: [],
}

const workspace: Workspace = {
  id: 'aq',
  tag: 'aq',
  dir: '/fixture/aq',
  createdAt: '',
  template: 'auto-quant-v2',
  sessions: [],
  currentVersion: 'v1.0.0',
  harnessSource: {
    schemaVersion: 1,
    template: 'auto-quant-v2',
    repository: 'https://github.com/TraderAlice/Auto-Quant-V2.git',
    version: 'v1.0.0',
    commit: 'a'.repeat(40),
  },
  upgradeAvailable: { from: 'v1.0.0', to: 'v1.1.0', kind: 'source' },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((finish) => {
    resolve = finish
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getHarnessSourceUpgradePlan).mockResolvedValue(plan)
})

it('shares a pending automatic/manual read and reuses its exact plan when reopened', async () => {
  const pending = deferred<HarnessSourceUpgradePlan>()
  vi.mocked(getHarnessSourceUpgradePlan).mockReturnValueOnce(pending.promise)
  const store = new WorkspacePlanStore()
  const automatic = store.ensure(request)
  expect(store.refresh(request)).toBe(automatic)
  await Promise.resolve()
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledOnce()
  pending.resolve(plan)
  await automatic
  expect((await store.ensure(request))?.plan).toBe(plan)
  expect(store.peek(request)).toBe(plan)
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledOnce()
  await store.refresh(request)
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledTimes(2)
})

it('isolates Workspace and targetVersion scopes', async () => {
  const store = new WorkspacePlanStore()
  const requests = [request, { ...request, workspaceId: 'other' }, { ...request, targetVersion: 'v1.1.0' }]
  vi.mocked(getHarnessSourceUpgradePlan).mockImplementation(async (id, target) => ({
    ...plan,
    workspaceId: id,
    toVersion: target ?? plan.toVersion,
  }))
  await Promise.all(requests.map((item) => store.ensure(item)))
  expect(new Set(requests.map(workspacePlanKey)).size).toBe(3)
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledTimes(3)
})

it('keeps the last successful plan and its error until an explicit or automatic refresh', async () => {
  const store = new WorkspacePlanStore()
  await store.ensure(request)
  vi.mocked(getHarnessSourceUpgradePlan).mockRejectedValueOnce(new Error('offline'))
  expect(await store.refresh(request)).toBeNull()
  await store.ensure(request)
  expect(store.resource(request).getSnapshot()).toMatchObject({ value: { plan }, error: 'offline', checking: false })
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledTimes(2)
  await store.refresh(request)
  expect(store.resource(request).getSnapshot().error).toBeNull()
})

it('uses a backend blocked plan and fences an older preview completion', async () => {
  const store = new WorkspacePlanStore()
  const pending = deferred<HarnessSourceUpgradePlan>()
  vi.mocked(getHarnessSourceUpgradePlan).mockReturnValueOnce(pending.promise)
  const old = store.ensure(request)
  await Promise.resolve()
  const replacement = { ...plan, planDigest: 'new', blocked: true, blockers: ['active_runtime'] }
  await store.replace(request, replacement)
  pending.resolve(plan)
  expect(await old).toBeNull()
  expect(store.peek(request)).toBe(replacement)
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledOnce()
})

it('retires all late responses when the backend generation changes', async () => {
  const oldStore = new WorkspacePlanStore()
  const newStore = new WorkspacePlanStore()
  const pending = deferred<HarnessSourceUpgradePlan>()
  vi.mocked(getHarnessSourceUpgradePlan).mockReturnValueOnce(pending.promise)
  const old = oldStore.ensure(request)
  await Promise.resolve()
  oldStore.retire()
  await newStore.ensure(request)
  pending.resolve({ ...plan, planDigest: 'previous-backend' })
  await old
  expect(oldStore.peek(request)).toBeNull()
  expect(newStore.peek(request)?.planDigest).toBe('one')
  await oldStore.refresh(request)
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledTimes(2)
})

it('invalidates content changes and removal without changing another Workspace', async () => {
  const store = new WorkspacePlanStore()
  store.reconcile([workspace, { ...workspace, id: 'other' }], true)
  await store.ensure(request)
  await store.replace({ ...request, workspaceId: 'other' }, { ...plan, workspaceId: 'other' })
  store.reconcile([{ ...workspace, currentVersion: 'v1.1.0', upgradeAvailable: null }, { ...workspace, id: 'other' }], true)
  expect(store.peek(request)).toBeNull()
  expect(store.peek({ ...request, workspaceId: 'other' })).not.toBeNull()
  await store.ensure(request)
  store.reconcile([{ ...workspace, id: 'other' }], true)
  expect(store.peek(request)).toBeNull()
  store.invalidateReviews()
  await Promise.resolve()
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledTimes(2)
})

it('invalidates a changed discovery target without generating a plan', async () => {
  const store = new WorkspacePlanStore()
  store.observe([{ workspaceId: 'aq', phase: 'available', fromVersion: 'v1.0.0', toVersion: 'v1.1.0' }])
  await store.ensure({ ...request, targetVersion: 'v1.1.0' })
  store.observe([{ workspaceId: 'aq', phase: 'current', fromVersion: 'v1.1.0' }])
  expect(store.peek({ ...request, targetVersion: 'v1.1.0' })).toBeNull()
  expect(getHarnessSourceUpgradePlan).toHaveBeenCalledOnce()
  await store.ensure({ ...request, targetVersion: 'v1.2.0' })
  expect(store.resource({ ...request, targetVersion: 'v1.2.0' }).getSnapshot().error).toContain('target changed')
})

it('rejects a mismatched Workspace response and retains unsupported API evidence', async () => {
  const store = new WorkspacePlanStore()
  vi.mocked(getHarnessSourceUpgradePlan).mockResolvedValueOnce({ ...plan, workspaceId: 'foreign' })
  await store.ensure(request)
  expect(store.peek(request)).toBeNull()
  expect(store.resource(request).getSnapshot().error).toContain('does not match')
  vi.mocked(getHarnessSourceUpgradePlan).mockRejectedValueOnce(new HarnessSourceUpgradeApiError('unsupported', 'not supported', 400))
  await store.refresh(request)
  expect(store.resource(request).getSnapshot().value).toMatchObject({ plan: null, unsupported: true, error: 'not supported' })
})

it('keeps source commit identity and returns null plan requests for non-source Workspaces', () => {
  const source = { ...plan, fromVersion: 'snapshot', toVersion: 'snapshot', fromCommit: 'a', toCommit: 'b' }
  expect(workspacePlanIsCurrent(source)).toBe(false)
  expect(workspacePlanIsCurrent({ ...source, toCommit: 'a' })).toBe(true)
  expect(workspacePlanRequest({ ...workspace, template: 'auto-prediction', upgradeAvailable: null })?.kind).toBe('source')
  expect(workspacePlanRequest({ ...workspace, template: 'chat', harnessSource: undefined, upgradeAvailable: null })).toBeNull()
  expect(workspacePlanRequest(workspace)?.kind).toBe('source')
})
