// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WorkspacesContext, type WorkspacesContextValue } from '../contexts/workspaces-context'
import type { SessionRecord, Workspace, WorkspaceSessionDirectory } from '../components/workspace/api'
import { i18n } from '../i18n'
import { DEFAULT_BETA_FEATURES, useBetaFeatures } from '../live/beta-features'
import { isRememberableThreadSpec, useThreadsState } from '../live/threads-state'
import type { ViewSpec } from '../tabs/types'
import { collectManagedThreads, ThreadsEntryPage } from './ThreadsEntryPage'

const openOrFocus = vi.hoisted(() => vi.fn())
const setSidebar = vi.hoisted(() => vi.fn())
const mockDirectories = vi.hoisted(() => ({
  directories: new Map<string, WorkspaceSessionDirectory>(),
}))

vi.mock('../tabs/store', () => ({
  useWorkspace: (selector: (state: { openOrFocus: typeof openOrFocus; setSidebar: typeof setSidebar }) => unknown) =>
    selector({ openOrFocus, setSidebar }),
}))

vi.mock('../hooks/useWorkspaceSessionDirectory', () => ({
  useWorkspaceSessionDirectories: () => ({
    directories: mockDirectories.directories,
    loading: false,
    error: null,
    refresh: vi.fn(async () => undefined),
  }),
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
  mockDirectories.directories = new Map()
  useBetaFeatures.setState({ ...DEFAULT_BETA_FEATURES })
  useThreadsState.setState({
    lastSpec: null,
    filter: 'all',
    sourceFilter: 'all',
    presenceFilter: 'active',
    searchQuery: '',
  })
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

  it('shows Interactive, Delegated, and Issue threads by default while excluding rosterVisibility hidden Connector Desks and Commander', () => {
    const pauseSession = vi.fn(async () => undefined)
    const setSessionPresence = vi.fn(async () => undefined)
    const workspaces: Workspace[] = [
      makeWorkspace({
        id: 'commander-ws',
        template: 'commander',
        sessions: [makeSession({ id: 'cmd-1', wsId: 'commander-ws', state: 'running', title: 'Commander internal' })],
      }),
      makeWorkspace({
        id: 'chat-ws',
        template: 'chat',
        sessions: [
          makeSession({ id: 'chat-manual', wsId: 'chat-ws', state: 'paused', title: 'Manual Chat', lastActiveAt: '2026-08-10T00:00:00.000Z' }),
          makeSession({ id: 'chat-delegated', wsId: 'chat-ws', state: 'paused', surface: 'headless', title: 'Delegated Research', lastActiveAt: '2026-08-09T00:00:00.000Z' }),
          makeSession({ id: 'chat-issue', wsId: 'chat-ws', state: 'paused', surface: 'headless', title: 'Daily Macro Brief', lastActiveAt: '2026-08-08T00:00:00.000Z' }),
          makeSession({ id: 'chat-tg', wsId: 'chat-ws', state: 'paused', surface: 'headless', title: 'Telegram Phone Desk', lastActiveAt: '2026-08-11T00:00:00.000Z' }),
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

    mockDirectories.directories = new Map<string, WorkspaceSessionDirectory>([
      [
        'chat-ws',
        {
          workspace: { id: 'chat-ws', tag: 'chat-ws' },
          sessions: [
            {
              resumeId: 'resume-chat-manual',
              agent: 'pi',
              createdAt: 1,
              updatedAt: 10,
              lifecycle: 'active',
              resumable: true,
              active: false,
              createdBy: { kind: 'interactive', surface: 'quick-chat' },
            },
            {
              resumeId: 'resume-chat-delegated',
              agent: 'pi',
              createdAt: 1,
              updatedAt: 9,
              lifecycle: 'active',
              resumable: true,
              active: false,
              createdBy: { kind: 'headless', surface: 'api' },
            },
            {
              resumeId: 'resume-chat-issue',
              agent: 'pi',
              createdAt: 1,
              updatedAt: 8,
              lifecycle: 'active',
              resumable: true,
              active: false,
              issueAttached: true,
              createdBy: { kind: 'issue', workspaceId: 'chat-ws', issueId: 'daily-macro-brief', policy: 'new-then-resume', fire: 'schedule' },
            },
            {
              resumeId: 'resume-chat-tg',
              agent: 'pi',
              createdAt: 1,
              updatedAt: 11,
              lifecycle: 'active',
              resumable: true,
              active: false,
              rosterVisibility: 'hidden',
            },
            {
              resumeId: 'resume-chat-archived',
              agent: 'pi',
              createdAt: 1,
              updatedAt: 5,
              lifecycle: 'active',
              presence: 'archived',
              resumable: true,
              active: false,
              createdBy: { kind: 'interactive', surface: 'quick-chat' },
            },
          ],
        },
      ],
    ])

    const collected = collectManagedThreads(workspaces, false, mockDirectories.directories, 'active')
    expect(collected.map((row) => [row.session.id, row.sourceCategory])).toEqual([
      ['aq-running', 'interactive'],
      ['chat-manual', 'interactive'],
      ['chat-delegated', 'delegated'],
      ['chat-issue', 'issue'],
    ])

    render(
      <WorkspacesContext.Provider value={makeContext({ workspaces, pauseSession, setSessionPresence })}>
        <ThreadsEntryPage />
      </WorkspacesContext.Provider>,
    )

    expect(screen.getByText('Running Quant Thread')).toBeTruthy()
    expect(screen.getByText('Manual Chat')).toBeTruthy()
    expect(screen.getByText('Delegated Research')).toBeTruthy()
    expect(screen.getByText('Daily Macro Brief')).toBeTruthy()
    expect(screen.queryByText('Telegram Phone Desk')).toBeNull()
    expect(screen.queryByText('Commander internal')).toBeNull()
    expect(screen.queryByText('Archived Thread')).toBeNull()

    // Filter by source category: Delegated
    const sourceGroup = screen.getByRole('group', { name: 'Filter threads by source' })
    fireEvent.click(within(sourceGroup).getByRole('button', { name: /Delegated/ }))
    expect(screen.getByText('Delegated Research')).toBeTruthy()
    expect(screen.queryByText('Manual Chat')).toBeNull()
    expect(screen.queryByText('Daily Macro Brief')).toBeNull()

    // Filter by source category: Issue
    fireEvent.click(within(sourceGroup).getByRole('button', { name: /Issue/ }))
    expect(screen.getByText('Daily Macro Brief')).toBeTruthy()
    expect(screen.queryByText('Delegated Research')).toBeNull()

    // Reset to All and switch to Archived to test Restore
    fireEvent.click(within(sourceGroup).getByRole('button', { name: /All/ }))
    const presenceGroup = screen.getByRole('group', { name: 'Filter threads by archive state' })
    fireEvent.click(within(presenceGroup).getByRole('button', { name: 'Archived' }))
    expect(screen.getByText('Archived Thread')).toBeTruthy()
    expect(screen.queryByText('Manual Chat')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Restore: Archived Thread' }))
    expect(setSessionPresence).toHaveBeenCalledWith('chat-ws', 'resume-chat-archived', 'active')
  })
})
