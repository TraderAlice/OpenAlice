/**
 * Pure in-memory provider projection for `omp` (`oh-my-pi`).
 *
 * Replaces the disk-mutating `pi-config.ts` module: `omp` receives custom
 * OpenAlice Vault provider configurations exclusively through the in-memory
 * `OPENALICE_PI_SESSION_PROVIDER` environment variable consumed by
 * `src/workspaces/cli/bin/pi-session-provider.ts` (`--extension`).
 * Zero `.pi/` or `~/.pi/` files are ever read or written on disk.
 */

import { basename } from 'node:path'

import type { WorkspaceAiCred } from '../cli-adapter.js'

const OMP_PROVIDER_NAME_PREFIX = 'OpenAlice workspace provider'

function positiveNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function providerApi(cred: WorkspaceAiCred): string {
  if (cred.wireShape === 'anthropic') return 'anthropic-messages'
  if (cred.wireShape === 'google-generative-ai') return 'google-generative-ai'
  if (cred.wireShape === 'openai-responses') return 'openai-responses'
  return 'openai-completions'
}

export function buildOmpProvider(cwd: string, cred: WorkspaceAiCred): Record<string, unknown> {
  const provider: Record<string, unknown> = {
    name: `${OMP_PROVIDER_NAME_PREFIX} (${basename(cwd)})`,
    api: providerApi(cred),
  }
  if (cred.baseUrl) provider['baseUrl'] = cred.baseUrl
  if (cred.apiKey) {
    if (cred.wireShape === 'anthropic' && cred.authMode === 'bearer') {
      provider['headers'] = { Authorization: `Bearer ${cred.apiKey}` }
    } else {
      provider['apiKey'] = cred.apiKey
    }
  }
  if (cred.model) {
    const model: Record<string, unknown> = { id: cred.model }
    const contextWindow = positiveNumber(cred.contextWindow)
    if (contextWindow !== null) model['contextWindow'] = contextWindow
    if (typeof cred.reasoning === 'boolean') model['reasoning'] = cred.reasoning
    provider['models'] = [model]
  }
  return provider
}

/** Backwards-compatible alias kept for tests and `ompAdapter`. */
export const buildPiProvider = buildOmpProvider
