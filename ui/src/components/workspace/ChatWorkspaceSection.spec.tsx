// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WorkspacesContext, type WorkspacesContextValue } from '../../contexts/workspaces-context'
import { i18n } from '../../i18n'
import {
  type SessionRecord,
  type TemplateInfo,
  type Workspace,
} from './api'
import { SessionBusyDialogHost } from './SessionBusyPanel'
import { useSessionBusyDialog } from './session-busy-store'
import { ChatWorkspaceSection } from './ChatWorkspaceSection'

const actions = vi.hoisted(() => ({
  openOrFocus: vi.fn(),
  pauseSession: vi.fn(async () => undefined),
  resumeSession: vi.fn(async () => undefined),
  openWebSession: vi.fn(async () => undefined),
  openHeadlessRun: vi.fn(async () => undefined),
  requestDeleteSession: vi.fn(),
  setSessionPresence: vi.fn(async () => undefined),
  setSessionDisplayName: vi.fn(async () => undefined),
  updateSessionRuntime: vi.fn(async () => undefined),
  openAgentConfig: vi.fn(),
}))
const directoryState = vi.hoisted(() => ({
  directories: new Map(),
}))
const { openOrFocus } = actions
const focusedTabState = vi.hoisted(() => ({
  tab: null as { spec: { kind: string; params: Record<string, string> } } | null,
}))

vi.mock('../../hooks/useWorkspaceSessionDirectory', () => ({
  useWorkspaceSessionDirectory: (id: string) => ({ directory: directoryState.directories.get(id) ?? null, loading: false, error: null, refresh: vi.fn() }),
  useWorkspaceSessionDirectories: () => ({
    directories: directoryState.directories,
    loading: false,
    error: null,
    refresh: vi.fn(),
  }),
}))

vi.mock('../../tabs/store', () => ({
  useWorkspace: (selector: (state: { openOrFocus: typeof openOrFocus }) => unknown) =>
    selector({ openOrFocus }),
}))

vi.mock('../../tabs/types', () => ({
  getFocusedTab: () => focusedTabState.tab,
}))

const harnessPreference = vi.hoisted(() => ({
  showHeadlessBornSessions: true,
  showIssueAttachedSessions: true,
}))

vi.mock('../../hooks/useHarnessPreferences', () => ({
  useHarnessPreferences: () => ({
    preferences: harnessPreference,
    loading: false,
    error: null,
    save: vi.fn(),
  }),
}))

const chatTemplate: TemplateInfo = {
  name: 'chat',
  defaultAgents: ['pi'],
  version: '1.0.0',
  hasReadme: true,
}

const chatWorkspace: Workspace = {
  id: 'chat-1',
  tag: 'chat-jul11',
  dir: '/tmp/chat-jul11',
  createdAt: '2026-07-11T00:00:00.000Z',
  template: 'chat',
  sessions: [],
}

function chatSession(index: number): SessionRecord {
  return {
    id: `chat-session-${index}`,
    resumeId: `chat-resume-${index}`,
    wsId: chatWorkspace.id,
    agent: 'pi',
    name: `p${index}`,
    createdAt: `2026-07-${String(index).padStart(2, '0')}T00:00:00.000Z`,
    lastActiveAt: `2026-07-${String(index).padStart(2, '0')}T12:00:00.000Z`,
    state: 'paused',
    surface: 'terminal',
    pid: null,
    startedAt: null,
    title: `Conversation ${index}`,
  }
}

function workspaceContext(
  workspaces: readonly Workspace[],
): WorkspacesContextValue {
  return {
    workspaces,
    templates: [chatTemplate],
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
    refresh: vi.fn(),
    refreshTemplates: vi.fn(async () => undefined),
    refreshAutoQuantPreference: vi.fn(async () => undefined),
    refreshCommander: vi.fn(async () => undefined),
    openCommander: vi.fn(async () => { throw new Error('not used') }),
    spawn: vi.fn(async () => undefined),
    openHeadlessRun: actions.openHeadlessRun,
    setDefaultAgent: vi.fn(async () => undefined),
    setIssueDefaultAgent: vi.fn(async () => undefined),
    initializeAutoQuant: vi.fn(async () => { throw new Error('not used') }),
    initializeChat: vi.fn(async () => { throw new Error('not used') }),
    setAutoQuantDefaultWorkspace: vi.fn(async () => undefined),
    quickChat: vi.fn(async () => 'session-1'),
    pauseSession: actions.pauseSession,
    resumeSession: actions.resumeSession,
    openWebSession: actions.openWebSession,
    requestDeleteSession: actions.requestDeleteSession,
    setSessionPresence: actions.setSessionPresence,
    setSessionDisplayName: actions.setSessionDisplayName,
    updateSessionRuntime: actions.updateSessionRuntime,
    openAgentConfig: actions.openAgentConfig,
    saveWorkspaceMetadata: vi.fn(async () => undefined),
    renameWorkspace: vi.fn(async () => undefined),
  }
}

function renderSection(
  workspaces: readonly Workspace[] = [chatWorkspace],
  onNavigate?: () => void,
  displayMode: 'focused' | 'recent' | 'multi' = 'multi',
  placement: 'sidebar' | 'navigation' = 'sidebar',
) {
  return render(
    <WorkspacesContext.Provider value={workspaceContext(workspaces)}>
      <ChatWorkspaceSection
        onNavigate={onNavigate}
        displayMode={displayMode}
        placement={placement}
      />
      <SessionBusyDialogHost />
    </WorkspacesContext.Provider>,
  )
}

beforeEach(async () => {
  useSessionBusyDialog.getState().close()
  for (const mock of Object.values(actions)) mock.mockClear()
  directoryState.directories = new Map()
  focusedTabState.tab = null
  harnessPreference.showHeadlessBornSessions = true
  harnessPreference.showIssueAttachedSessions = true
  window.localStorage.clear()
  await i18n.changeLanguage('en')
})

afterEach(cleanup)

describe('ChatWorkspaceSection actions', () => {
  it('selects only the session in expanded navigation, then selects the Harness on its landing page', () => {
    const current = { ...chatWorkspace, sessions: [chatSession(1)] }
    const state = workspaceContext([current])
    focusedTabState.tab = { spec: { kind: 'workspace', params: { source: 'chat', wsId: current.id, sessionId: current.sessions[0].id } } }
    const view = render(<WorkspacesContext.Provider value={state}><ChatWorkspaceSection placement="navigation" /></WorkspacesContext.Provider>)
    expect(screen.getByRole('button', { name: 'Chat Harness' }).getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('button', { name: 'Conversation 1' }).getAttribute('aria-current')).toBe('page')

    view.rerender(<WorkspacesContext.Provider value={state}><ChatWorkspaceSection placement="navigation" compact /></WorkspacesContext.Provider>)
    expect(screen.getByRole('button', { name: 'Chat Harness' }).getAttribute('aria-current')).toBe('page')

    focusedTabState.tab = { spec: { kind: 'chat-landing', params: {} } }
    view.rerender(<WorkspacesContext.Provider value={state}><ChatWorkspaceSection placement="navigation" /></WorkspacesContext.Provider>)
    expect(screen.getByRole('button', { name: 'Chat Harness' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Conversation 1' }).getAttribute('aria-current')).toBeNull()
  })

  it('shows a bounded current workset and resumes paused sessions from the row', () => {
    const current = { ...chatWorkspace, sessions: Array.from({ length: 9 }, (_, index) => chatSession(index + 1)) }
    focusedTabState.tab = { spec: { kind: 'workspace', params: { source: 'chat', wsId: current.id, sessionId: current.sessions[0].id } } }
    const other = { ...chatWorkspace, id: 'other-chat', sessions: [{ ...chatSession(10), title: 'Other office conversation', wsId: 'other-chat' }] }
    renderSection([current, other], undefined, 'focused', 'navigation')
    expect(screen.getAllByRole('button', { name: /^Conversation \d+$/ })).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Other office conversation' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Conversation 1' }))
    expect(actions.resumeSession).toHaveBeenCalledWith(current.id, current.sessions[0].id, 'chat')
    expect(actions.openWebSession).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'View all 9 conversations' })).toBeTruthy()
  })

  it('keeps recent sessions visible without a disclosure and retains landing and management actions', () => {
    renderSection([{ ...chatWorkspace, sessions: [chatSession(1)] }], undefined, 'focused', 'navigation')
    expect(screen.queryByRole('button', { name: 'Toggle Chat conversations' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Conversation 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Chat Workspace options' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Chat: New chat' }))
    expect(actions.openOrFocus).toHaveBeenCalledWith({ kind: 'chat-landing', params: { targetWsId: chatWorkspace.id } })
  })

  it('keeps the Chat office available before any workspace is initialized', () => {
    renderSection([], undefined, 'focused', 'navigation')
    fireEvent.click(screen.getByRole('button', { name: 'Chat Harness' }))
    expect(actions.openOrFocus).toHaveBeenCalledWith({ kind: 'chat-landing', params: {} })
  })

  it('keeps one new-chat action after options when the navigation list is empty', () => {
    renderSection([{ ...chatWorkspace, sessions: [] }], undefined, 'focused', 'navigation')
    const create = screen.getByRole('button', { name: 'Chat: New chat' })
    const options = screen.getByRole('button', { name: 'Chat Workspace options' })
    expect(options.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull()
  })

  it('retains the Chat workspace entered through a route when returning to a global tool', () => {
    const current = { ...chatWorkspace, sessions: [chatSession(1)] }
    const other = { ...chatWorkspace, id: 'other-chat', sessions: [{ ...chatSession(10), title: 'Other office conversation', wsId: 'other-chat' }] }
    const state = workspaceContext([current, other])
    focusedTabState.tab = { spec: { kind: 'workspace', params: { source: 'chat', wsId: current.id, sessionId: current.sessions[0].id } } }
    const view = render(<WorkspacesContext.Provider value={state}><ChatWorkspaceSection placement="navigation" /></WorkspacesContext.Provider>)
    focusedTabState.tab = { spec: { kind: 'connectors', params: {} } }
    view.rerender(<WorkspacesContext.Provider value={state}><ChatWorkspaceSection placement="navigation" /></WorkspacesContext.Provider>)
    expect(screen.getByRole('button', { name: 'Conversation 1' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Other office conversation' })).toBeNull()
  })
  it('keeps one durable Workspace focused and starts new conversations inside it', () => {
    const sessions = [chatSession(1), chatSession(2)]
    const focusedWorkspace = { ...chatWorkspace, sessions }
    const onNavigate = vi.fn()

    renderSection([focusedWorkspace], onNavigate, 'focused')

    expect(screen.getByText('Recent conversations')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Chat Workspace options' }).textContent).toBe('Chat')
    expect(screen.queryByText('Workspaces', { selector: 'span.uppercase' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(openOrFocus).toHaveBeenCalledWith({
      kind: 'chat-landing',
      params: { targetWsId: chatWorkspace.id },
    })
    expect(onNavigate).toHaveBeenCalledOnce()
  })

  it('separates Workspace details and switching with keyboard-accessible actions', async () => {
    const user = userEvent.setup()
    renderSection([chatWorkspace], undefined, 'focused')

    const trigger = screen.getByRole('button', { name: 'Chat Workspace options' })
    trigger.focus()
    await user.keyboard('{ArrowDown}')

    const currentWorkspace = screen.getByRole('menuitem', { name: 'Current Workspace: chat-jul11' })
    expect(document.activeElement).toBe(currentWorkspace)
    expect(currentWorkspace.textContent).toContain('chat-jul11')
    expect(currentWorkspace.textContent).toContain('0 conversations')
    expect(screen.queryByRole('menuitemradio', { name: 'Recent across Workspaces' })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'Workspace tree' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Switch Workspace' })).toBeTruthy()

    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Switch Workspace' }))

    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Configure this workspace' }))

    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('opens details from the current identity without opening configuration or switching', () => {
    renderSection([chatWorkspace], undefined, 'focused')
    fireEvent.click(screen.getByRole('button', { name: 'Chat Workspace options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Current Workspace: chat-jul11' }))
    expect(openOrFocus).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace-details', params: { wsId: 'chat-1', source: 'chat' } })
    expect(actions.openAgentConfig).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu', { name: 'Chat Workspace options' })).toBeNull()
  })

  it('surfaces a template update from the bottom Workspace context', () => {
    const upgradeWorkspace: Workspace = {
      ...chatWorkspace,
      currentVersion: '1.8.2',
      upgradeAvailable: { from: '1.8.2', to: '1.8.3' },
    }
    renderSection([upgradeWorkspace], undefined, 'focused')

    const trigger = screen.getByRole('button', {
      name: 'Chat context: chat-jul11. Template update available to v1.8.3.',
    })
    expect(trigger.textContent).toBe('Chat')
    expect(trigger.querySelector('.bg-primary')).toBeTruthy()

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Review template update to v1.8.3' }))

    expect(actions.openAgentConfig).toHaveBeenCalledWith('chat-1', undefined, 'template')
  })

  it('keeps Escape scoped to the open Workspace context menu', () => {
    renderSection([chatWorkspace], undefined, 'focused')

    const trigger = screen.getByRole('button', { name: 'Chat Workspace options' })
    fireEvent.click(trigger)
    expect(screen.getByRole('menu', { name: 'Chat Workspace options' })).toBeTruthy()
    trigger.focus()

    const allowed = fireEvent.keyDown(document, { key: 'Escape' })

    expect(allowed).toBe(false)
    expect(screen.queryByRole('menu', { name: 'Chat Workspace options' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('switches Workspace in the submenu and keeps creation out of the outer menu', () => {
    const alternative = {
      ...chatWorkspace,
      id: 'chat-2',
      tag: 'chat-aug3',
      dir: '/tmp/chat-aug3',
      createdAt: '2026-08-03T00:00:00.000Z',
    }
    renderSection([chatWorkspace, alternative], undefined, 'focused')

    fireEvent.click(screen.getByRole('button', { name: 'Chat Workspace options' }))
    expect(screen.queryByRole('menuitem', { name: 'Workspace Manager' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'New workspace' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch Workspace' }))

    const picker = within(screen.getByRole('menu', { name: 'Switch Workspace' }))
    expect(picker.getByRole('menuitemradio', { name: 'chat-aug3' }).getAttribute('aria-checked')).toBe('true')
    expect(picker.getByRole('menuitem', { name: 'New workspace' })).toBeTruthy()
    fireEvent.click(picker.getByRole('menuitemradio', { name: 'chat-jul11' }))

    expect(openOrFocus).toHaveBeenCalledWith({
      kind: 'chat-landing',
      params: { targetWsId: chatWorkspace.id },
    })
  })

  it('keeps conversation creation primary and scopes workspace creation to the workspace list', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    renderSection([chatWorkspace], onNavigate)

    const newChat = screen.getByRole('button', { name: 'New chat' })
    const workspaceHeading = screen.getByText('Workspaces', { selector: 'h3' })
    const workspaceButton = screen.getByRole('button', { name: chatWorkspace.tag })
    const newSession = screen.getByRole('button', { name: 'New conversation in chat-jul11' })
    const moreWorkspaceActions = screen.getByRole('button', { name: 'More actions for chat-jul11' })

    expect(newChat.className).toContain('w-full')
    expect(newChat.className).toContain('h-9')
    expect(screen.getByText('New chat').className).toContain('text-body')
    expect(newChat.textContent).toBe('New chat')
    expect(newChat.querySelector('.lucide-message-square-plus')).toBeTruthy()
    expect(workspaceHeading.parentElement?.nextElementSibling?.tagName).toBe('UL')
    expect(screen.queryByRole('button', { name: 'New workspace' })).toBeNull()
    expect(newSession.querySelector('.lucide-message-square-plus')).toBeTruthy()

    moreWorkspaceActions.focus()
    await user.keyboard('{ArrowDown}')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Configure chat-jul11' }))
    expect(onNavigate).not.toHaveBeenCalled()

    fireEvent.click(newChat)
    expect(openOrFocus).toHaveBeenCalledWith({ kind: 'chat-landing', params: {} })
    expect(onNavigate).toHaveBeenCalledTimes(1)

    fireEvent.click(workspaceButton)
    expect(openOrFocus).toHaveBeenLastCalledWith({
      kind: 'chat-landing',
      params: { targetWsId: chatWorkspace.id },
    })
    expect(onNavigate).toHaveBeenCalledTimes(2)

    fireEvent.click(newSession)
    expect(openOrFocus).toHaveBeenLastCalledWith({
      kind: 'chat-landing',
      params: { targetWsId: chatWorkspace.id },
    })
    expect(onNavigate).toHaveBeenCalledTimes(3)

    fireEvent.click(screen.getByRole('button', { name: 'Chat Workspace options' }))
    expect(screen.queryByRole('menuitem', { name: 'New workspace' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch Workspace' }))
    expect(screen.getByRole('menuitem', { name: 'New workspace' })).toBeTruthy()
  })

  it('keeps named Workspace identity compact and scopes every row action to it', async () => {
    const user = userEvent.setup()
    const namedWorkspace: Workspace = {
      ...chatWorkspace,
      id: 'chat-optical',
      tag: 'chat-jun30',
      displayName: 'Optical Networking Follow-up',
      dir: '/tmp/chat-jun30',
    }

    renderSection([chatWorkspace, namedWorkspace])

    expect(screen.getAllByText('Optical Networking Follow-up')).toHaveLength(1)
    expect(screen.getByText('chat-jun30')).toBeTruthy()
    const collapse = screen.getByRole('button', {
      name: 'Collapse sessions in Optical Networking Follow-up (chat-jun30)',
    })
    const newConversation = screen.getByRole('button', {
      name: 'New conversation in Optical Networking Follow-up (chat-jun30)',
    })
    const more = screen.getByRole('button', {
      name: 'More actions for Optical Networking Follow-up (chat-jun30)',
    })
    more.focus()
    await user.keyboard('{ArrowDown}')
    const configure = screen.getByRole('menuitem', {
      name: 'Configure Optical Networking Follow-up (chat-jun30)',
    })
    expect(screen.getByRole('menuitem', {
      name: 'Offboard Optical Networking Follow-up (chat-jun30)',
    })).toBeTruthy()
    expect(collapse.className).toContain('h-7')
    expect(newConversation.className).toContain('h-7')
    expect(more.className).toContain('oa-workspace-row-action')
    expect(more.className).not.toContain('opacity-0')
    expect(configure.textContent).toContain('Configure')

    expect(screen.queryByRole('button', { name: 'New conversation in this workspace' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Configure this workspace' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Offboard workspace' })).toBeNull()
  })

  it('keeps one explicit workspace action in the empty state', () => {
    renderSection([])

    expect(screen.getByText(i18n.t('chat.noChatWorkspacesYet'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New workspace' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Chat Workspace options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Switch Workspace' }))
    expect(screen.getByRole('menuitem', { name: 'New workspace' })).toBeTruthy()
  })

  it('reports a failed Workspace inventory without pretending the list is empty', () => {
    const retry = vi.fn(async () => undefined)
    const failed = {
      ...workspaceContext([]),
      hasLoaded: false,
      listError: 'list failed: 500',
      refresh: retry,
    }

    render(
      <WorkspacesContext.Provider value={failed}>
        <ChatWorkspaceSection />
      </WorkspacesContext.Provider>,
    )

    expect(screen.queryByText(i18n.t('chat.noChatWorkspacesYet'))).toBeNull()
    expect(screen.getByText(i18n.t('workspace.dataUnavailableSidebar'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledOnce()
  })

  it('keeps the Chat section visible when the template catalog fails', () => {
    const retryTemplates = vi.fn(async () => undefined)
    const failed = {
      ...workspaceContext([chatWorkspace]),
      templates: [],
      templatesError: 'templates failed: 500',
      refreshTemplates: retryTemplates,
    }

    render(
      <WorkspacesContext.Provider value={failed}>
        <ChatWorkspaceSection />
      </WorkspacesContext.Provider>,
    )

    expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy()
    expect(screen.getByText(i18n.t('workspace.templatesUnavailableSidebar'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retryTemplates).toHaveBeenCalledOnce()
  })

  it('caps focused and recent sidebars to a recent work set and keeps Browse complete', async () => {
    const sessions = Array.from({ length: 9 }, (_, index) => chatSession(index + 1))
    const workspace = { ...chatWorkspace, sessions }
    const onNavigate = vi.fn()
    const user = userEvent.setup()

    const expectCappedSidebar = () => {
      expect(screen.getAllByRole('button', { name: /^Conversation \d+$/ })).toHaveLength(8)
      expect(screen.getByRole('button', { name: 'Conversation 9' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Conversation 3' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Conversation 2' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Conversation 1' })).toBeNull()
      expect(screen.getByTestId('harness-recent-heading').nextElementSibling?.textContent).toBe('9')
    }

    const { unmount: unmountFocused } = renderSection([workspace], onNavigate, 'focused')
    expectCappedSidebar()
    const inlineBrowse = screen.getByRole('button', { name: 'View all 9 conversations' })
    inlineBrowse.focus()
    await user.click(inlineBrowse)

    let dialog = screen.getByRole('dialog', { name: 'Browse all conversations' })
    let browser = within(dialog)
    expect(browser.getAllByRole('button', { name: /^Conversation \d+$/ })).toHaveLength(9)
    expect(
      browser.getByRole('button', { name: 'Conversation 1' }).querySelector('[data-agent-runtime-icon="pi"]'),
    ).toBeTruthy()
    expect(browser.getByRole('button', { name: 'Current Workspace' }).getAttribute('aria-pressed')).toBe('true')
    expect(openOrFocus).not.toHaveBeenCalled()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Browse all conversations' })).toBeNull()
    expect(document.activeElement).toBe(inlineBrowse)

    await user.click(inlineBrowse)
    dialog = screen.getByRole('dialog', { name: 'Browse all conversations' })
    browser = within(dialog)

    await user.click(browser.getByRole('button', { name: 'Conversation 3' }))
    expect(openOrFocus).toHaveBeenCalledWith({
      kind: 'workspace',
      params: { wsId: chatWorkspace.id, sessionId: 'chat-session-3', source: 'chat' },
    })
    expect(onNavigate).toHaveBeenCalledTimes(1)
    unmountFocused()

    const { unmount: unmountRecent } = renderSection([workspace], undefined, 'recent')
    expectCappedSidebar()
    await user.click(screen.getByRole('button', { name: 'View all 9 conversations' }))
    dialog = screen.getByRole('dialog', { name: 'Browse all conversations' })
    expect(within(dialog).getByRole('button', { name: 'All Workspaces' }).getAttribute('aria-pressed')).toBe('true')
    unmountRecent()

    focusedTabState.tab = {
      spec: {
        kind: 'workspace',
        params: { wsId: chatWorkspace.id, sessionId: 'chat-session-1', source: 'chat' },
      },
    }
    renderSection([workspace], undefined, 'focused')
    expect(screen.getAllByRole('button', { name: /^Conversation \d+$/ })).toHaveLength(8)
    expect(screen.getByRole('button', { name: 'Conversation 1' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Conversation 2' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Conversation 9' })).toBeTruthy()
    expect(screen.getByText('Recent conversations').nextElementSibling?.textContent).toBe('9')
    expect(
      screen.getByRole('button', { name: 'Conversation 9' }).compareDocumentPosition(
        screen.getByRole('button', { name: 'Conversation 1' }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View all 9 conversations' })).toBeTruthy()
  })

  it('does not show an inline Browse action when every recent conversation fits', () => {
    const workspace = {
      ...chatWorkspace,
      sessions: Array.from({ length: 8 }, (_, index) => chatSession(index + 1)),
    }

    renderSection([workspace], undefined, 'focused')

    expect(screen.getAllByRole('button', { name: /^Conversation \d+$/ })).toHaveLength(8)
    expect(screen.queryByRole('button', { name: /View all \d+ conversations/ })).toBeNull()
  })

  it('keeps every running headless row while still capping the recent work set', () => {
    directoryState.directories = new Map([[chatWorkspace.id, {
      workspace: { id: chatWorkspace.id, tag: chatWorkspace.tag },
      sessions: [
        {
          resumeId: 'resume-headless-running-a',
          agent: 'claude',
          createdAt: Date.parse('2026-08-03T00:00:00.000Z'),
          updatedAt: Date.parse('2026-08-03T01:00:00.000Z'),
          lifecycle: 'active',
          resumable: true,
          active: true,
          latestExecution: {
            taskId: 'task-run-a',
            status: 'running',
            startedAt: Date.parse('2026-08-03T01:00:00.000Z'),
            issueId: 'scan-open',
          },
        },
        {
          resumeId: 'resume-headless-running-b',
          agent: 'codex',
          createdAt: Date.parse('2026-08-03T00:30:00.000Z'),
          updatedAt: Date.parse('2026-08-03T02:00:00.000Z'),
          lifecycle: 'active',
          resumable: true,
          active: true,
          latestExecution: {
            taskId: 'task-run-b',
            status: 'running',
            startedAt: Date.parse('2026-08-03T02:00:00.000Z'),
            issueId: 'risk-watch',
          },
        },
      ],
    }]])
    const sessions = [
      ...Array.from({ length: 9 }, (_, index) => chatSession(index + 1)),
      {
        ...chatSession(20),
        id: 'session-headless-running-a',
        resumeId: 'resume-headless-running-a',
        agent: 'claude',
        name: 'c1',
        surface: 'headless' as const,
        state: 'running' as const,
        title: null,
        lastActiveAt: '2026-08-03T01:00:00.000Z',
      },
      {
        ...chatSession(21),
        id: 'session-headless-running-b',
        resumeId: 'resume-headless-running-b',
        agent: 'codex',
        name: 'x1',
        surface: 'headless' as const,
        state: 'running' as const,
        title: null,
        lastActiveAt: '2026-08-03T02:00:00.000Z',
      },
    ]
    renderSection([{ ...chatWorkspace, sessions }], undefined, 'focused')

    const runningSection = screen.getByRole('region', { name: 'Running in background' })
    expect(within(runningSection).getByText('Scan Open')).toBeTruthy()
    expect(within(runningSection).getByText('Risk Watch')).toBeTruthy()
    expect(within(runningSection).getByText('2')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Conversation \d+$/ })).toHaveLength(8)
    expect(screen.queryByRole('button', { name: 'Conversation 1' })).toBeNull()
    expect(screen.getByTestId('harness-recent-heading').nextElementSibling?.textContent).toBe('9')
  })

  it('browses current or cross-Workspace conversations without leaving the page first', async () => {
    const user = userEvent.setup()
    const olderWorkspace = {
      ...chatWorkspace,
      sessions: [{ ...chatSession(1), title: 'Older thesis' }],
    }
    const currentWorkspace: Workspace = {
      ...chatWorkspace,
      id: 'chat-2',
      tag: 'chat-aug3',
      dir: '/tmp/chat-aug3',
      createdAt: '2026-08-03T00:00:00.000Z',
      sessions: [{
        ...chatSession(2),
        id: 'current-session',
        wsId: 'chat-2',
        title: 'Current thesis',
      }],
    }
    renderSection([olderWorkspace, currentWorkspace], undefined, 'focused')

    const trigger = screen.getByRole('button', { name: 'Chat Workspace options' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browse all conversations' }))

    const dialog = screen.getByRole('dialog', { name: 'Browse all conversations' })
    const browser = within(dialog)
    expect(browser.getByRole('button', { name: 'Current thesis' })).toBeTruthy()
    expect(browser.queryByRole('button', { name: 'Older thesis' })).toBeNull()

    fireEvent.click(browser.getByRole('button', { name: 'All Workspaces' }))
    expect(browser.getByRole('button', { name: 'Older thesis' })).toBeTruthy()

    fireEvent.change(browser.getByRole('searchbox', { name: 'Search conversations…' }), {
      target: { value: 'older' },
    })
    expect(browser.queryByRole('button', { name: 'Current thesis' })).toBeNull()
    expect(browser.getByRole('button', { name: 'Older thesis' })).toBeTruthy()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Browse all conversations' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('does not render the retired Workspace Manager row in the Chat sidebar', () => {
    renderSection([chatWorkspace])
    expect(screen.queryByRole('button', { name: 'Workspace Manager' })).toBeNull()
  })

  it('confirms before archiving a running interactive Session and stops it first', async () => {
    const user = userEvent.setup()
    const running = {
      ...chatSession(1),
      state: 'running' as const,
      pid: 99,
      startedAt: Date.parse('2026-07-01T12:00:00.000Z'),
    }
    renderSection([{ ...chatWorkspace, sessions: [running] }], undefined, 'focused')

    const more = screen.getByRole('button', { name: 'More actions for Conversation 1' })
    more.focus()
    await user.keyboard('{ArrowDown}')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive Conversation 1' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'Archive Conversation 1?' })
    expect(dialog.textContent).toContain('stops this running session')
    expect(actions.pauseSession).not.toHaveBeenCalled()
    expect(actions.setSessionPresence).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(actions.pauseSession).not.toHaveBeenCalled()
    expect(actions.setSessionPresence).not.toHaveBeenCalled()

    more.focus()
    await user.keyboard('{ArrowDown}')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive Conversation 1' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }))

    await waitFor(() => {
      expect(actions.pauseSession).toHaveBeenCalledWith(chatWorkspace.id, running.id)
      expect(actions.setSessionPresence).toHaveBeenCalledWith(
        chatWorkspace.id,
        running.resumeId,
        'archived',
      )
    })
    expect(actions.pauseSession.mock.invocationCallOrder[0]).toBeLessThan(
      actions.setSessionPresence.mock.invocationCallOrder[0]!,
    )
  })

  it('shows background occupancy independently of roster preferences and keeps completion in the dialog', async () => {
    harnessPreference.showHeadlessBornSessions = false
    harnessPreference.showIssueAttachedSessions = false
    const session = { ...chatSession(1), surface: 'headless' as const, state: 'running' as const }
    const entry = { resumeId: session.resumeId, agent: 'pi', active: true, issueAttached: true, rosterVisibility: 'hidden',
      createdAt: 1, updatedAt: 1, resumable: true,
      latestExecution: { taskId: 'run-1', status: 'running', startedAt: 1 } }
    directoryState.directories = new Map([[chatWorkspace.id, { sessions: [entry] }]])
    const workspaces = [{ ...chatWorkspace, sessions: [session] }]
    const rendered = renderSection(workspaces, undefined, 'focused', 'navigation')
    fireEvent.click(screen.getByRole('button', { name: '1 running' }))
    fireEvent.click(screen.getByRole('button', { name: 'Conversation 1' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(openOrFocus).not.toHaveBeenCalled()
    expect(actions.resumeSession).not.toHaveBeenCalled()
    entry.active = false
    entry.latestExecution.status = 'done'
    rendered.rerender(<WorkspacesContext.Provider value={workspaceContext(workspaces)}>
      <ChatWorkspaceSection placement="navigation" /><SessionBusyDialogHost />
    </WorkspacesContext.Provider>)
    expect(screen.getByRole('dialog', { name: 'Background task finished' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '1 running' })).toBeNull()
    entry.latestExecution.status = 'interrupted'
    rendered.rerender(<WorkspacesContext.Provider value={workspaceContext(workspaces)}>
      <ChatWorkspaceSection placement="navigation" /><SessionBusyDialogHost />
    </WorkspacesContext.Provider>)
    expect(screen.getByRole('dialog', { name: 'Background run interrupted' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }))
    expect(openOrFocus).toHaveBeenCalledWith({ kind: 'workspace', params: {
      wsId: chatWorkspace.id, sessionId: session.id, source: 'chat',
    } })
  })

  it('groups running headless Sessions and explains why TUI is temporarily unavailable', async () => {
    const onNavigate = vi.fn()
    directoryState.directories = new Map([[chatWorkspace.id, {
      workspace: { id: chatWorkspace.id, tag: chatWorkspace.tag },
      sessions: [
        {
          resumeId: 'resume-headless-colleague',
          agent: 'codex',
          createdAt: Date.parse('2026-08-01T00:00:00.000Z'),
          updatedAt: Date.parse('2026-08-02T00:00:00.000Z'),
          lifecycle: 'active',
          resumable: true,
          active: false,
          latestExecution: {
            taskId: 'task-done',
            status: 'done',
            startedAt: Date.parse('2026-08-02T00:00:00.000Z'),
            finishedAt: Date.parse('2026-08-02T00:05:00.000Z'),
            assistantPreview: 'Morning scan complete. Semis still lead.',
          },
        },
        {
          resumeId: 'resume-headless-running',
          agent: 'claude',
          createdAt: Date.parse('2026-08-03T00:00:00.000Z'),
          updatedAt: Date.parse('2026-08-03T01:00:00.000Z'),
          lifecycle: 'active',
          resumable: true,
          active: true,
          latestExecution: {
            taskId: 'task-run',
            status: 'running',
            startedAt: Date.parse('2026-08-03T01:00:00.000Z'),
            issueId: 'scan-open',
          },
        },
      ],
    }]])

    const headlessWorkspace = {
      ...chatWorkspace,
      sessions: [
        {
          ...chatSession(20),
          id: 'session-headless-colleague',
          resumeId: 'resume-headless-colleague',
          agent: 'codex',
          name: 'x1',
          surface: 'headless' as const,
          title: null,
          lastActiveAt: '2026-08-02T00:05:00.000Z',
        },
        {
          ...chatSession(21),
          id: 'session-headless-running',
          resumeId: 'resume-headless-running',
          agent: 'claude',
          name: 'c1',
          surface: 'headless' as const,
          state: 'running' as const,
          title: null,
          lastActiveAt: '2026-08-03T01:00:00.000Z',
        },
      ],
    }

    renderSection([headlessWorkspace], onNavigate, 'focused')

    const runningSection = screen.getByRole('region', { name: 'Running in background' })
    expect(within(runningSection).getByText('Scan Open')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Morning scan complete. Semis still lead.' })).toBeTruthy()
    const [runningTitle, runningPlay] = screen.getAllByRole('button', { name: 'Running · Scan Open' })
    fireEvent.click(runningTitle!)
    expect(screen.getByRole('dialog', { name: 'Working on Scan Open' })).toBeTruthy()
    expect(screen.getAllByText('Issue scan-open')).toHaveLength(2)
    expect(openOrFocus).not.toHaveBeenCalled()
    expect(actions.resumeSession).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)

    fireEvent.click(runningPlay!)
    expect(screen.getByRole('dialog', { name: 'Working on Scan Open' })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!)

    fireEvent.click(within(runningSection).getByRole('button', { name: /Running in background/ }))
    expect(within(runningSection).queryByText('Scan Open')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Resume Morning scan complete. Semis still lead.' }))
    expect(actions.resumeSession).toHaveBeenCalledWith(
      chatWorkspace.id,
      'session-headless-colleague',
      'chat',
    )
    await waitFor(() => expect(onNavigate).toHaveBeenCalledOnce())

    const user = userEvent.setup()
    const more = screen.getByRole('button', { name: 'More actions for Morning scan complete. Semis still lead.' })
    more.focus()
    await user.keyboard('{ArrowDown}')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive Morning scan complete. Semis still lead.' }))
    expect(actions.setSessionPresence).toHaveBeenCalledWith(
      chatWorkspace.id,
      'resume-headless-colleague',
      'archived',
    )
  })

  it('shows headless-born Sessions by default under the unified Threads visibility model while still hiding rosterVisibility hidden entries', () => {
    const visibleWorkspace = {
      ...chatWorkspace,
      sessions: [
        { ...chatSession(1), title: 'Interactive thesis' },
        {
          ...chatSession(20),
          id: 'session-headless-colleague',
          resumeId: 'resume-headless-colleague',
          agent: 'codex',
          name: 'x1',
          surface: 'headless' as const,
          title: null,
        },
        {
          ...chatSession(21),
          id: 'session-hidden-desk',
          resumeId: 'resume-hidden-desk',
          agent: 'codex',
          name: 'x2',
          surface: 'headless' as const,
          title: 'Telegram Phone Desk',
        },
      ],
    }
    directoryState.directories = new Map([[chatWorkspace.id, {
      workspace: { id: chatWorkspace.id, tag: chatWorkspace.tag },
      sessions: [{
        resumeId: 'resume-hidden-desk',
        agent: 'codex',
        createdAt: Date.parse('2026-08-03T00:00:00.000Z'),
        updatedAt: Date.parse('2026-08-03T01:00:00.000Z'),
        lifecycle: 'active',
        resumable: true,
        active: false,
        rosterVisibility: 'hidden',
      }],
    }]])
    renderSection([visibleWorkspace], undefined, 'focused')
    expect(screen.getByRole('button', { name: 'Interactive thesis' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'x1' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Telegram Phone Desk' })).toBeNull()
  })

  it('keeps headless occupancy inside Browse Running without a Headless filter', () => {
    directoryState.directories = new Map([[chatWorkspace.id, {
      workspace: { id: chatWorkspace.id, tag: chatWorkspace.tag },
      sessions: [{
        resumeId: 'resume-headless-running',
        agent: 'claude',
        createdAt: Date.parse('2026-08-03T00:00:00.000Z'),
        updatedAt: Date.parse('2026-08-03T01:00:00.000Z'),
        lifecycle: 'active',
        resumable: true,
        active: true,
        latestExecution: {
          taskId: 'task-run',
          status: 'running',
          startedAt: Date.parse('2026-08-03T01:00:00.000Z'),
          issueId: 'scan-open',
        },
      }],
    }]])
    const pausedWorkspace = {
      ...chatWorkspace,
      sessions: [
        { ...chatSession(1), title: 'Paused thesis' },
        {
          ...chatSession(22),
          id: 'session-headless-running',
          resumeId: 'resume-headless-running',
          agent: 'claude',
          name: 'c1',
          surface: 'headless' as const,
          state: 'running' as const,
          title: null,
          lastActiveAt: '2026-08-03T01:00:00.000Z',
        },
      ],
    }
    renderSection([pausedWorkspace], undefined, 'focused')

    fireEvent.click(screen.getByRole('button', { name: 'Chat Workspace options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browse all conversations' }))
    const dialog = screen.getByRole('dialog', { name: 'Browse all conversations' })
    const browser = within(dialog)
    expect(browser.getByRole('button', { name: 'Paused thesis' })).toBeTruthy()
    expect(browser.getByRole('button', { name: 'Running · Scan Open' })).toBeTruthy()

    fireEvent.click(browser.getByRole('button', { name: /^Running$/ }))
    expect(browser.queryByRole('button', { name: 'Paused thesis' })).toBeNull()
    expect(browser.getByRole('button', { name: 'Running · Scan Open' })).toBeTruthy()
    expect(browser.queryByRole('button', { name: 'Headless' })).toBeNull()
  })

  it('projects Issue identity across focused, recent, multi, and browse rosters', () => {
    const launchPrompt = [
      '# Daily market close',
      '',
      'You are the close-desk analyst. Review semiconductors, rates, and open risk.',
    ].join('\n')
    const longEnglish = 'Review the overnight cross-asset tape and summarize every open risk before the cash open'
    const longCjk = '请在开盘前复查隔夜跨资产波动并整理所有未平仓风险'
    directoryState.directories = new Map([
      [chatWorkspace.id, {
        workspace: { id: chatWorkspace.id, tag: chatWorkspace.tag },
        sessions: [
          {
            resumeId: 'resume-issue',
            agent: 'codex',
            createdAt: Date.parse('2026-08-04T00:00:00.000Z'),
            updatedAt: Date.parse('2026-08-04T01:00:00.000Z'),
            lifecycle: 'active' as const,
            resumable: true,
            active: false,
            createdBy: {
              kind: 'issue' as const,
              workspaceId: chatWorkspace.id,
              issueId: 'daily-market-close',
              policy: 'new-then-resume' as const,
              fire: 'schedule' as const,
            },
            latestExecution: {
              taskId: 'task-issue',
              status: 'done' as const,
              startedAt: Date.parse('2026-08-04T00:50:00.000Z'),
              finishedAt: Date.parse('2026-08-04T01:00:00.000Z'),
              issueId: 'daily-market-close',
              assistantPreview: 'Close scan finished. Semis still lead.',
            },
          },
          {
            resumeId: 'resume-named',
            agent: 'pi',
            createdAt: Date.parse('2026-08-03T00:00:00.000Z'),
            updatedAt: Date.parse('2026-08-03T01:00:00.000Z'),
            lifecycle: 'active' as const,
            resumable: true,
            active: false,
            displayName: 'AAPL desk',
            createdBy: {
              kind: 'issue' as const,
              workspaceId: chatWorkspace.id,
              issueId: 'aapl-earnings',
              policy: 'new-each-run' as const,
              fire: 'retry' as const,
            },
          },
          {
            resumeId: 'chat-resume-1',
            agent: 'pi',
            createdAt: Date.parse('2026-07-01T00:00:00.000Z'),
            updatedAt: Date.parse('2026-07-01T12:00:00.000Z'),
            lifecycle: 'active' as const,
            resumable: true,
            active: false,
            createdBy: { kind: 'interactive' as const, surface: 'quick-chat' as const },
            interactive: {
              name: 'p1',
              title: longEnglish,
              state: 'paused' as const,
              lastActiveAt: '2026-07-01T12:00:00.000Z',
            },
          },
        ],
      }],
      ['chat-2', {
        workspace: { id: 'chat-2', tag: 'chat-aug3' },
        sessions: [{
          resumeId: 'resume-conversation',
          agent: 'pi',
          createdAt: Date.parse('2026-08-05T00:00:00.000Z'),
          updatedAt: Date.parse('2026-08-05T02:00:00.000Z'),
          lifecycle: 'active' as const,
          resumable: true,
          active: false,
          createdBy: {
            kind: 'conversation' as const,
            caller: { kind: 'human' as const },
            reason: 'explicit-workspace',
          },
        }],
      }],
    ])

    const focusedWorkspace: Workspace = {
      ...chatWorkspace,
      sessions: [
        {
          ...chatSession(30),
          id: 'session-issue',
          resumeId: 'resume-issue',
          agent: 'codex',
          name: 'x1',
          surface: 'headless',
          title: launchPrompt,
          lastActiveAt: '2026-08-06T01:00:00.000Z',
        },
        {
          ...chatSession(31),
          id: 'session-named',
          resumeId: 'resume-named',
          displayName: 'AAPL desk',
          title: launchPrompt,
          lastActiveAt: '2026-08-03T01:00:00.000Z',
        },
        { ...chatSession(1), title: longEnglish },
      ],
    }
    const otherWorkspace: Workspace = {
      ...chatWorkspace,
      id: 'chat-2',
      tag: 'chat-aug3',
      dir: '/tmp/chat-aug3',
      createdAt: '2026-08-03T00:00:00.000Z',
      sessions: [{
        ...chatSession(2),
        id: 'session-conversation',
        resumeId: 'resume-conversation',
        wsId: 'chat-2',
        title: longCjk,
        lastActiveAt: '2026-08-05T02:00:00.000Z',
      }],
    }

    const expectSharedTitles = (scope: HTMLElement | Document = document) => {
      const view = scope === document ? screen : within(scope as HTMLElement)
      expect(view.getByRole('button', { name: 'Daily Market Close' })).toBeTruthy()
      expect(view.getByRole('button', { name: 'AAPL desk' })).toBeTruthy()
      expect(view.getByRole('button', { name: longEnglish })).toBeTruthy()
      expect(view.queryByRole('button', { name: launchPrompt })).toBeNull()
      expect(view.queryByText(launchPrompt)).toBeNull()
    }

    const { unmount: unmountFocused } = renderSection(
      [focusedWorkspace, otherWorkspace],
      undefined,
      'focused',
    )
    expectSharedTitles()
    expect(screen.getAllByText('Issue')).toHaveLength(2)
    expect(screen.queryByText(longCjk)).toBeNull()
    unmountFocused()

    const { unmount: unmountRecent } = renderSection(
      [focusedWorkspace, otherWorkspace],
      undefined,
      'recent',
    )
    expectSharedTitles()
    expect(screen.getByRole('button', { name: longCjk })).toBeTruthy()
    expect(screen.getAllByText('Issue · chat-jul11')).toHaveLength(2)
    expect(screen.getByText('Conversation · chat-aug3')).toBeTruthy()
    unmountRecent()

    renderSection([focusedWorkspace, otherWorkspace], undefined, 'multi')
    expectSharedTitles()
    expect(screen.getByRole('button', { name: longCjk })).toBeTruthy()
    expect(screen.getAllByText('Issue')).toHaveLength(2)
    expect(screen.getByText('Conversation')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Chat Workspace options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browse all conversations' }))
    const dialog = screen.getByRole('dialog', { name: 'Browse all conversations' })
    const browser = within(dialog)
    expectSharedTitles(dialog)
    fireEvent.click(browser.getByRole('button', { name: 'All Workspaces' }))
    expectSharedTitles(dialog)
    expect(browser.getByRole('button', { name: longCjk })).toBeTruthy()
    expect(browser.getAllByText('Issue')).toHaveLength(2)
    expect(browser.getByText('Conversation')).toBeTruthy()
  })

  it('filters sessions case-insensitively with NFKC normalization across title, agent, resumeId, issueId, and workspace metadata', () => {
    directoryState.directories = new Map([[chatWorkspace.id, {
      workspace: { id: chatWorkspace.id, tag: chatWorkspace.tag },
      sessions: [
        {
          resumeId: 'resume-issue-alpha',
          agent: 'codex',
          createdAt: Date.parse('2026-08-01T00:00:00.000Z'),
          updatedAt: Date.parse('2026-08-02T00:00:00.000Z'),
          lifecycle: 'active',
          resumable: true,
          active: false,
          latestExecution: {
            taskId: 'task-1',
            status: 'done',
            startedAt: Date.parse('2026-08-02T00:00:00.000Z'),
            issueId: 'macro-rates-watch',
          },
        },
      ],
    }]])

    const namedWorkspace: Workspace = {
      ...chatWorkspace,
      displayName: 'Rates Desk',
      sessions: [
        {
          ...chatSession(1),
          id: 'session-1',
          resumeId: 'resume-issue-alpha',
          agent: 'codex',
          title: 'Daily Yield Check',
        },
        {
          ...chatSession(2),
          id: 'session-2',
          resumeId: 'resume-beta-99',
          agent: 'claude',
          title: 'Semiconductor Earnings',
        },
      ],
    }

    const renderWithQuery = (searchQuery?: string) => render(
      <WorkspacesContext.Provider value={workspaceContext([namedWorkspace])}>
        <ChatWorkspaceSection displayMode="focused" placement="sidebar" searchQuery={searchQuery} />
      </WorkspacesContext.Provider>,
    )

    // Omitted / whitespace-only keeps all rows identically.
    const view = renderWithQuery('   ')
    expect(screen.getByRole('button', { name: 'Daily Yield Check' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Semiconductor Earnings' })).toBeTruthy()

    // Full-width NFKC query matching title case-insensitively.
    view.rerender(
      <WorkspacesContext.Provider value={workspaceContext([namedWorkspace])}>
        <ChatWorkspaceSection displayMode="focused" placement="sidebar" searchQuery="ＳＥＭＩ" />
      </WorkspacesContext.Provider>,
    )
    expect(screen.getByRole('button', { name: 'Semiconductor Earnings' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Daily Yield Check' })).toBeNull()

    // Filter by agent.
    view.rerender(
      <WorkspacesContext.Provider value={workspaceContext([namedWorkspace])}>
        <ChatWorkspaceSection displayMode="focused" placement="sidebar" searchQuery="codex" />
      </WorkspacesContext.Provider>,
    )
    expect(screen.getByRole('button', { name: 'Daily Yield Check' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Semiconductor Earnings' })).toBeNull()

    // Filter by resumeId.
    view.rerender(
      <WorkspacesContext.Provider value={workspaceContext([namedWorkspace])}>
        <ChatWorkspaceSection displayMode="focused" placement="sidebar" searchQuery="beta-99" />
      </WorkspacesContext.Provider>,
    )
    expect(screen.getByRole('button', { name: 'Semiconductor Earnings' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Daily Yield Check' })).toBeNull()

    // Filter by issueId.
    view.rerender(
      <WorkspacesContext.Provider value={workspaceContext([namedWorkspace])}>
        <ChatWorkspaceSection displayMode="focused" placement="sidebar" searchQuery="macro-rates-watch" />
      </WorkspacesContext.Provider>,
    )
    expect(screen.getByRole('button', { name: 'Daily Yield Check' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Semiconductor Earnings' })).toBeNull()

    // Filter by workspace display name.
    view.rerender(
      <WorkspacesContext.Provider value={workspaceContext([namedWorkspace])}>
        <ChatWorkspaceSection displayMode="focused" placement="sidebar" searchQuery="rates desk" />
      </WorkspacesContext.Provider>,
    )
    expect(screen.getByRole('button', { name: 'Daily Yield Check' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Semiconductor Earnings' })).toBeTruthy()

    // Non-matching query shows empty matches state.
    view.rerender(
      <WorkspacesContext.Provider value={workspaceContext([namedWorkspace])}>
        <ChatWorkspaceSection displayMode="focused" placement="sidebar" searchQuery="no-such-thread" />
      </WorkspacesContext.Provider>,
    )
    expect(screen.queryByRole('button', { name: 'Daily Yield Check' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Semiconductor Earnings' })).toBeNull()
    expect(screen.getByText(i18n.t('chat.noConversationMatches'))).toBeTruthy()
  })
})
