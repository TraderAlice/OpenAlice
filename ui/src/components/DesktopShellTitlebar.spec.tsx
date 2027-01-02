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

  it('surfaces a non-intrusive 1s hot-reload pill when a verified hot bundle is staged and preserves focus with aria-disabled while applying', async () => {
    await i18n.changeLanguage('en')
    let pushHotStatus: ((status: Record<string, unknown>) => void) | undefined
    let resolveApply: ((status: Record<string, unknown>) => void) | undefined
    const applyMock = vi.fn(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          resolveApply = resolve
        }),
    )

    Object.defineProperty(window, 'openAlice', {
      configurable: true,
      value: {
        windowChrome: { platform: 'darwin' },
        hotBundle: {
          getStatus: async () => ({
            phase: 'ready',
            shellVersion: '0.95.0',
            shellApiVersion: 1,
            runningVersion: '0.95.0',
            activeBundleVersion: null,
            stagedVersion: '0.96.2',
          }),
          check: vi.fn(),
          apply: applyMock,
          onStatus: (cb: (status: Record<string, unknown>) => void) => {
            pushHotStatus = cb
            return () => {
              pushHotStatus = undefined
            }
          },
        },
      },
    })

    render(
      <DesktopShellTitlebar
        macDesktop
        railCollapsed={false}
        onToggleRail={vi.fn()}
        canGoBack={false}
        canGoForward={false}
        onGoBack={vi.fn()}
        onGoForward={vi.fn()}
      />,
    )

    const pill = (await screen.findByTestId('hot-bundle-ready-pill')) as HTMLButtonElement
    expect(pill.textContent).toContain('v0.96.2 ready · Reload')
    expect(pill.disabled).toBe(false)

    fireEvent.click(pill)
    expect(applyMock).toHaveBeenCalledOnce()
    expect(pill.getAttribute('aria-disabled')).toBe('true')
    expect(pill.disabled).toBe(false)
    expect(pill.textContent).toContain('Reloading v0.96.2…')

    // Duplicate clicks while applying are ignored in JS
    fireEvent.click(pill)
    expect(applyMock).toHaveBeenCalledOnce()

    await act(async () => {
      const doneStatus = {
        phase: 'current',
        shellVersion: '0.95.0',
        shellApiVersion: 1,
        runningVersion: '0.96.2',
        activeBundleVersion: '0.96.2',
        stagedVersion: null,
      }
      pushHotStatus?.(doneStatus)
      resolveApply?.(doneStatus)
    })

    expect(screen.queryByTestId('hot-bundle-ready-pill')).toBeNull()
  })
})
