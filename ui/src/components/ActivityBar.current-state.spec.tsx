// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_BETA_FEATURES, useBetaFeatures } from '../live/beta-features'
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
vi.mock('./workspace/ChatWorkspaceSection', () => ({
  ChatWorkspaceSection: ({ mode }: { mode: string }) => <div data-testid={`harness-${mode}`} />,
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
      'nav.item.issue': 'Issues',
      'nav.item.connectors': 'Connectors',
      'commander.pendingReports': `${params?.count ?? 0} pending reports`,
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

  it.each(['workspace', 'chat-landing'])('keeps Quick Start separate from the Chat Harness (%s)', focusedKind => {
    mocks.selectedSidebar = 'chat'
    mocks.focusedKind = focusedKind
    render(<ActivityBar open onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Quick Start' }).hasAttribute('aria-current')).toBe(false)
    expect(screen.getAllByTestId(/^harness-/).map(node => node.dataset.testid)).toEqual(['harness-chat', 'harness-auto-quant'])
    const tools = document.getElementById('activity-section-primary')!
    expect(tools.contains(screen.getByTestId('harness-auto-quant'))).toBe(false)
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

  it('hides Commander by default and marks it active when its Beta switch is enabled', () => {
    useBetaFeatures.setState(DEFAULT_BETA_FEATURES)
    const { rerender } = render(<ActivityBar open onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Commander' })).toBeNull()

    useBetaFeatures.setState({ ...DEFAULT_BETA_FEATURES, commander: true })
    mocks.selectedSidebar = 'commander'
    mocks.focusedKind = 'commander'
    rerender(<ActivityBar open onClose={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Commander' })
    expect(button.getAttribute('aria-current')).toBe('page')
    button.click()
    expect(mocks.setSidebar).toHaveBeenCalledWith('commander')
    expect(mocks.openOrFocus).toHaveBeenCalledWith({ kind: 'commander', params: {} })
    useBetaFeatures.setState(DEFAULT_BETA_FEATURES)
  })

  it('expands compact rail as a floating Chrome-style hover-peek overlay after 150ms, locks open while a popup trigger is open, and retracts immediately on destination click', () => {
    vi.useFakeTimers()
    try {
      mocks.railCollapsed = true
      render(<ActivityBar open onClose={vi.fn()} headerAction={<button>Pin sidebar</button>} />)
      const slot = screen.getByTestId('activity-bar-slot')
      const activityBar = screen.getByTestId('activity-bar')
      expect(slot.getAttribute('data-rail-slot')).toBe('compact')
      expect(slot.className).toContain('md:w-[var(--oa-rail-compact-width,50px)]')
      expect(activityBar.getAttribute('data-rail-layout')).toBe('compact')
      expect(activityBar.getAttribute('data-rail-peek')).toBeNull()
      expect(activityBar.className).toContain('md:w-[var(--oa-rail-compact-width,50px)]')
      expect(screen.queryByRole('button', { name: 'Pin sidebar' })).toBeNull()

      // Quick brush (< 150ms) does not flicker the overlay open
      fireEvent.pointerEnter(activityBar, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(90)
      })
      expect(activityBar.getAttribute('data-rail-peek')).toBeNull()
      fireEvent.pointerLeave(activityBar, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(100)
      })
      expect(activityBar.getAttribute('data-rail-peek')).toBeNull()

      // Hover dwell >= 150ms glides open the floating overlay while keeping layout slot compact
      fireEvent.pointerEnter(activityBar, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(160)
      })
      expect(slot.getAttribute('data-rail-slot')).toBe('compact')
      expect(slot.className).toContain('md:w-[var(--oa-rail-compact-width,50px)]')
      expect(activityBar.getAttribute('data-rail-layout')).toBe('compact')
      expect(activityBar.getAttribute('data-rail-peek')).toBe('true')
      expect(activityBar.className).toContain('md:w-[260px]')
      expect(screen.getByRole('button', { name: 'Pin sidebar' })).toBeTruthy()

      // Leaving while an internal dropdown trigger is marked open keeps the overlay locked open
      const utilityBtn = screen.getByTestId('activity-bar-utility')
      utilityBtn.setAttribute('data-popup-open', '')
      fireEvent.pointerLeave(activityBar, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(200)
      })
      expect(activityBar.getAttribute('data-rail-peek')).toBe('true')

      // Once the dropdown closes outside the rail, the watcher retracts the overlay
      utilityBtn.removeAttribute('data-popup-open')
      act(() => {
        vi.advanceTimersByTime(150)
      })
      expect(activityBar.getAttribute('data-rail-peek')).toBeNull()

      // Re-open via hover and verify clicking a destination retracts immediately
      act(() => {
        vi.advanceTimersByTime(350)
      })
      fireEvent.pointerEnter(activityBar, { pointerType: 'mouse' })
      act(() => {
        vi.advanceTimersByTime(160)
      })
      expect(activityBar.getAttribute('data-rail-peek')).toBe('true')
      fireEvent.click(screen.getByRole('button', { name: 'Issues' }))
      expect(activityBar.getAttribute('data-rail-peek')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps macOS compact traffic-light slot synced at 88px and excludes hover-peek from the 88px width lock', () => {
    const indexCss = readFileSync(resolve(import.meta.dirname, '../index.css'), 'utf8')
    expect(indexCss).toContain('--oa-mac-traffic-lights-width: 88px;')
    expect(indexCss).toContain('--oa-rail-compact-width: var(--oa-mac-traffic-lights-width);')
    expect(indexCss).toContain('.oa-desktop-mac [data-rail-slot="compact"]')
    expect(indexCss).toContain('.oa-desktop-mac #activity-bar[data-rail-layout="compact"]:not([data-rail-peek="true"])')
    expect(indexCss).not.toMatch(/\.oa-desktop-mac\s+#activity-bar\[data-rail-layout="compact"\]\s*\{/)
    expect(indexCss).toContain('#activity-bar:is(:not([data-rail-layout="compact"]), [data-rail-peek="true"]) .oa-nav-item')
  })
})
