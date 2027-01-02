// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchJson } from '../api/client'
import { syncWorkspaceAliceHarness } from '../components/workspace/api'
import { useProjectInjection, useSkillProjection, injectionStatus, type InjectionWorkspace } from './useProjectInjection'

vi.mock('../api/client', () => ({ fetchJson: vi.fn() }))
vi.mock('../components/workspace/api', () => ({ syncWorkspaceAliceHarness: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const row = (id: string, extra: Partial<InjectionWorkspace> = {}): InjectionWorkspace => ({
  id,
  name: id,
  template: 'chat',
  appliedVersion: 'old',
  availableVersion: 'new',
  projections: [],
  ...extra,
})

it('syncs workspaces needing updates, skips current/error rows, and continues after one failure', async () => {
  vi.mocked(fetchJson).mockResolvedValue({
    version: 'new',
    skills: [],
    commands: {},
    workspaces: [
      row('a'),
      row('b'),
      row('errored', { error: 'unreadable' }),
      row('current', { appliedVersion: 'new' }),
    ],
  })
  vi.mocked(syncWorkspaceAliceHarness)
    .mockRejectedValueOnce(new Error('busy'))
    .mockResolvedValueOnce({} as never)

  const { result } = renderHook(useProjectInjection)
  await waitFor(() => expect(result.current.data).not.toBeNull())
  await act(async () => {
    await result.current.updateReady()
  })
  expect(syncWorkspaceAliceHarness).toHaveBeenCalledTimes(2)
  expect(syncWorkspaceAliceHarness).toHaveBeenCalledWith('a')
  expect(syncWorkspaceAliceHarness).toHaveBeenCalledWith('b')
  expect(result.current.results).toEqual({ a: 'busy', b: 'ok' })
})

it('distinguishes version record drift from file differences and current workspaces', () => {
  expect(injectionStatus(row('one', { appliedVersion: 'old', availableVersion: 'new' }))).toBe('record')
  expect(
    injectionStatus(
      row('two', {
        appliedVersion: 'new',
        availableVersion: 'new',
        projections: [
          {
            name: 'alice',
            enabled: true,
            installed: true,
            canonicalPresent: true,
            mirrorDiverged: false,
            customized: true,
            sourceChanged: false,
            files: [{ path: '.agents/skills/alice/SKILL.md', differs: true, truncated: false, unverified: false }],
          },
        ],
      }),
    ),
  ).toBe('update')
  expect(injectionStatus(row('three', { appliedVersion: 'new', availableVersion: 'new' }))).toBe('current')
})

it('does not apply a retained catalog after a refresh failure', async () => {
  vi.mocked(fetchJson)
    .mockResolvedValueOnce({ version: 'new', workspaces: [row('a')], skills: [], commands: {} })
    .mockRejectedValueOnce(new Error('offline'))
  const { result } = renderHook(useProjectInjection)
  await waitFor(() => expect(result.current.data).not.toBeNull())
  act(() => result.current.refresh())
  await waitFor(() => expect(result.current.error).toBe('offline'))
  await act(async () => {
    await result.current.updateReady()
  })
  expect(syncWorkspaceAliceHarness).not.toHaveBeenCalled()
})

it('loads file comparisons only on demand and clears old content on selection or error', async () => {
  vi.mocked(fetchJson)
    .mockResolvedValueOnce({ name: 'alice', files: [] })
    .mockRejectedValueOnce(new Error('cannot read copy'))
  const { result, rerender } = renderHook(
    ({ enabled, skill }) => useSkillProjection('ws-1', skill, enabled),
    { initialProps: { enabled: false, skill: 'alice' } },
  )
  expect(fetchJson).not.toHaveBeenCalled()
  rerender({ enabled: true, skill: 'alice' })
  await waitFor(() => expect(result.current.data?.name).toBe('alice'))
  rerender({ enabled: true, skill: 'traderhub' })
  await waitFor(() => expect(result.current.error).toBe('cannot read copy'))
  expect(result.current.data).toBeNull()
  expect(fetchJson).toHaveBeenLastCalledWith(
    '/api/workspaces/ws-1/alice-harness/skills/traderhub',
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  )
})
