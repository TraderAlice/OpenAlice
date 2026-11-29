// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WorkspacesContext, type WorkspacesContextValue } from '../contexts/workspaces-context'
import type { SessionRecord, Workspace } from '../components/workspace/api'
import { i18n } from '../i18n'
import { DEFAULT_BETA_FEATURES, useBetaFeatures } from '../live/beta-features'
import { isRememberableThreadSpec, useThreadsState } from '../live/threads-state'
import type { ViewSpec } from '../tabs/types'
import { pickMostRecentThreadTarget, ThreadsEntryPage } from './ThreadsEntryPage'

const openOrFocus = vi.hoisted(() => vi.fn())

vi.mock('../tabs/store', () => ({
  useWorkspace: (selector: (state: { openOrFocus: typeof openOrFocus }) => unknown) =>
    selector({ openOrFocus }),
}))

vi.mock('./ChatLandingPage', () => ({
  ChatLandingPage: () => <div data-testid="chat-landing-fallback">Chat Landing</div>,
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
  useBetaFeatures.setState({ ...DEFAULT_BETA_FEATURES })
  useThreadsState.setState({ lastSpec: null, filter: 'all', searchQuery: '' })
  await i18n.changeLanguage('en')
})

afterEach(() => {
  cleanup()
})

describe('isRememberableThreadSpec', () => {
  it('accepts thread conversation, studio, and landing specs and rejects entry/commander/quick-start', () => {
    expect(isRememberableThreadSpec({ kind: 'workspace', params: { wsId: 'w1', sessionId: 's1', source: 'chat' } })).toBe(true)
    expect(isRememberableThreadSpec({ kind: 'harness-surface', params: { wsId: 'w1', capability: 'studio', source: 'auto-quant' } })).toBe(true)
    expect(isRememberableThreadSpec({ kind: 'chat-landing', params: {} })).toBe(true)
    expect(isRememberableThreadSpec({ kind: 'auto-quant-landing', params: {} })).toBe(true)
    expect(isRememberableThreadSpec({ kind: 'auto-prediction-landing', params: {} })).toBe(true)

    expect(isRememberableThreadSpec({ kind: 'commander', params: {} })).toBe(false)
    expect(isRememberableThreadSpec({ kind: 'quick-start', params: {} })).toBe(false)
    expect(isRememberableThreadSpec({ kind: 'threads', params: {} } as unknown as ViewSpec)).toBe(false)
    expect(isRememberableThreadSpec(null)).toBe(false)
  })
})

describe('ThreadsEntryPage', () => {
  it('resumes lastSpec immediately when present', () => {
    const saved: ViewSpec = {
      kind: 'harness-surface',
      params: { wsId: 'aq-1', capability: 'studio', source: 'auto-quant' },
    }
    useThreadsState.setState({ lastSpec: saved })

    const { container } = render(
      <WorkspacesContext.Provider value={makeContext({ hasLoaded: false })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(openOrFocus).toHaveBeenCalledExactlyOnceWith(saved)
    expect(container.innerHTML).toBe('')
  })

  it('shows a subtle loading skeleton while workspaces are loading and no lastSpec exists', () => {
    render(
      <WorkspacesContext.Provider value={makeContext({ hasLoaded: false })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(screen.getByRole('status', { name: 'Loading…' })).toBeTruthy()
    expect(openOrFocus).not.toHaveBeenCalled()
    expect(screen.queryByTestId('chat-landing-fallback')).toBeNull()
  })

  it('opens the running session over newer paused sessions and ignores commander/legacy/disabled beta workspaces', () => {
    const workspaces: Workspace[] = [
      makeWorkspace({
        id: 'commander-ws',
        template: 'commander',
        sessions: [makeSession({ id: 'cmd-1', wsId: 'commander-ws', state: 'running', lastActiveAt: '2026-09-01T00:00:00.000Z' })],
      }),
      makeWorkspace({
        id: 'legacy-ws',
        template: 'workspace-manager',
        sessions: [makeSession({ id: 'leg-1', wsId: 'legacy-ws', state: 'running', lastActiveAt: '2026-09-01T00:00:00.000Z' })],
      }),
      makeWorkspace({
        id: 'pred-ws',
        template: 'auto-prediction',
        sessions: [makeSession({ id: 'pred-1', wsId: 'pred-ws', state: 'running', lastActiveAt: '2026-09-01T00:00:00.000Z' })],
      }),
      makeWorkspace({
        id: 'chat-ws',
        template: 'chat',
        sessions: [makeSession({ id: 'chat-newer', wsId: 'chat-ws', state: 'paused', lastActiveAt: '2026-08-10T00:00:00.000Z' })],
      }),
      makeWorkspace({
        id: 'aq-ws',
        template: 'auto-quant-v2',
        sessions: [makeSession({ id: 'aq-running', wsId: 'aq-ws', state: 'running', lastActiveAt: '2026-08-01T00:00:00.000Z' })],
      }),
    ]

    render(
      <WorkspacesContext.Provider value={makeContext({ workspaces })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(openOrFocus).toHaveBeenCalledExactlyOnceWith({
      kind: 'workspace',
      params: { wsId: 'aq-ws', sessionId: 'aq-running', source: 'auto-quant' },
    })
  })

  it('includes auto-prediction workspaces when Beta is enabled and picks newest running session', () => {
    useBetaFeatures.setState({ autoPrediction: true })
    const workspaces: Workspace[] = [
      makeWorkspace({
        id: 'chat-ws',
        template: 'chat',
        sessions: [makeSession({ id: 'chat-1', wsId: 'chat-ws', state: 'running', lastActiveAt: '2026-08-01T00:00:00.000Z' })],
      }),
      makeWorkspace({
        id: 'pred-ws',
        template: 'auto-prediction',
        sessions: [makeSession({ id: 'pred-1', wsId: 'pred-ws', state: 'running', lastActiveAt: '2026-08-15T00:00:00.000Z' })],
      }),
    ]

    render(
      <WorkspacesContext.Provider value={makeContext({ workspaces })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(openOrFocus).toHaveBeenCalledExactlyOnceWith({
      kind: 'workspace',
      params: { wsId: 'pred-ws', sessionId: 'pred-1', source: 'prediction' },
    })
  })

  it('skips archived and paused sessions so clicking Threads never triggers surprise connection prompts', () => {
    const workspaces: Workspace[] = [
      makeWorkspace({
        id: 'chat-ws',
        template: 'chat',
        sessions: [
          makeSession({ id: 'archived-1', wsId: 'chat-ws', state: 'running', presence: 'archived', lastActiveAt: '2026-09-01T00:00:00.000Z' }),
          makeSession({ id: 'paused-1', wsId: 'chat-ws', state: 'paused', lastActiveAt: '2026-08-01T00:00:00.000Z' }),
          makeSession({ id: 'active-1', wsId: 'chat-ws', state: 'running', lastActiveAt: '2026-07-01T00:00:00.000Z' }),
        ],
      }),
    ]

    expect(pickMostRecentThreadTarget(workspaces, false)).toEqual({
      kind: 'workspace',
      params: { wsId: 'chat-ws', sessionId: 'active-1', source: 'chat' },
    })

    const pausedOnly: Workspace[] = [
      makeWorkspace({
        id: 'chat-ws',
        template: 'chat',
        sessions: [makeSession({ id: 'paused-1', wsId: 'chat-ws', state: 'paused', lastActiveAt: '2026-08-01T00:00:00.000Z' })],
      }),
    ]
    expect(pickMostRecentThreadTarget(pausedOnly, false)).toBeNull()
  })

  it('falls back to ChatLandingPage cleanly when zero eligible sessions exist', () => {
    render(
      <WorkspacesContext.Provider value={makeContext({ workspaces: [makeWorkspace({ id: 'chat-empty', template: 'chat', sessions: [] })] })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(openOrFocus).not.toHaveBeenCalled()
    expect(screen.getByTestId('chat-landing-fallback')).toBeTruthy()
  })
})
