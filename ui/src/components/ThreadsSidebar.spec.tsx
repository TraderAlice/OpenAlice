// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { i18n } from '../i18n'
import { DEFAULT_BETA_FEATURES, useBetaFeatures } from '../live/beta-features'
import { useThreadsState } from '../live/threads-state'
import { ThreadsSidebar } from './ThreadsSidebar'

const sectionCalls = vi.hoisted(() => ({
  renderCount: 0,
  onNavigateSpy: vi.fn(),
}))

vi.mock('./workspace/ChatWorkspaceSection', () => ({
  ChatWorkspaceSection: ({
    mode,
    placement,
    allowNew,
    searchQuery,
    onNavigate,
  }: {
    mode: string
    placement?: string
    allowNew?: boolean
    searchQuery?: string
    onNavigate?: () => void
  }) => {
    sectionCalls.renderCount += 1
    return (
      <div
        data-testid={`threads-section-${mode}`}
        data-placement={placement}
        data-allow-new={String(allowNew)}
        data-search-query={searchQuery ?? ''}
      >
        <button type="button" onClick={() => onNavigate?.()}>
          Navigate {mode}
        </button>
      </div>
    )
  },
}))

beforeEach(async () => {
  window.localStorage.clear()
  useBetaFeatures.setState({ ...DEFAULT_BETA_FEATURES })
  useThreadsState.setState({ lastSpec: null, filter: 'all', searchQuery: '' })
  sectionCalls.renderCount = 0
  sectionCalls.onNavigateSpy.mockClear()
  await i18n.changeLanguage('en')
})

afterEach(() => {
  cleanup()
})

describe('ThreadsSidebar', () => {
  it('renders All, Chat, and Auto Quant pills by default and stacks Chat + Auto Quant sections', () => {
    render(<ThreadsSidebar />)

    const group = screen.getByRole('group', { name: 'Filter threads' })
    expect(within(group).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(group).getByRole('button', { name: 'Chat' }).getAttribute('aria-pressed')).toBe('false')
    expect(within(group).getByRole('button', { name: 'Auto Quant' }).getAttribute('aria-pressed')).toBe('false')
    expect(within(group).queryByRole('button', { name: 'Auto Prediction' })).toBeNull()

    expect(screen.getByTestId('threads-section-chat').getAttribute('data-placement')).toBe('navigation')
    expect(screen.getByTestId('threads-section-chat').getAttribute('data-allow-new')).toBe('false')
    expect(screen.getByTestId('threads-section-auto-quant').getAttribute('data-placement')).toBe('navigation')
    expect(screen.getByTestId('threads-section-auto-quant').getAttribute('data-allow-new')).toBe('false')
    expect(screen.queryByTestId('threads-section-prediction')).toBeNull()
  })

  it('narrows rendered sections when selecting a harness filter pill', () => {
    render(<ThreadsSidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Auto Quant' }))
    expect(useThreadsState.getState().filter).toBe('auto-quant')
    expect(screen.queryByTestId('threads-section-chat')).toBeNull()
    expect(screen.getByTestId('threads-section-auto-quant')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Chat' }))
    expect(useThreadsState.getState().filter).toBe('chat')
    expect(screen.getByTestId('threads-section-chat')).toBeTruthy()
    expect(screen.queryByTestId('threads-section-auto-quant')).toBeNull()
  })

  it('shows Auto Prediction only when Beta is enabled and falls back to All when Beta turns off', () => {
    useBetaFeatures.setState({ autoPrediction: true })
    render(<ThreadsSidebar />)

    const predictionBtn = screen.getByRole('button', { name: 'Auto Prediction' })
    expect(screen.getByTestId('threads-section-prediction')).toBeTruthy()

    fireEvent.click(predictionBtn)
    expect(useThreadsState.getState().filter).toBe('prediction')
    expect(screen.getByTestId('threads-section-prediction')).toBeTruthy()
    expect(screen.queryByTestId('threads-section-chat')).toBeNull()

    act(() => {
      useBetaFeatures.getState().setAutoPrediction(false)
    })

    expect(useThreadsState.getState().filter).toBe('all')
    expect(screen.queryByRole('button', { name: 'Auto Prediction' })).toBeNull()
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('threads-section-chat')).toBeTruthy()
    expect(screen.getByTestId('threads-section-auto-quant')).toBeTruthy()
    expect(screen.queryByTestId('threads-section-prediction')).toBeNull()
  })

  it('wires search input and clear button to useThreadsState and passes searchQuery + onNavigate down', async () => {
    const user = userEvent.setup()
    const onNavigate = vi.fn()
    render(<ThreadsSidebar onNavigate={onNavigate} />)

    const search = screen.getByRole('searchbox', { name: 'Search threads…' })
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()

    await user.type(search, 'macro')
    expect(useThreadsState.getState().searchQuery).toBe('macro')
    expect(screen.getByTestId('threads-section-chat').getAttribute('data-search-query')).toBe('macro')
    expect(screen.getByTestId('threads-section-auto-quant').getAttribute('data-search-query')).toBe('macro')

    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(useThreadsState.getState().searchQuery).toBe('')
    expect(screen.getByTestId('threads-section-chat').getAttribute('data-search-query')).toBe('')
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Navigate chat' }))
    expect(onNavigate).toHaveBeenCalledOnce()
  })
})
