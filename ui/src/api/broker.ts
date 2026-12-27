import { fetchJson } from './client'
import type { BrokerPreset } from './types'

export type BrokerPluginRuntimeKind =
  | 'auto'
  | 'node'
  | 'bun'
  | 'tsx'
  | 'python'
  | 'uv'
  | 'binary'

export interface PluginDependencyStatus {
  requiresInstall: boolean
  installed: boolean
  packageManager?: 'bun' | 'npm' | 'pnpm' | 'uv' | 'pip'
  missingPackages: string[]
  installDir?: string
  reason?: string
}

export interface BrokerPluginCapabilities {
  supportedSecTypes: string[]
  supportedOrderTypes: string[]
  supportsFractional?: boolean
  supportsTpSl?: boolean
  supportsCashQty?: boolean
  supportsGtd?: boolean
  supportsOutsideRth?: boolean
  supportsCombo?: boolean
}

export interface BrokerPluginCatalogEntry {
  id: string
  origin: 'builtin' | 'custom' | 'forked'
  hasBuiltin: boolean
  displayName: string
  description: string
  version?: string
  workspaceId?: string
  workspaceTag?: string
  pluginDir: string
  entry: string
  runtime: BrokerPluginRuntimeKind
  enabled: boolean
  active: boolean
  status: 'active' | 'disabled' | 'needs-install' | 'broken'
  dependencyStatus: PluginDependencyStatus
  presets: BrokerPreset[]
  capabilities: BrokerPluginCapabilities
  error?: string
}

export interface VerifyBrokerPluginResult {
  ok: boolean
  pluginId: string
  displayName: string
  resolvedRuntime: string
  durationMs: number
  capabilities: BrokerPluginCapabilities
  presets: Array<{ id: string; label: string }>
  dependencyStatus: PluginDependencyStatus
  stderr?: string
}

export interface ForkBrokerPluginResponse {
  ok: boolean
  workspaceId: string
  workspaceDir: string
  targetEntry: string
  targetAbsPath: string
  verify: VerifyBrokerPluginResult
}

async function postJson<T>(url: string, body?: unknown, method: 'POST' | 'PATCH' | 'DELETE' = 'POST'): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body !== undefined
      ? {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const parsed = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((parsed as { error?: string }).error || `Request failed (${res.status})`)
  }
  return parsed as T
}

export const brokerApi = {
  async getCatalog(): Promise<{ plugins: BrokerPluginCatalogEntry[]; presets: BrokerPreset[] }> {
    return fetchJson('/api/broker/catalog')
  },

  async reload(): Promise<{ ok: boolean; plugins: BrokerPluginCatalogEntry[]; presets: BrokerPreset[] }> {
    return postJson('/api/broker/reload')
  },

  async verify(input: {
    pluginId?: string
    workspaceId?: string
    entry?: string
    runtime?: BrokerPluginRuntimeKind
  }): Promise<VerifyBrokerPluginResult> {
    return postJson('/api/broker/verify', input)
  },

  async install(id: string): Promise<{ ok: boolean; plugin: BrokerPluginCatalogEntry }> {
    return postJson(`/api/broker/plugins/${encodeURIComponent(id)}/install`)
  },

  async setEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; plugin: BrokerPluginCatalogEntry }> {
    return postJson(`/api/broker/plugins/${encodeURIComponent(id)}`, { enabled }, 'PATCH')
  },

  async fork(
    id: string,
    input: { workspaceId: string; targetDir?: string; overwrite?: boolean },
  ): Promise<ForkBrokerPluginResponse> {
    return postJson(`/api/broker/plugins/${encodeURIComponent(id)}/fork`, input)
  },

  async restore(id: string): Promise<{ ok: boolean; plugin: BrokerPluginCatalogEntry }> {
    return postJson(`/api/broker/plugins/${encodeURIComponent(id)}/restore`)
  },

  async unregister(id: string): Promise<{ ok: boolean; id: string }> {
    return postJson(`/api/broker/plugins/${encodeURIComponent(id)}`, undefined, 'DELETE')
  },
}
