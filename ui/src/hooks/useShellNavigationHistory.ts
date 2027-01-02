import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspace } from '../tabs/store'
import {
  getFocusedTab,
  specEquals,
  type ActivitySection,
  type ViewSpec,
} from '../tabs/types'

interface ShellHistoryEntry {
  readonly spec: ViewSpec
  readonly selectedSidebar: ActivitySection | null
}

interface ShellHistoryState {
  readonly entries: readonly ShellHistoryEntry[]
  readonly index: number
}

const MAX_HISTORY_ENTRIES = 50

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/**
 * In-memory navigation history for the desktop shell titlebar (Back / Forward).
 *
 * UrlSync intentionally uses `window.history.replaceState` so tab focus changes
 * do not flood browser history; this hook tracks actual focused ViewSpec
 * transitions directly without mutating the persisted workspace store schema.
 */
export function useShellNavigationHistory(enabled = true) {
  const focusedSpec = useWorkspace((state) => getFocusedTab(state)?.spec)
  const selectedSidebar = useWorkspace((state) => state.selectedSidebar)
  const openOrFocus = useWorkspace((state) => state.openOrFocus)
  const setSidebar = useWorkspace((state) => state.setSidebar)

  const [history, setHistory] = useState<ShellHistoryState>(() =>
    focusedSpec
      ? { entries: [{ spec: focusedSpec, selectedSidebar }], index: 0 }
      : { entries: [], index: -1 },
  )
  const steppingSpecRef = useRef<ViewSpec | null>(null)

  useEffect(() => {
    if (!focusedSpec) return
    setHistory((prev) => {
      if (
        steppingSpecRef.current !== null &&
        specEquals(steppingSpecRef.current, focusedSpec)
      ) {
        steppingSpecRef.current = null
        return prev
      }
      steppingSpecRef.current = null

      const current = prev.entries[prev.index]
      if (current && specEquals(current.spec, focusedSpec)) {
        if (current.selectedSidebar === selectedSidebar) return prev
        const updated = prev.entries.slice()
        updated[prev.index] = { spec: focusedSpec, selectedSidebar }
        return { entries: updated, index: prev.index }
      }

      const nextEntries = [
        ...prev.entries.slice(0, prev.index + 1),
        { spec: focusedSpec, selectedSidebar },
      ]
      const trimmed =
        nextEntries.length > MAX_HISTORY_ENTRIES
          ? nextEntries.slice(nextEntries.length - MAX_HISTORY_ENTRIES)
          : nextEntries
      return {
        entries: trimmed,
        index: trimmed.length - 1,
      }
    })
  }, [focusedSpec, selectedSidebar])

  const canGoBack = history.index > 0
  const canGoForward =
    history.index >= 0 && history.index < history.entries.length - 1

  const goBack = useCallback(() => {
    setHistory((prev) => {
      if (prev.index <= 0) return prev
      const nextIndex = prev.index - 1
      const target = prev.entries[nextIndex]
      if (!target) return prev
      steppingSpecRef.current = target.spec
      queueMicrotask(() => {
        setSidebar(target.selectedSidebar)
        openOrFocus(target.spec)
      })
      return { ...prev, index: nextIndex }
    })
  }, [openOrFocus, setSidebar])

  const goForward = useCallback(() => {
    setHistory((prev) => {
      if (prev.index < 0 || prev.index >= prev.entries.length - 1) return prev
      const nextIndex = prev.index + 1
      const target = prev.entries[nextIndex]
      if (!target) return prev
      steppingSpecRef.current = target.spec
      queueMicrotask(() => {
        setSidebar(target.selectedSidebar)
        openOrFocus(target.spec)
      })
      return { ...prev, index: nextIndex }
    })
  }, [openOrFocus, setSidebar])

  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return
      const isMacBracketBack =
        event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.key === '['
      const isMacBracketForward =
        event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.key === ']'
      const isAltBack =
        event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === 'ArrowLeft'
      const isAltForward =
        event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === 'ArrowRight'
      if (isMacBracketBack || isAltBack) {
        if (!canGoBack) return
        event.preventDefault()
        goBack()
      } else if (isMacBracketForward || isAltForward) {
        if (!canGoForward) return
        event.preventDefault()
        goForward()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canGoBack, canGoForward, enabled, goBack, goForward])

  return {
    canGoBack,
    canGoForward,
    goBack,
    goForward,
  }
}
