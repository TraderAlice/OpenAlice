// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useShellNavigationHistory } from './useShellNavigationHistory'
import { useWorkspace } from '../tabs/store'
import { getFocusedTab } from '../tabs/types'

function resetStore() {
  useWorkspace.setState({
    tabs: {},
    tree: {
      kind: 'leaf',
      group: { id: 'g1', tabIds: [], activeTabId: null },
    },
    focusedGroupId: 'g1',
    selectedSidebar: null,
  })
}

beforeEach(resetStore)
afterEach(() => {
  cleanup()
  resetStore()
})

describe('useShellNavigationHistory', () => {
  it('tracks ViewSpec transitions and steps backward and forward without losing sidebar selection', async () => {
    act(() => {
      useWorkspace.getState().setSidebar('canvas')
      useWorkspace.getState().openOrFocus({ kind: 'canvas', params: {} })
    })

    const { result } = renderHook(() => useShellNavigationHistory(true))
    expect(result.current.canGoBack).toBe(false)
    expect(result.current.canGoForward).toBe(false)

    act(() => {
      useWorkspace.getState().setSidebar('market')
      useWorkspace.getState().openOrFocus({ kind: 'market-list', params: {} })
    })
    expect(result.current.canGoBack).toBe(true)
    expect(result.current.canGoForward).toBe(false)

    act(() => {
      useWorkspace.getState().setSidebar('issue')
      useWorkspace.getState().openOrFocus({ kind: 'issue', params: {} })
    })
    expect(getFocusedTab(useWorkspace.getState())?.spec.kind).toBe('issue')

    await act(async () => {
      result.current.goBack()
      await Promise.resolve()
    })
    expect(getFocusedTab(useWorkspace.getState())?.spec.kind).toBe('market-list')
    expect(useWorkspace.getState().selectedSidebar).toBe('market')
    expect(result.current.canGoBack).toBe(true)
    expect(result.current.canGoForward).toBe(true)

    await act(async () => {
      result.current.goBack()
      await Promise.resolve()
    })
    expect(getFocusedTab(useWorkspace.getState())?.spec.kind).toBe('canvas')
    expect(useWorkspace.getState().selectedSidebar).toBe('canvas')
    expect(result.current.canGoBack).toBe(false)
    expect(result.current.canGoForward).toBe(true)

    await act(async () => {
      result.current.goForward()
      await Promise.resolve()
    })
    expect(getFocusedTab(useWorkspace.getState())?.spec.kind).toBe('market-list')
    expect(useWorkspace.getState().selectedSidebar).toBe('market')

    // Branching to a new route truncates forward history
    act(() => {
      useWorkspace.getState().setSidebar('inbox')
      useWorkspace.getState().openOrFocus({ kind: 'inbox', params: {} })
    })
    expect(result.current.canGoBack).toBe(true)
    expect(result.current.canGoForward).toBe(false)
  })
})
