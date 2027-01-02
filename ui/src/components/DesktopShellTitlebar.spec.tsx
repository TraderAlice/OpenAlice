// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { i18n } from '../i18n'
import { DesktopShellTitlebar } from './DesktopShellTitlebar'

afterEach(() => {
  cleanup()
  delete (window as unknown as Record<string, unknown>).openAlice
})

describe('DesktopShellTitlebar', () => {
  it('renders 36px Orca shell controls, shows wordmark only when rail is expanded, and collapses macOS traffic-light spacer in fullscreen', async () => {
    await i18n.changeLanguage('en')
    let onFsChange: ((fs: boolean) => void) | undefined
    Object.defineProperty(window, 'openAlice', {
      configurable: true,
      value: {
        windowChrome: {
          platform: 'darwin',
          onFullScreenChange: (cb: (fs: boolean) => void) => {
            onFsChange = cb
            return () => { onFsChange = undefined }
          },
        },
      },
    })

    const onToggleRail = vi.fn()
    const onGoBack = vi.fn()
    const onGoForward = vi.fn()

    const { rerender } = render(
      <DesktopShellTitlebar
        macDesktop
        railCollapsed={false}
        onToggleRail={onToggleRail}
        canGoBack
        canGoForward={false}
        onGoBack={onGoBack}
        onGoForward={onGoForward}
      />,
    )

    expect(screen.getByTestId('mac-traffic-lights-spacer')).toBeTruthy()
    expect(screen.getByTestId('shell-titlebar-app-name').textContent).toBe('OpenAlice')

    const toggleBtn = screen.getByRole('button', { name: 'Collapse activity bar' })
    const backBtn = screen.getByRole('button', { name: 'Go back' }) as HTMLButtonElement
    const forwardBtn = screen.getByRole('button', { name: 'Go forward' }) as HTMLButtonElement
    const wordmark = screen.getByTestId('shell-titlebar-app-name')
    expect(backBtn.disabled).toBe(false)
    expect(forwardBtn.disabled).toBe(true)
    // History controls precede the conditional wordmark so toggling the sidebar never shifts Back/Forward
    expect(toggleBtn.compareDocumentPosition(backBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(forwardBtn.compareDocumentPosition(wordmark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(backBtn)
    expect(onGoBack).toHaveBeenCalledOnce()

    // Collapse rail -> wordmark hides to keep titlebar compact
    rerender(
      <DesktopShellTitlebar
        macDesktop
        railCollapsed
        onToggleRail={onToggleRail}
        canGoBack
        canGoForward
        onGoBack={onGoBack}
        onGoForward={onGoForward}
      />,
    )
    expect(screen.queryByTestId('shell-titlebar-app-name')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Expand activity bar' }))
    expect(onToggleRail).toHaveBeenCalledOnce()

    // Entering macOS fullscreen hides the 72px traffic-light spacer
    act(() => {
      onFsChange?.(true)
    })
    expect(screen.queryByTestId('mac-traffic-lights-spacer')).toBeNull()
  })
})
