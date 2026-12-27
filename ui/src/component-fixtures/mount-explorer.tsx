import { Component, StrictMode, useEffect, useRef, type ErrorInfo, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { ToastProvider } from '../components/Toast'
import { TooltipProvider } from '../components/ui/tooltip'
import { useThemeStore } from '../theme/store'
import type { ComponentFixture, ComponentFixtureTheme } from './component-fixture'
import {
  listComponentFixtures,
  loadComponentFixture,
  type ComponentFixtureEntry,
} from './component-fixture-registry'

export interface FixtureSummary {
  id: string
  file: string
  width?: number
  height?: number
}

export interface OpenAliceFixtureHost {
  list: () => Promise<FixtureSummary[]>
  render: (id: string, theme: ComponentFixtureTheme) => Promise<{ width: number; height: number }>
}

function setFixtureState(state: 'loading' | 'ready' | 'error', errorMessage?: string): void {
  document.documentElement.dataset.fixtureState = state
  if (errorMessage) {
    document.documentElement.dataset.fixtureError = errorMessage
  } else {
    delete document.documentElement.dataset.fixtureError
  }
}

function applyFixtureTheme(theme: ComponentFixtureTheme): void {
  useThemeStore.getState().setTheme(theme === 'light' ? 'day' : 'night')
  const root = document.documentElement
  root.classList.toggle('dark', theme === 'dark')
  root.classList.toggle('light', theme === 'light')
  root.style.colorScheme = theme
}

class FixtureErrorBoundary extends Component<
  { children: ReactNode; onError: (msg: string) => void },
  { error: string | null }
> {
  state: { error: string | null } = { error: null }

  static getDerivedStateFromError(err: Error) {
    return { error: err.message || String(err) }
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onError(error.message || String(error))
  }

  render() {
    if (this.state.error) {
      return (
        <pre className="p-4 font-mono text-xs text-destructive whitespace-pre-wrap">
          {this.state.error}
        </pre>
      )
    }
    return this.props.children
  }
}

function FixtureFrame({
  fixture,
  onReady,
  onError,
}: {
  fixture: ComponentFixture
  onReady: (rect: { width: number; height: number }) => void
  onError: (msg: string) => void
}) {
  const frameRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        // Allow lightweight-charts canvas / ResizeObserver a frame to settle
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
        if (cancelled || !frameRef.current) return
        if (fixture.interact) {
          await fixture.interact(frameRef.current)
          await new Promise<void>((r) => requestAnimationFrame(() => r()))
        }
        if (cancelled || !frameRef.current) return
        const box = frameRef.current.getBoundingClientRect()
        onReady({
          width: Math.ceil(box.width || fixture.width || 1360),
          height: Math.ceil(box.height || fixture.height || 860),
        })
      } catch (err) {
        if (!cancelled) {
          onError(err instanceof Error ? err.message : String(err))
        }
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [fixture, onReady, onError])

  return (
    <div
      id="oa-fixture-frame"
      ref={frameRef}
      style={{
        width: fixture.width ? `${fixture.width}px` : '1360px',
        ...(fixture.height ? { height: `${fixture.height}px` } : {}),
      }}
      className="bg-background text-foreground flex flex-col overflow-hidden"
    >
      <FixtureErrorBoundary onError={onError}>
        <MemoryRouter initialEntries={['/market']}>
          <TooltipProvider delay={250} timeout={300}>
            <ToastProvider>
              {fixture.render()}
            </ToastProvider>
          </TooltipProvider>
        </MemoryRouter>
      </FixtureErrorBoundary>
    </div>
  )
}

function FixtureIndexView({
  entries,
  currentTheme,
}: {
  entries: ComponentFixtureEntry[]
  currentTheme: ComponentFixtureTheme
}) {
  const altTheme: ComponentFixtureTheme = currentTheme === 'dark' ? 'light' : 'dark'
  return (
    <div className="min-h-dvh bg-background p-6 text-foreground">
      <div className="mx-auto max-w-4xl space-y-4">
        <header className="flex items-baseline justify-between border-b border-border pb-3">
          <div>
            <h1 className="text-base font-semibold">OpenAlice Component Fixtures</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {entries.length} dev-only fixtures discovered via <code className="font-mono">*.fixture.tsx</code> (0 bytes in production builds)
            </p>
          </div>
          <a
            href={`/__fixtures?theme=${altTheme}`}
            className="rounded-md border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
          >
            Switch index to {altTheme}
          </a>
        </header>

        {entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No <code className="font-mono">*.fixture.tsx</code> files found under <code className="font-mono">ui/src/</code>.
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-lg border border-border bg-card">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs">
                <div className="min-w-0">
                  <a
                    href={`/__fixtures?id=${encodeURIComponent(entry.id)}&theme=${currentTheme}`}
                    className="font-mono font-medium text-foreground hover:text-primary hover:underline"
                  >
                    {entry.id}
                  </a>
                  {entry.fixture.title && (
                    <span className="ml-2 text-muted-foreground">— {entry.fixture.title}</span>
                  )}
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80">
                    {entry.file}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <a
                    href={`/__fixtures?id=${encodeURIComponent(entry.id)}&theme=dark`}
                    className="rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] hover:border-primary/50"
                  >
                    dark
                  </a>
                  <a
                    href={`/__fixtures?id=${encodeURIComponent(entry.id)}&theme=light`}
                    className="rounded border border-border bg-secondary px-2 py-0.5 font-mono text-[11px] hover:border-primary/50"
                  >
                    light
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export async function mountComponentFixtureExplorer(rootEl: HTMLElement): Promise<void> {
  let reactRoot: Root | null = null
  let activeCleanup: (() => void) | void = undefined

  const freshRoot = (): Root => {
    if (typeof activeCleanup === 'function') {
      try { activeCleanup() } catch { /* ignore */ }
      activeCleanup = undefined
    }
    reactRoot?.unmount()
    reactRoot = createRoot(rootEl)
    return reactRoot
  }

  const renderSingle = async (id: string, theme: ComponentFixtureTheme): Promise<{ width: number; height: number }> => {
    setFixtureState('loading')
    applyFixtureTheme(theme)
    const root = freshRoot()
    const entry = await loadComponentFixture(id)
    activeCleanup = entry.fixture.setup?.()

    return new Promise<{ width: number; height: number }>((resolveRect, rejectErr) => {
      root.render(
        <StrictMode>
          <FixtureFrame
            fixture={entry.fixture}
            onReady={(rect) => {
              setFixtureState('ready')
              resolveRect(rect)
            }}
            onError={(msg) => {
              setFixtureState('error', msg)
              rejectErr(new Error(msg))
            }}
          />
        </StrictMode>,
      )
    })
  }

  const host: OpenAliceFixtureHost = {
    list: async () =>
      (await listComponentFixtures()).map((e) => ({
        id: e.id,
        file: e.file,
        width: e.fixture.width,
        height: e.fixture.height,
      })),
    render: renderSingle,
  }

  Object.assign(window, { __openaliceFixtureHost: host })

  const params = new URLSearchParams(window.location.search)
  const theme: ComponentFixtureTheme = params.get('theme') === 'light' ? 'light' : 'dark'
  applyFixtureTheme(theme)

  const requestedId = params.get('id')
  if (requestedId) {
    await renderSingle(requestedId, theme).catch(() => undefined)
  } else if (params.has('worker')) {
    setFixtureState('ready')
  } else {
    const entries = await listComponentFixtures()
    freshRoot().render(<FixtureIndexView entries={entries} currentTheme={theme} />)
    setFixtureState('ready')
  }
}
