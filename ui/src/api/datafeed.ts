import { fetchJson } from './client'
import type { AssetClass } from './market'

export interface ScriptSourceHealthError {
  method: string
  symbol?: string
  resolution?: string
  message: string
  stderr?: string
  exitCode?: number | null
  timedOut?: boolean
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
  displayName?: string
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

export type UnifiedDatafeedOrigin = 'builtin' | 'workspace' | 'uta'

export interface UnifiedDatafeedBindingSummary {
  assetKey: string
  assetClass: AssetClass
  symbol: string
  sourceId: string
  nativeSymbol: string
  displayName?: string
  barId: string
  updatedAt: string
  sourceOrigin: UnifiedDatafeedOrigin
  sourceDisplayName: string
  workspaceId?: string
  workspaceTag?: string
  workspaceMissing: boolean
  health: ScriptSourceHealth
}

export interface UnifiedDatafeedCatalogItem {
  id: string
  origin: UnifiedDatafeedOrigin
  kind: 'vendor' | 'custom' | 'uta'
  displayName: string
  description?: string
  enabled: boolean
  active: boolean
  overridden: boolean
  barCapability?: string
  supportedResolutions: string[]
  supportsOptions?: boolean
  defaultSampleSymbol?: string
  requiresApiKey?: string
  apiKeyConfigured?: boolean
  entry?: string
  runtime?: string
  workspaceId?: string
  workspaceTag?: string
  workspaceDir?: string
  workspaceMissing?: boolean
  health: ScriptSourceHealth
  boundAssets: UnifiedDatafeedBindingSummary[]
}

export interface UnifiedDatafeedCatalog {
  sources: UnifiedDatafeedCatalogItem[]
  bindings: UnifiedDatafeedBindingSummary[]
}

export interface VerifyCheckItem {
  name: string
  status: 'pass' | 'fail' | 'warn' | 'skip'
  detail: string
}

export interface VerifyScriptReport {
  passed: boolean
  entry: string
  symbol: string
  resolution: string
  runtime?: string
  durationMs: number
  barCount: number
  checks: VerifyCheckItem[]
  errors: string[]
  warnings: string[]
  stderr: string
}

export interface OptionContractQuote {
  contractSymbol: string
  barId?: string
  underlyingSymbol: string
  expiration: string
  expirationTimestamp?: number
  strike: number
  optionType: 'call' | 'put'
  contractSize: number
  currency?: string
  bid?: number | null
  ask?: number | null
  mark?: number | null
  last?: number | null
  volume?: number | null
  openInterest?: number | null
  impliedVolatility?: number | null
  inTheMoney?: boolean
  delta?: number | null
  gamma?: number | null
  theta?: number | null
  vega?: number | null
  rho?: number | null
}

export interface OptionChainSnapshot {
  sourceId: string
  underlyingSymbol: string
  underlyingPrice: number | null
  currency?: string
  expirations: string[]
  selectedExpiration: string | null
  contracts: OptionContractQuote[]
  asOf: string
}

export const datafeedApi = {
  async catalog(): Promise<UnifiedDatafeedCatalog> {
    return fetchJson('/api/datafeed/catalog')
  },

  async listCustom(): Promise<{ sources: ScriptSourceInventoryItem[]; bindings: AssetDatafeedBinding[] }> {
    return fetchJson('/api/datafeed/custom')
  },

  async toggleSource(id: string, enabled: boolean): Promise<{ ok: boolean; id: string; enabled: boolean }> {
    return fetchJson(`/api/datafeed/sources/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    })
  },

  async forkBuiltin(
    id: string,
    workspaceId: string,
    opts?: { entry?: string; force?: boolean },
  ): Promise<{ ok: boolean; source: RegisteredScriptSource; entry: string; absPath: string }> {
    return fetchJson(`/api/datafeed/sources/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, ...opts }),
    })
  },

  async restoreBuiltin(id: string): Promise<{ ok: boolean; id: string; restored: boolean; hadOverride: boolean }> {
    return fetchJson(`/api/datafeed/sources/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
    })
  },

  async verifySource(
    id: string,
    opts?: { symbol?: string; resolution?: string; countBack?: number },
  ): Promise<{ ok: boolean; report?: VerifyScriptReport; error?: string }> {
    return fetchJson(`/api/datafeed/sources/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    })
  },

  async unregisterSource(
    id: string,
    removeBindings = false,
  ): Promise<{ ok: boolean; id: string; removed: boolean; removedBindings: number }> {
    const qs = removeBindings ? '?removeBindings=true' : ''
    return fetchJson(`/api/datafeed/custom/sources/${encodeURIComponent(id)}${qs}`, {
      method: 'DELETE',
    })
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
    displayName?: string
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

  async optionChain(params: {
    symbol: string
    assetClass?: AssetClass
    sourceId?: string
    expiration?: string
  }): Promise<{ ok: boolean; chain?: OptionChainSnapshot; error?: string }> {
    const qs = new URLSearchParams({ symbol: params.symbol })
    if (params.assetClass) qs.set('assetClass', params.assetClass)
    if (params.sourceId) qs.set('sourceId', params.sourceId)
    if (params.expiration) qs.set('expiration', params.expiration)
    return fetchJson(`/api/datafeed/options?${qs}`)
  },
}
