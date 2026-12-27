import type { ReactNode } from 'react'

export type ComponentFixtureTheme = 'dark' | 'light'

export interface ComponentFixture {
  readonly title?: string
  readonly render: () => ReactNode
  /** Runs before render (e.g. seed Zustand stores or install fetch stubs). May return a cleanup function. */
  readonly setup?: () => void | (() => void)
  /** Runs after first paint (e.g. open a popover or switch timeframe before capture). */
  readonly interact?: (frame: HTMLElement) => void | Promise<void>
  /** Frame width in CSS pixels (default 1360 for full-page surfaces, or custom component width). */
  readonly width?: number
  /** Optional explicit frame height in CSS pixels (useful for full-viewport terminal layouts). */
  readonly height?: number
}

export type ComponentFixtureModule = Record<string, unknown>

export function defineFixture(fixture: ComponentFixture): ComponentFixture {
  return fixture
}

export function isComponentFixture(value: unknown): value is ComponentFixture {
  return (
    typeof value === 'object'
    && value !== null
    && 'render' in value
    && typeof (value as { render?: unknown }).render === 'function'
  )
}
