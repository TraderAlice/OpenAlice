// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ActivityBar } from './ActivityBar'

const mocks = vi.hoisted(() => ({
  focusedKind: 'issue',
  selectedSidebar: 'issue',
  setSidebar: vi.fn(),
  openOrFocus: vi.fn(),
  setCollapsed: vi.fn(),
  setRailCollapsed: vi.fn(),
  railCollapsed: false as boolean | null,
  connectorWarnings: 0,
  workspaces: [] as Array<{ id: string; template?: string; sessions: Array<{ id: string; state: string }> }>,
}))

vi.mock('../tabs/store', () => ({
  useWorkspace: (selector: (state: Record<string, unknown>) => unknown) => selector({
    selectedSidebar: mocks.selectedSidebar,
    setSidebar: mocks.setSidebar,
    openOrFocus: mocks.openOrFocus,
  }),
}))

vi.mock('../live/inbox-read', () => ({
  useUnreadInboxCount: () => 0,
}))

vi.mock('../tabs/types', () => ({ getFocusedTab: () => ({ spec: { kind: mocks.focusedKind } }) }))
vi.mock('../contexts/workspaces-context', () => ({
  useOptionalWorkspaces: () => ({
    workspaces: mocks.workspaces,
    commander: null,
  }),
}))

vi.mock('../live/trading-push', () => ({
  usePendingPushCount: () => 0,
}))

vi.mock('../live/connector-health', () => ({
  useConnectorWarningCount: () => mocks.connectorWarnings,
}))

vi.mock('../live/activity-bar-collapse', () => ({
  useActivityBarCollapse: (selector: (state: Record<string, unknown>) => unknown) => selector({
    collapsedSections: {},
    setCollapsed: mocks.setCollapsed,
    railCollapsed: mocks.railCollapsed,
    setRailCollapsed: mocks.setRailCollapsed,
  }),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { count?: number }) => ({
      'nav.quickStart': 'Quick Start',
      'nav.item.commander': 'Commander',
      'nav.item.threads': 'Threads',
      'nav.item.issue': 'Issues',
      'nav.item.tracked': 'Tracked',
      'nav.item.connectors': 'Connectors',
      'commander.pendingReports': `${params?.count ?? 0} pending reports`,
      'threads.runningCount': `${params?.count ?? 0} running`,
      'nav.connectorNeedsAttention': '1 connector needs attention',
      'nav.collapseRail': 'Collapse activity bar',
      'nav.expandRail': 'Expand activity bar',
      'nav.section.beta': 'Beta',
      'nav.section.system': 'System',
    })[key] ?? key,
  }),
}))

vi.mock('./ActivityBarUtilityMenu', () => ({
  ActivityBarUtilityMenu: ({ onOpenSettings, onOpenConnectors, connectorWarnings, connectorsActive }: {
    onOpenSettings: () => void; onOpenConnectors: () => void; connectorWarnings: number; connectorsActive: boolean
  }) => (
    <div data-testid="activity-bar-utility-state" data-warnings={connectorWarnings} data-active={connectorsActive}>
      <button type="button" data-testid="activity-bar-utility" onClick={onOpenSettings}>Utilities</button>
      <button type="button" onClick={onOpenConnectors}>Open Connectors</button>
    </div>
  ),
}))

beforeEach(() => {
  mocks.selectedSidebar = 'issue'
  mocks.focusedKind = 'issue'
  mocks.connectorWarnings = 0
  mocks.railCollapsed = false
  mocks.workspaces = []
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('ActivityBar current destination', () => {
  it('hosts the shell collapse action beside the brand only when expanded', () => {
    const view = render(<ActivityBar open onClose={vi.fn()} headerAction={<button>Collapse navigation</button>} />)
    expect(screen.getByTestId('activity-bar').firstElementChild?.contains(screen.getByRole('button', { name: 'Collapse navigation' }))).toBe(true)
    mocks.railCollapsed = true
    view.rerender(<ActivityBar open onClose={vi.fn()} headerAction={<button>Collapse navigation</button>} />)
    expect(screen.queryByRole('button', { name: 'Collapse navigation' })).toBeNull()
  })
  it('exposes the visually active product area as the current page', () => {
    const { rerender } = render(<ActivityBar open onClose={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Issues' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Quick Start' }).getAttribute('aria-current')).toBeNull()
    expect(document.querySelectorAll('nav [aria-current="page"]')).toHaveLength(1)
    expect(screen.getByTestId('activity-bar').getAttribute('data-rail-layout')).toBe('full')

    mocks.selectedSidebar = 'quick-start'
    mocks.focusedKind = 'quick-start'
    rerender(<ActivityBar open onClose={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Quick Start' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Quick Start' }).getAttribute('aria-label')).toBe('Quick Start')
    expect(screen.getByRole('button', { name: 'Issues' }).getAttribute('aria-current')).toBeNull()
    expect(document.querySelectorAll('nav [aria-current="page"]')).toHaveLength(1)
    expect(screen.getByTestId('activity-bar').getAttribute('data-rail-layout')).toBe('full')
    expect(screen.queryByRole('button', { name: 'Collapse activity bar' })).toBeNull()
    expect(screen.getByTestId('activity-bar').firstElementChild?.querySelector('img')).toBeNull()
  })

  it('moves Connectors and its warning state into the utility menu', () => {
    mocks.connectorWarnings = 1
    mocks.selectedSidebar = 'connectors'
    const onClose = vi.fn()
    render(<ActivityBar open onClose={onClose} />)
    expect(screen.queryByRole('button', { name: 'Connectors' })).toBeNull()
    expect(screen.getByTestId('activity-bar-utility-state').dataset.warnings).toBe('1')
    expect(screen.getByTestId('activity-bar-utility-state').dataset.active).toBe('true')
    screen.getByRole('button', { name: 'Open Connectors' }).click()
    expect(mocks.setSidebar).toHaveBeenCalledWith('connectors')
    expect(mocks.openOrFocus).toHaveBeenCalledWith({ kind: 'connectors', params: {} })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ['threads', 'threads'],
    ['chat', 'chat-landing'],
    ['chat', 'workspace'],
    ['auto-quant', 'auto-quant-landing'],
    ['auto-quant', 'harness-surface'],
    ['prediction', 'auto-prediction-landing'],
    ['prediction', 'workspace-details'],
    ['chat', 'file-viewer'],
  ])('highlights Threads instead of Quick Start or Commander for (%s, %s)', (selectedSidebar, focusedKind) => {
    mocks.selectedSidebar = selectedSidebar
    mocks.focusedKind = focusedKind
    render(<ActivityBar open onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Threads' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Quick Start' }).hasAttribute('aria-current')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Commander' })).toBeNull()
    expect(document.querySelectorAll('nav [aria-current="page"]')).toHaveLength(1)
    expect(screen.getByTestId('activity-threads-divider')).toBeTruthy()
  })

  it('does not highlight Threads when viewing a Tracked file artifact', () => {
    mocks.selectedSidebar = 'tracked'
    mocks.focusedKind = 'file-viewer'
    render(<ActivityBar open onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Tracked' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Threads' }).hasAttribute('aria-current')).toBe(false)
    expect(document.querySelectorAll('nav [aria-current="page"]')).toHaveLength(1)
  })

  it('opens /threads when clicking Threads and displays running count excluding commander and legacy manager', () => {
    mocks.workspaces = [
      { id: 'commander', template: 'commander', sessions: [{ id: 'c1', state: 'running' }] },
      { id: 'workspace-manager', sessions: [{ id: 'm1', state: 'running' }] },
      { id: 'chat-1', template: 'chat', sessions: [{ id: 's1', state: 'running' }, { id: 's2', state: 'paused' }] },
      { id: 'aq-1', template: 'auto-quant-v2', sessions: [{ id: 's3', state: 'running' }] },
    ]
    const onClose = vi.fn()
    render(<ActivityBar open onClose={onClose} />)

    const runningPill = screen.getByLabelText('2 running')
    expect(runningPill.textContent).toBe('2')

    screen.getByRole('button', { name: 'Threads' }).click()
    expect(mocks.setSidebar).toHaveBeenCalledWith('threads')
    expect(mocks.openOrFocus).toHaveBeenCalledWith({ kind: 'threads', params: {} })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('opens Settings from the application utility menu', () => {
    render(<ActivityBar open onClose={vi.fn()} />)

    screen.getByTestId('activity-bar-utility').click()
    expect(mocks.setSidebar).toHaveBeenCalledWith('settings')
    expect(mocks.openOrFocus).toHaveBeenCalledWith({
      kind: 'settings',
      params: { category: 'general' },
    })
  })

  it('leaves global toggling to the top bar without duplicating the Alice portrait when compact', () => {
    mocks.railCollapsed = true
    render(<ActivityBar open onClose={vi.fn()} />)
    const activityBar = screen.getByTestId('activity-bar')
    expect(activityBar.getAttribute('data-rail-layout')).toBe('compact')
    expect(activityBar.firstElementChild?.querySelector('img')).toBeNull()
    expect(screen.queryByRole('button', { name: /activity bar/ })).toBeNull()
  })

  it('uses the compact breakpoint only as a default, never an expansion lock', () => {
    mocks.railCollapsed = null
    const view = render(<ActivityBar open onClose={vi.fn()} railMode="compact" />)
    expect(screen.getByTestId('activity-bar').getAttribute('data-rail-layout')).toBe('compact')
    mocks.railCollapsed = false
    mocks.selectedSidebar = 'chat'
    view.rerender(<ActivityBar open onClose={vi.fn()} railMode="compact" />)
    expect(screen.getByTestId('activity-bar').getAttribute('data-rail-layout')).toBe('narrow')
    mocks.railCollapsed = true
    view.rerender(<ActivityBar open onClose={vi.fn()} railMode="full" />)
    expect(screen.getByTestId('activity-bar').getAttribute('data-rail-layout')).toBe('compact')
  })

  it('omits standalone Commander from the rail and marks Quick Start active when viewing /commander', () => {
    mocks.selectedSidebar = 'commander'
    mocks.focusedKind = 'commander'
    render(<ActivityBar open onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Commander' })).toBeNull()
    const quickStart = screen.getByRole('button', { name: 'Quick Start' })
    expect(quickStart.getAttribute('aria-current')).toBe('page')
    quickStart.click()
    expect(mocks.setSidebar).toHaveBeenCalledWith('quick-start')
    expect(mocks.openOrFocus).toHaveBeenCalledWith({ kind: 'quick-start', params: {} })
  })
})
