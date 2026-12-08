// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { i18n } from '../i18n'
import { useHarnessWorkbench } from '../live/harness-workbench'
import { useThreadsState } from '../live/threads-state'
import type { ViewSpec } from '../tabs/types'
import { ChatPageShell } from './ChatPageShell'

vi.mock('../components/ThreadsSidebar', () => ({
  ThreadsSidebar: ({ onNavigate }: { onNavigate?: () => void }) => (
    <div data-testid="threads-sidebar">
      <button type="button" onClick={onNavigate}>Mock Thread Row</button>
    </div>
  ),
}))

vi.mock('../components/harness/HarnessWorkbench', () => ({
  HarnessWorkbench: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="harness-workbench">{children}</div>
  ),
}))

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let viewportWidth = 1280

function stubMatchMedia(width: number) {
  viewportWidth = width
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => {
    const minMatch = /\(min-width:\s*(\d+)px\)/.exec(query)
    const min = minMatch ? Number(minMatch[1]) : 0
    return {
      matches: viewportWidth >= min,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }
  }))
}

beforeEach(async () => {
  window.localStorage.clear()
  useHarnessWorkbench.setState({ workspaces: {} })
  useThreadsState.setState({ lastSpec: null, filter: 'all', searchQuery: '' })
  await i18n.changeLanguage('en')
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  stubMatchMedia(1280)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ChatPageShell', () => {
  it('mounts the unified Threads secondary sidebar inside PageSidebarLayout on desktop', () => {
    render(<ChatPageShell><div>Chat content</div></ChatPageShell>)

    expect(screen.getByTestId('page-sidebar-desktop')).toBeTruthy()
    expect(screen.getByTestId('threads-sidebar')).toBeTruthy()
    expect(screen.getByText('Chat content')).toBeTruthy()
  })

  it('auto-collapses the Threads sidebar into a drawer below 1440px when the right-side work panel opens', () => {
    const spec: ViewSpec = {
      kind: 'workspace',
      params: { wsId: 'aq-1', sessionId: 's-1', source: 'auto-quant' },
    }
    render(<ChatPageShell mode="auto-quant" spec={spec}><div>Quant content</div></ChatPageShell>)

    // Work panel closed at 1280px (>= 768px): desktop sidebar is expanded.
    expect(screen.getByTestId('page-sidebar-desktop')).toBeTruthy()
    expect(screen.getByTestId('threads-sidebar')).toBeTruthy()

    // Opening right-side Studio/Files raises desktopMinWidth to 1440px -> collapses into drawer toggle at 1280px.
    act(() => {
      useHarnessWorkbench.getState().openTab('aq-1', { id: 'studio', kind: 'studio' })
    })

    expect(screen.queryByTestId('page-sidebar-desktop')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Threads' })).toBeTruthy()

    // Closing the work panel restores desktopMinWidth to 768px -> sidebar re-expands.
    act(() => {
      useHarnessWorkbench.getState().patch('aq-1', { open: false })
    })

    expect(screen.getByTestId('page-sidebar-desktop')).toBeTruthy()
    expect(screen.getByTestId('threads-sidebar')).toBeTruthy()
  })

  it('keeps the Threads sidebar open at 1440px+ even when the right-side work panel opens', () => {
    stubMatchMedia(1440)
    const spec: ViewSpec = {
      kind: 'workspace',
      params: { wsId: 'aq-1', sessionId: 's-1', source: 'auto-quant' },
    }
    render(<ChatPageShell mode="auto-quant" spec={spec}><div>Quant content</div></ChatPageShell>)

    act(() => {
      useHarnessWorkbench.getState().openTab('aq-1', { id: 'files', kind: 'files' })
    })

    expect(screen.getByTestId('page-sidebar-desktop')).toBeTruthy()
    expect(screen.getByTestId('threads-sidebar')).toBeTruthy()
  })

  it('records rememberable thread specs in useThreadsState and ignores non-rememberable specs', () => {
    const wsSpec: ViewSpec = {
      kind: 'workspace',
      params: { wsId: 'chat-1', sessionId: 's-1', source: 'chat' },
    }
    const { rerender } = render(
      <ChatPageShell mode="chat" spec={wsSpec}><div>Session</div></ChatPageShell>,
    )
    expect(useThreadsState.getState().lastSpec).toEqual(wsSpec)

    const studioSpec: ViewSpec = { kind: 'harness-surface', params: { wsId: 'aq-1', capability: 'studio', source: 'auto-quant' } }
    rerender(<ChatPageShell mode="auto-quant" spec={studioSpec}><div>Studio</div></ChatPageShell>)
    expect(useThreadsState.getState().lastSpec).toEqual(studioSpec)

    // Landing composers and non-rememberable specs must not overwrite lastSpec.
    const landingSpec: ViewSpec = { kind: 'auto-quant-landing', params: { targetWsId: 'aq-1' } }
    rerender(<ChatPageShell mode="auto-quant" spec={landingSpec}><div>Landing</div></ChatPageShell>)
    expect(useThreadsState.getState().lastSpec).toEqual(studioSpec)

    const commanderSpec: ViewSpec = { kind: 'commander', params: {} }
    rerender(<ChatPageShell mode="chat" spec={commanderSpec}><div>Commander</div></ChatPageShell>)
    expect(useThreadsState.getState().lastSpec).toEqual(studioSpec)
  })
})
