// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WorkspacesContext, type WorkspacesContextValue } from '../contexts/workspaces-context'
import type { SessionRecord, Workspace } from '../components/workspace/api'
import { i18n } from '../i18n'
import { DEFAULT_BETA_FEATURES, useBetaFeatures } from '../live/beta-features'
import { isRememberableThreadSpec, useThreadsState } from '../live/threads-state'
import type { ViewSpec } from '../tabs/types'
import { collectManagedThreads, ThreadsEntryPage } from './ThreadsEntryPage'

const openOrFocus = vi.hoisted(() => vi.fn())
const setSidebar = vi.hoisted(() => vi.fn())

vi.mock('../tabs/store', () => ({
  useWorkspace: (selector: (state: { openOrFocus: typeof openOrFocus; setSidebar: typeof setSidebar }) => unknown) =>
    selector({ openOrFocus, setSidebar }),
}))

function makeSession(overrides: Partial<SessionRecord> & { id: string; wsId: string }): SessionRecord {
  return {
    resumeId: `resume-${overrides.id}`,
    agent: 'pi',
    name: 'p1',
    createdAt: '2026-07-01T00:00:00.000Z',
    lastActiveAt: '2026-07-01T00:00:00.000Z',
    state: 'paused',
    surface: 'terminal',
    pid: null,
    startedAt: null,
    title: `Title ${overrides.id}`,
    ...overrides,
  }
}

function makeWorkspace(overrides: Partial<Workspace> & { id: string }): Workspace {
  return {
    tag: overrides.id,
    dir: `/tmp/${overrides.id}`,
    createdAt: '2026-07-01T00:00:00.000Z',
    template: 'chat',
    sessions: [],
    ...overrides,
  }
}

function makeContext(overrides: Partial<WorkspacesContextValue> = {}): WorkspacesContextValue {
  return {
    workspaces: [],
    templates: [],
    agents: [],
    defaultAgent: 'pi',
    issueDefaultAgent: null,
    listError: null,
    commander: null,
    commanderLoaded: true,
    commanderError: null,
    hasLoaded: true,
    templatesLoaded: true,
    templatesError: null,
    autoQuantDefaultWorkspaceId: null,
    autoQuantPreferenceLoaded: true,
    autoQuantPreferenceError: null,
    refresh: vi.fn(async () => undefined),
    refreshTemplates: vi.fn(async () => undefined),
    refreshAutoQuantPreference: vi.fn(async () => undefined),
    refreshCommander: vi.fn(async () => undefined),
    openCommander: vi.fn(async () => { throw new Error('unused') }),
    spawn: vi.fn(async () => undefined),
    openHeadlessRun: vi.fn(async () => undefined),
    setDefaultAgent: vi.fn(async () => undefined),
    setIssueDefaultAgent: vi.fn(async () => undefined),
    initializeAutoQuant: vi.fn(async () => { throw new Error('unused') }),
    initializeChat: vi.fn(async () => { throw new Error('unused') }),
    setAutoQuantDefaultWorkspace: vi.fn(async () => undefined),
    quickChat: vi.fn(async () => 'session-1'),
    pauseSession: vi.fn(async () => undefined),
    resumeSession: vi.fn(async () => undefined),
    openWebSession: vi.fn(async () => undefined),
    requestDeleteSession: vi.fn(),
    setSessionPresence: vi.fn(async () => undefined),
    setSessionDisplayName: vi.fn(async () => undefined),
    updateSessionRuntime: vi.fn(async () => undefined),
    openAgentConfig: vi.fn(),
    saveWorkspaceMetadata: vi.fn(async () => undefined),
    renameWorkspace: vi.fn(async () => undefined),
    ...overrides,
  }
}

beforeEach(async () => {
  openOrFocus.mockClear()
  setSidebar.mockClear()
  useBetaFeatures.setState({ ...DEFAULT_BETA_FEATURES })
  useThreadsState.setState({ lastSpec: null, filter: 'all', searchQuery: '' })
  await i18n.changeLanguage('en')
})

afterEach(() => {
  cleanup()
})

describe('isRememberableThreadSpec', () => {
  it('accepts thread conversation and studio specs and rejects landing/entry/commander/quick-start', () => {
    expect(isRememberableThreadSpec({ kind: 'workspace', params: { wsId: 'w1', sessionId: 's1', source: 'chat' } })).toBe(true)
    expect(isRememberableThreadSpec({ kind: 'harness-surface', params: { wsId: 'w1', capability: 'studio', source: 'auto-quant' } })).toBe(true)

    expect(isRememberableThreadSpec({ kind: 'chat-landing', params: {} })).toBe(false)
    expect(isRememberableThreadSpec({ kind: 'auto-quant-landing', params: {} })).toBe(false)
    expect(isRememberableThreadSpec({ kind: 'auto-prediction-landing', params: {} })).toBe(false)
    expect(isRememberableThreadSpec({ kind: 'commander', params: {} })).toBe(false)
    expect(isRememberableThreadSpec({ kind: 'quick-start', params: {} })).toBe(false)
    expect(isRememberableThreadSpec({ kind: 'threads', params: {} } as unknown as ViewSpec)).toBe(false)
    expect(isRememberableThreadSpec(null)).toBe(false)
  })
})

describe('ThreadsEntryPage (pure management view)', () => {
  it('shows a loading skeleton while workspaces are loading', () => {
    render(
      <WorkspacesContext.Provider value={makeContext({ hasLoaded: false })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(screen.getByRole('status', { name: 'Loading…' })).toBeTruthy()
    expect(openOrFocus).not.toHaveBeenCalled()
  })

  it('shows a clean management empty state pointing to Quick Start instead of a New chat composer', () => {
    render(
      <WorkspacesContext.Provider value={makeContext({ workspaces: [] })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(screen.getByText('No threads yet')).toBeTruthy()
    expect(screen.queryByText(/What should Alice work on/i)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open Quick Start' }))
    expect(setSidebar).toHaveBeenCalledWith('quick-start')
    expect(openOrFocus).toHaveBeenCalledWith({ kind: 'quick-start', params: {} })
  })

  it('lists active threads (running first), excludes commander/legacy/disabled beta, and supports Open, Pause, and Archive', () => {
    const pauseSession = vi.fn(async () => undefined)
    const setSessionPresence = vi.fn(async () => undefined)
    const workspaces: Workspace[] = [
      makeWorkspace({
        id: 'commander-ws',
        template: 'commander',
        sessions: [makeSession({ id: 'cmd-1', wsId: 'commander-ws', state: 'running', title: 'Commander internal' })],
      }),
      makeWorkspace({
        id: 'legacy-ws',
        template: 'workspace-manager',
        sessions: [makeSession({ id: 'leg-1', wsId: 'legacy-ws', state: 'running', title: 'Legacy manager' })],
      }),
      makeWorkspace({
        id: 'pred-ws',
        template: 'auto-prediction',
        sessions: [makeSession({ id: 'pred-1', wsId: 'pred-ws', state: 'running', title: 'Beta prediction' })],
      }),
      makeWorkspace({
        id: 'chat-ws',
        template: 'chat',
        sessions: [
          makeSession({ id: 'chat-paused', wsId: 'chat-ws', state: 'paused', title: 'Paused Chat Thread', lastActiveAt: '2026-08-10T00:00:00.000Z' }),
          makeSession({ id: 'chat-archived', wsId: 'chat-ws', state: 'paused', presence: 'archived', title: 'Archived Thread' }),
        ],
      }),
      makeWorkspace({
        id: 'aq-ws',
        template: 'auto-quant-v2',
        sessions: [
          makeSession({ id: 'aq-running', wsId: 'aq-ws', state: 'running', title: 'Running Quant Thread', lastActiveAt: '2026-08-01T00:00:00.000Z' }),
        ],
      }),
    ]

    const collected = collectManagedThreads(workspaces, false)
    expect(collected.map((row) => row.session.id)).toEqual(['aq-running', 'chat-paused'])

    render(
      <WorkspacesContext.Provider value={makeContext({ workspaces, pauseSession, setSessionPresence })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(screen.getByText('Running Quant Thread')).toBeTruthy()
    expect(screen.getByText('Paused Chat Thread')).toBeTruthy()
    expect(screen.queryByText('Commander internal')).toBeNull()
    expect(screen.queryByText('Beta prediction')).toBeNull()
    expect(screen.queryByText('Archived Thread')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Pause: Running Quant Thread' }))
    expect(pauseSession).toHaveBeenCalledWith('aq-ws', 'aq-running')

    fireEvent.click(screen.getByRole('button', { name: 'Archive: Paused Chat Thread' }))
    expect(setSessionPresence).toHaveBeenCalledWith('chat-ws', 'resume-chat-paused', 'archived')

    fireEvent.click(screen.getByText('Paused Chat Thread'))
    expect(openOrFocus).toHaveBeenCalledWith({
      kind: 'workspace',
      params: { wsId: 'chat-ws', sessionId: 'chat-paused', source: 'chat' },
    })
  })

  it('respects sidebar filter and searchQuery in the management view', () => {
    const workspaces: Workspace[] = [
      makeWorkspace({
        id: 'chat-ws',
        template: 'chat',
        sessions: [makeSession({ id: 'c1', wsId: 'chat-ws', title: 'Macro note' })],
      }),
      makeWorkspace({
        id: 'aq-ws',
        template: 'auto-quant-v2',
        sessions: [makeSession({ id: 'q1', wsId: 'aq-ws', title: 'Alpha backtest' })],
      }),
    ]

    useThreadsState.setState({ filter: 'auto-quant', searchQuery: '' })
    render(
      <WorkspacesContext.Provider value={makeContext({ workspaces })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(screen.getByText('Alpha backtest')).toBeTruthy()
    expect(screen.queryByText('Macro note')).toBeNull()
  })
})
