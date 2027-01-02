/**
 * Pure zero-I/O first-party CLI model catalogs shared between backend and
 * browser UI (`runtime-model-options.ts`). Must never import Node built-ins.
 */

import type { ModelSemantics } from './model-semantics.js'

export interface SuggestedRuntimeModel {
  readonly id: string
  readonly label: string
  readonly semantics?: ModelSemantics
}

/** First-party Antigravity CLI model suggestions (kept identical to `ui/src/lib/agy-models.ts`). */
export const AGY_FIRST_PARTY_MODELS: readonly SuggestedRuntimeModel[] = [
  { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro' },
  { id: 'gemini-3.7-flash-high', label: 'Gemini 3.7 Flash (High)' },
  { id: 'gemini-3.7-flash-medium', label: 'Gemini 3.7 Flash (Medium)' },
  { id: 'gemini-3.6-flash-high', label: 'Gemini 3.6 Flash (High)' },
  { id: 'gemini-3.6-flash-medium', label: 'Gemini 3.6 Flash (Medium)' },
  { id: 'gemini-3.5-flash-medium', label: 'Gemini 3.5 Flash (Medium)' },
  { id: 'gemini-3.1-pro-high', label: 'Gemini 3.1 Pro (High)' },
]

export const AGY_FIRST_PARTY_MODEL_IDS: readonly string[] =
  AGY_FIRST_PARTY_MODELS.map((m) => m.id)

/** First-party Cursor Agent CLI model suggestions (kept identical to `ui/src/lib/cursor-models.ts`). */
export const CURSOR_FIRST_PARTY_MODELS: readonly SuggestedRuntimeModel[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'composer-2.5-fast', label: 'Composer 2.5 Fast' },
  { id: 'composer-2.5', label: 'Composer 2.5' },
  { id: 'cursor-grok-4.6-high-fast', label: 'Cursor Grok 4.6 Fast' },
  { id: 'cursor-grok-4.6-high', label: 'Cursor Grok 4.6' },
  { id: 'cursor-grok-4.6-xhigh-fast', label: 'Cursor Grok 4.6 Extra High Fast' },
  { id: 'cursor-grok-4.6-xhigh', label: 'Cursor Grok 4.6 Extra High' },
  { id: 'cursor-grok-4.6-medium-fast', label: 'Cursor Grok 4.6 Medium Fast' },
  { id: 'cursor-grok-4.6-medium', label: 'Cursor Grok 4.6 Medium' },
  { id: 'cursor-grok-4.6-low-fast', label: 'Cursor Grok 4.6 Low Fast' },
  { id: 'cursor-grok-4.6-low', label: 'Cursor Grok 4.6 Low' },
  { id: 'cursor-grok-4.5-high-fast', label: 'Cursor Grok 4.5 Fast' },
  { id: 'cursor-grok-4.5-high', label: 'Cursor Grok 4.5' },
  { id: 'cursor-grok-4.5-medium-fast', label: 'Cursor Grok 4.5 Medium Fast' },
  { id: 'cursor-grok-4.5-medium', label: 'Cursor Grok 4.5 Medium' },
  { id: 'cursor-grok-4.5-low-fast', label: 'Cursor Grok 4.5 Low Fast' },
  { id: 'cursor-grok-4.5-low', label: 'Cursor Grok 4.5 Low' },
]

export const CURSOR_FIRST_PARTY_MODEL_IDS: readonly string[] =
  CURSOR_FIRST_PARTY_MODELS.map((m) => m.id)
