import { fetchJson } from './client'
import type { AssetClass } from './market'

export interface ScriptSourceHealthError {
  method: string
  symbol?: string
  resolution?: string
  message: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  at: string
}

export interface ScriptSourceHealth {
  status: 'unknown' | 'healthy' | 'broken'
  consecutiveFailures: number
  lastOkAt?: string
  lastErrorAt?: string
  lastDurationMs?: number
  lastError?: ScriptSourceHealthError
}

export interface RegisteredScriptSource {
  id: string
  workspaceId: string
  entry: string
  displayName?: string
  runtime?: string
  timeoutMs?: number
  override?: boolean
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface AssetDatafeedBinding {
  assetKey: string
  assetClass: AssetClass
  symbol: string
  sourceId: string
  nativeSymbol: string
  updatedAt: string
}

export interface ResolvedAssetBindingView {
  binding: AssetDatafeedBinding
  barId: string
  source?: RegisteredScriptSource
  workspaceTag?: string
  workspaceMissing: boolean
  health?: ScriptSourceHealth
}

export interface ScriptSourceInventoryItem {
  source: RegisteredScriptSource
  workspaceTag?: string
  workspaceDir?: string
  workspaceMissing: boolean
  active: boolean
  health: ScriptSourceHealth
}

export const datafeedApi = {
  async listCustom(): Promise<{ sources: ScriptSourceInventoryItem[]; bindings: AssetDatafeedBinding[] }> {
    return fetchJson('/api/datafeed/custom')
  },

  async resolveBinding(assetClass: AssetClass, symbol: string): Promise<{ binding: ResolvedAssetBindingView | null }> {
    const qs = new URLSearchParams({ assetClass, symbol })
    return fetchJson(`/api/datafeed/bindings/resolve?${qs}`)
  },

  async bindAsset(input: {
    assetClass: AssetClass
    symbol: string
    sourceId: string
    nativeSymbol?: string
  }): Promise<{ ok: boolean; binding: AssetDatafeedBinding; barId: string }> {
    return fetchJson('/api/datafeed/bindings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  },

  async unbindAsset(assetClass: AssetClass, symbol: string): Promise<{ ok: boolean; removed: boolean }> {
    const qs = new URLSearchParams({ assetClass, symbol })
    return fetchJson(`/api/datafeed/bindings?${qs}`, { method: 'DELETE' })
  },

  async reload(): Promise<{ ok: boolean; activeCount: number; totalSources: number; totalBindings: number }> {
    return fetchJson('/api/datafeed/custom/reload', { method: 'POST' })
  },
}
