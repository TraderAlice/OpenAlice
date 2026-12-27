/**
 * ScriptBrokerManager — orchestrates official built-in broker plugins (`default/brokers/`)
 * alongside custom & forked Workspace broker plugins (`$OPENALICE_HOME/data/brokers.json`).
 *
 * Responsibilities:
 * - Discovers official plugins (`default/brokers/<id>/index.ts` or `default/brokers/<id>.ts`)
 *   and merges Workspace custom/forked plugins.
 * - Dynamically aggregates `BrokerPreset` definitions (official + custom plugin presets)
 *   so new plugins appear immediately in `CreateUTADialog` and `deriveUtaId`.
 * - Tracks local dependency readiness (`requiresInstall`, `installed`, `missingPackages`)
 *   and exposes `installPlugin(pluginId)` for on-demand local `npm`/`bun`/`uv` installation.
 * - Provides `fork`, `restore`, `verify`, `register`, `unregister`, `reload`, and
 *   `createBroker(utaConfig)` (returning `MockBroker` for `mock` or `PluginBroker` for plugins).
 */

import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { z } from 'zod'
import {
  BUILTIN_BROKER_PRESETS,
  BROKER_PRESET_CATALOG,
  getBrokerPreset as getStaticBrokerPreset,
  type AccountCapabilities,
  type SerializedBrokerPreset,
  type BrokerPresetDef,
  type IBroker,
} from '@traderalice/uta-protocol'
import type { UTAConfig } from '@/core/config.js'
import { MockBroker } from '../brokers/mock/MockBroker.js'
import type { FxService } from '../fx-service.js'
import {
  checkPluginDependencies,
  installPluginDependencies,
  syncBuiltinPluginToStage,
  type PluginDependencyStatus,
} from './plugin-deps.js'
import { PluginBroker } from './plugin-broker.js'
import {
  DEFAULT_PLUGIN_IDLE_TIMEOUT_MS,
  DEFAULT_PLUGIN_TIMEOUT_MS,
  VALID_PLUGIN_ID_RE,
  type BrokerPluginDescribeResult,
  type BrokerPluginPresetManifest,
  type BrokerPluginRuntimeKind,
} from './plugin-protocol.js'
import { BrokerPluginSessionPool, runBrokerPluginOneShot } from './plugin-runner.js'
import {
  normalizeAndValidateEntryPath,
  resolveEntryAbsPath,
  ScriptBrokerStore,
  type RegisteredBrokerPlugin,
} from './plugin-store.js'

export type BrokerPreset = SerializedBrokerPreset

export interface WorkspaceRef {
  id: string
  dir: string
  tag?: string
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
  capabilities: AccountCapabilities
  error?: string
}

export interface VerifyBrokerPluginResult {
  ok: boolean
  pluginId: string
  displayName: string
  resolvedRuntime: string
  durationMs: number
  capabilities: AccountCapabilities
  presets: BrokerPluginPresetManifest[]
  dependencyStatus: PluginDependencyStatus
  stderr?: string
}

export interface ForkBrokerPluginResult {
  plugin: RegisteredBrokerPlugin
  workspaceId: string
  workspaceDir: string
  targetEntry: string
  targetAbsPath: string
  verify: VerifyBrokerPluginResult
}

export interface ScriptBrokerManagerOptions {
  /** `$OPENALICE_HOME/data/brokers.json` */
  filePath: string
  /** `default/brokers` */
  builtinDir: string
  /** `$OPENALICE_HOME/data/uta-brokers` (writable local stage for on-demand npm/uv deps) */
  stageRootDir: string
  /** `$OPENALICE_HOME/data/cache/uta-brokers` */
  cacheRootDir: string
  resolveWorkspace: (workspaceId: string) => WorkspaceRef | null
  /** Optional dependency installer override for deterministic testing. */
  installDependencies?: typeof installPluginDependencies
}

interface ResolvedPluginRuntimeEntry {
  id: string
  origin: 'builtin' | 'custom' | 'forked'
  hasBuiltin: boolean
  sourceDir: string
  stagedDir?: string
  entry: string
  workspaceId?: string
  workspaceTag?: string
  runtime: BrokerPluginRuntimeKind
  timeoutMs: number
  idleTimeoutMs: number
  enabled: boolean
  describe?: BrokerPluginDescribeResult
  dependencyStatus: PluginDependencyStatus
  error?: string
}

const SCRIPT_FILE_EXTS = new Set(['.ts', '.mts', '.js', '.mjs', '.py'])

function manifestPresetToWire(manifest: BrokerPluginPresetManifest, pluginId: string): BrokerPreset {
  return {
    id: manifest.id,
    label: manifest.label,
    description: manifest.description,
    category: manifest.category,
    ...(manifest.hint ? { hint: manifest.hint } : {}),
    defaultName: manifest.defaultName,
    badge: manifest.badge,
    badgeColor: manifest.badgeColor,
    engine: pluginId as BrokerPreset['engine'],
    guardCategory: manifest.guardCategory,
    ...(manifest.modes ? { modes: manifest.modes } : {}),
    subtitleFields: manifest.subtitleFields,
    ...(manifest.writeOnlyFields ? { writeOnlyFields: manifest.writeOnlyFields } : {}),
    fingerprintFields: manifest.fingerprintFields,
    schema: manifest.schema,
  } as SerializedBrokerPreset
}

function manifestPresetToDef(manifest: BrokerPluginPresetManifest, pluginId: string): BrokerPresetDef {
  const paperSet = new Set((manifest.paperModes ?? ['paper', 'demo', 'testnet']).map((m) => m.toLowerCase()))
  return {
    id: manifest.id,
    label: manifest.label,
    description: manifest.description,
    category: manifest.category,
    ...(manifest.hint ? { hint: manifest.hint } : {}),
    defaultName: manifest.defaultName,
    badge: manifest.badge,
    badgeColor: manifest.badgeColor,
    engine: pluginId as BrokerPresetDef['engine'],
    guardCategory: manifest.guardCategory,
    ...(manifest.modes ? { modes: manifest.modes } : {}),
    zodSchema: z.record(z.string(), z.unknown()),
    subtitleFields: manifest.subtitleFields,
    ...(manifest.writeOnlyFields ? { writeOnlyFields: manifest.writeOnlyFields } : {}),
    fingerprintFields: manifest.fingerprintFields,
    toEngineConfig: (data) => ({
      ...(manifest.engineDefaults ?? {}),
      ...data,
    }),
    isPaper: (data) => {
      if (data['sandbox'] === true || data['demoTrading'] === true || data['paper'] === true) return true
      const mode = String(data['mode'] ?? '').toLowerCase()
      return paperSet.has(mode)
    },
  }
}

export class ScriptBrokerManager {
  readonly store: ScriptBrokerStore
  readonly pool = new BrokerPluginSessionPool()
  private entries = new Map<string, ResolvedPluginRuntimeEntry>()
  private presetMap = new Map<string, { pluginId: string; def: BrokerPresetDef; wire: BrokerPreset }>()
  private builtinLocations = new Map<string, { dir: string; entry: string; isDirectory: boolean }>()
  private inFlightInstalls = new Map<string, Promise<BrokerPluginCatalogEntry>>()

  constructor(private readonly opts: ScriptBrokerManagerOptions) {
    this.store = new ScriptBrokerStore(opts.filePath)
    this.rebuildFallbackStaticPresets()
  }

  private rebuildFallbackStaticPresets(): void {
    this.presetMap.clear()
    for (const def of BROKER_PRESET_CATALOG) {
      const wire = BUILTIN_BROKER_PRESETS.find((p) => p.id === def.id)
      if (wire) {
        this.presetMap.set(def.id, { pluginId: def.engine, def, wire })
      }
    }
  }

  private async discoverBuiltins(): Promise<Map<string, { dir: string; entry: string; isDirectory: boolean }>> {
    const out = new Map<string, { dir: string; entry: string; isDirectory: boolean }>()
    if (!existsSync(this.opts.builtinDir)) return out
    const items = await readdir(this.opts.builtinDir, { withFileTypes: true })
    for (const item of items) {
      if (item.name.startsWith('_') || item.name.startsWith('.')) continue
      if (item.isDirectory()) {
        const id = item.name
        if (!VALID_PLUGIN_ID_RE.test(id)) continue
        const dir = resolve(this.opts.builtinDir, item.name)
        const candidate = ['index.ts', 'index.mjs', 'index.js', 'main.py'].find((f) => existsSync(join(dir, f)))
        if (candidate) {
          out.set(id, { dir, entry: candidate, isDirectory: true })
        }
      } else if (item.isFile()) {
        const ext = extname(item.name).toLowerCase()
        if (!SCRIPT_FILE_EXTS.has(ext) || item.name.endsWith('.d.ts') || item.name.endsWith('.spec.ts')) continue
        const id = basename(item.name, ext)
        if (!VALID_PLUGIN_ID_RE.test(id)) continue
        out.set(id, { dir: this.opts.builtinDir, entry: item.name, isDirectory: false })
      }
    }
    return out
  }

  private async probeDescribe(
    pluginDir: string,
    entry: string,
    pluginId: string,
    runtime: BrokerPluginRuntimeKind = 'auto',
    timeoutMs = 15_000,
  ): Promise<{ describe: BrokerPluginDescribeResult; durationMs: number; resolvedRuntime: string; stderr: string }> {
    // Fast-path: check optional static `plugin.json` manifest if present, else execute `describe`.
    const manifestJsonPath = join(pluginDir, 'plugin.json')
    if (existsSync(manifestJsonPath) && entry.startsWith('index.')) {
      try {
        const raw = JSON.parse(await readFile(manifestJsonPath, 'utf8')) as BrokerPluginDescribeResult
        if (raw && typeof raw === 'object' && Array.isArray(raw.presets) && raw.capabilities) {
          return { describe: raw, durationMs: 0, resolvedRuntime: 'manifest', stderr: '' }
        }
      } catch {
        // fall back to running `describe`
      }
    }

    const cacheDir = resolve(this.opts.cacheRootDir, pluginId)
    await mkdir(cacheDir, { recursive: true })
    const res = await runBrokerPluginOneShot({
      pluginDir,
      entry,
      cacheDir,
      method: 'describe',
      runtime,
      timeoutMs,
    })
    const data = res.data as BrokerPluginDescribeResult
    if (!data || typeof data !== 'object' || !data.capabilities) {
      throw new Error(`Plugin "${pluginId}" describe() did not return { id, displayName, capabilities, presets }`)
    }
    return {
      describe: {
        ...data,
        id: pluginId,
        displayName: data.displayName || pluginId,
        presets: Array.isArray(data.presets) ? data.presets : [],
      },
      durationMs: res.durationMs,
      resolvedRuntime: res.resolvedRuntime,
      stderr: res.stderr,
    }
  }

  async reload(): Promise<void> {
    await this.store.load()
    await this.pool.closeAll()
    this.builtinLocations = await this.discoverBuiltins()
    const customList = this.store.listPlugins()
    const customById = new Map(customList.map((p) => [p.id, p]))

    const allIds = new Set<string>([
      ...this.builtinLocations.keys(),
      ...customById.keys(),
    ])

    const nextEntries = new Map<string, ResolvedPluginRuntimeEntry>()
    this.rebuildFallbackStaticPresets()

    for (const id of Array.from(allIds).sort()) {
      const builtin = this.builtinLocations.get(id)
      const custom = customById.get(id)
      const hasBuiltin = Boolean(builtin)

      if (custom) {
        const origin: 'custom' | 'forked' = hasBuiltin ? 'forked' : 'custom'
        const ws = this.opts.resolveWorkspace(custom.workspaceId)
        if (!ws) {
          nextEntries.set(id, {
            id,
            origin,
            hasBuiltin,
            sourceDir: '',
            entry: custom.entry,
            workspaceId: custom.workspaceId,
            runtime: custom.runtime ?? 'auto',
            timeoutMs: custom.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS,
            idleTimeoutMs: custom.idleTimeoutMs ?? DEFAULT_PLUGIN_IDLE_TIMEOUT_MS,
            enabled: custom.enabled,
            dependencyStatus: { requiresInstall: false, installed: false, missingPackages: [], reason: `Workspace "${custom.workspaceId}" not ready` },
            error: `Workspace "${custom.workspaceId}" not found or not yet initialized`,
          })
          continue
        }

        const depDir = dirname(resolveEntryAbsPath(ws.dir, custom.entry))
        const depStatus = await checkPluginDependencies(depDir)
        let describe: BrokerPluginDescribeResult | undefined
        let error: string | undefined
        try {
          const probed = await this.probeDescribe(ws.dir, custom.entry, id, custom.runtime ?? 'auto')
          describe = probed.describe
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }

        nextEntries.set(id, {
          id,
          origin,
          hasBuiltin,
          sourceDir: ws.dir,
          entry: custom.entry,
          workspaceId: ws.id,
          workspaceTag: ws.tag,
          runtime: custom.runtime ?? 'auto',
          timeoutMs: custom.timeoutMs ?? DEFAULT_PLUGIN_TIMEOUT_MS,
          idleTimeoutMs: custom.idleTimeoutMs ?? describe?.idleTimeoutMs ?? DEFAULT_PLUGIN_IDLE_TIMEOUT_MS,
          enabled: custom.enabled,
          describe,
          dependencyStatus: depStatus,
          ...(error ? { error } : {}),
        })
        continue
      }

      if (builtin) {
        const override = this.store.getBuiltinOverride(id)
        const enabled = override?.enabled ?? true
        const stagedDir = builtin.isDirectory ? resolve(this.opts.stageRootDir, id) : undefined
        const depStatus = builtin.isDirectory
          ? await checkPluginDependencies(builtin.dir, stagedDir)
          : { requiresInstall: false, installed: true, missingPackages: [] }

        let describe: BrokerPluginDescribeResult | undefined
        let error: string | undefined
        try {
          const probed = await this.probeDescribe(builtin.dir, builtin.entry, id, 'auto')
          describe = probed.describe
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }

        nextEntries.set(id, {
          id,
          origin: 'builtin',
          hasBuiltin: true,
          sourceDir: builtin.dir,
          ...(stagedDir ? { stagedDir } : {}),
          entry: builtin.entry,
          runtime: 'auto',
          timeoutMs: DEFAULT_PLUGIN_TIMEOUT_MS,
          idleTimeoutMs: describe?.idleTimeoutMs ?? DEFAULT_PLUGIN_IDLE_TIMEOUT_MS,
          enabled,
          describe,
          dependencyStatus: depStatus,
          ...(error ? { error } : {}),
        })
      }
    }

    this.entries = nextEntries

    // Merge dynamic presets declared by plugins (preserving static Zod schemas for known built-in preset ids when un-overridden)
    for (const entry of this.entries.values()) {
      if (!entry.describe) continue
      for (const manifest of entry.describe.presets) {
        const existingStatic = BROKER_PRESET_CATALOG.find((p) => p.id === manifest.id)
        if (existingStatic && entry.origin === 'builtin') {
          const existingWire = BUILTIN_BROKER_PRESETS.find((p) => p.id === manifest.id)!
          this.presetMap.set(manifest.id, {
            pluginId: entry.id,
            def: { ...existingStatic, engine: entry.id as BrokerPresetDef['engine'] },
            wire: { ...existingWire, engine: entry.id as BrokerPreset['engine'] },
          })
        } else {
          this.presetMap.set(manifest.id, {
            pluginId: entry.id,
            def: manifestPresetToDef(manifest, entry.id),
            wire: manifestPresetToWire(manifest, entry.id),
          })
        }
      }
    }
  }

  // ==================== Preset & Readiness Queries ====================

  listPresets(): BrokerPreset[] {
    const out: BrokerPreset[] = []
    for (const { pluginId, wire } of this.presetMap.values()) {
      if (pluginId === 'mock') {
        out.push(wire)
        continue
      }
      const plugin = this.entries.get(pluginId)
      if (plugin && !plugin.enabled) continue
      out.push(wire)
    }
    return out
  }

  resolvePreset(presetId: string): { pluginId: string; def: BrokerPresetDef; wire: BrokerPreset } {
    const hit = this.presetMap.get(presetId)
    if (hit) return hit
    // Fallback to static catalog
    const staticDef = getStaticBrokerPreset(presetId)
    const staticWire = BUILTIN_BROKER_PRESETS.find((p) => p.id === presetId)!
    return { pluginId: staticDef.engine, def: staticDef, wire: staticWire }
  }

  listCatalog(): BrokerPluginCatalogEntry[] {
    const out: BrokerPluginCatalogEntry[] = []
    for (const entry of this.entries.values()) {
      const presets = Array.from(this.presetMap.values())
        .filter((p) => p.pluginId === entry.id)
        .map((p) => p.wire)
      const needsInstall = entry.dependencyStatus.requiresInstall && !entry.dependencyStatus.installed
      const status: BrokerPluginCatalogEntry['status'] = !entry.enabled
        ? 'disabled'
        : entry.error
          ? 'broken'
          : needsInstall
            ? 'needs-install'
            : 'active'

      out.push({
        id: entry.id,
        origin: entry.origin,
        hasBuiltin: entry.hasBuiltin,
        displayName: entry.describe?.displayName ?? entry.id,
        description: entry.describe?.description ?? '',
        ...(entry.describe?.version ? { version: entry.describe.version } : {}),
        ...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {}),
        ...(entry.workspaceTag ? { workspaceTag: entry.workspaceTag } : {}),
        pluginDir: entry.stagedDir && existsSync(entry.stagedDir) ? entry.stagedDir : entry.sourceDir,
        entry: entry.entry,
        runtime: entry.runtime,
        enabled: entry.enabled,
        active: status === 'active',
        status,
        dependencyStatus: entry.dependencyStatus,
        presets,
        capabilities: entry.describe?.capabilities ?? { supportedSecTypes: [], supportedOrderTypes: [] },
        ...(entry.error ? { error: entry.error } : {}),
      })
    }
    return out
  }

  getPluginStatus(pluginId: string): BrokerPluginCatalogEntry | null {
    if (pluginId === 'mock') {
      return {
        id: 'mock',
        origin: 'builtin',
        hasBuiltin: true,
        displayName: 'Mock Simulator',
        description: 'Built-in in-memory simulator for testing.',
        pluginDir: 'builtin:mock',
        entry: 'MockBroker',
        runtime: 'auto',
        enabled: true,
        active: true,
        status: 'active',
        dependencyStatus: { requiresInstall: false, installed: true, missingPackages: [] },
        presets: BUILTIN_BROKER_PRESETS.filter((p) => p.engine === 'mock'),
        capabilities: { supportedSecTypes: ['STK', 'CRYPTO', 'FUT', 'OPT'], supportedOrderTypes: ['MKT', 'LMT', 'STP', 'STP LMT'] },
      }
    }
    return this.listCatalog().find((p) => p.id === pluginId) ?? null
  }

  // ==================== Broker Construction ====================

  async createBroker(config: UTAConfig, services?: { fxService?: FxService }): Promise<IBroker> {
    const { pluginId, def } = this.resolvePreset(config.presetId)
    const presetData = def.zodSchema.parse(config.presetConfig) as Record<string, unknown>
    const engineConfig = def.toEngineConfig(presetData)

    if (pluginId === 'mock') {
      return Object.assign(
        MockBroker.fromConfig({
          id: config.id,
          label: config.label,
          brokerConfig: engineConfig,
        }),
        { brokerEngine: 'mock' },
      )
    }

    const entry = this.entries.get(pluginId)
    if (!entry) {
      throw new Error(`Broker plugin "${pluginId}" (required by preset "${config.presetId}") is not registered.`)
    }
    if (!entry.enabled) {
      throw new Error(`Broker plugin "${pluginId}" is currently disabled.`)
    }
    if (entry.error) {
      throw new Error(`Broker plugin "${pluginId}" failed to load: ${entry.error}`)
    }

    const cacheDir = resolve(this.opts.cacheRootDir, config.id)
    await mkdir(cacheDir, { recursive: true })

    const broker = new PluginBroker({
      id: config.id,
      label: config.label ?? config.id,
      pluginId,
      presetId: config.presetId,
      pluginDir: entry.sourceDir,
      entry: entry.entry,
      cacheDir,
      runtime: entry.runtime,
      timeoutMs: entry.timeoutMs,
      idleTimeoutMs: entry.idleTimeoutMs,
      capabilities: entry.describe?.capabilities ?? { supportedSecTypes: [], supportedOrderTypes: [] },
      defaultAssetClass: entry.describe?.defaultAssetClass,
      brokerConfig: { ...engineConfig, keyless: config.keyless ?? false },
      keyless: config.keyless ?? false,
      pool: this.pool,
      beforeInvoke: async () => {
        const current = this.entries.get(pluginId) ?? entry
        const depStatus = await checkPluginDependencies(current.sourceDir, current.stagedDir)
        current.dependencyStatus = depStatus
        if (depStatus.requiresInstall && !depStatus.installed) {
          throw new Error(
            `Broker plugin "${pluginId}" requires local dependencies (${depStatus.missingPackages.join(', ')}). ` +
            `Install them from Settings → Broker → Plugins or via \`alice broker install ${pluginId}\`.`,
          )
        }
        // If stagedDir holds the installed node_modules, sync fresh source files from builtin into stagedDir and run from there!
        if (current.origin === 'builtin' && current.stagedDir && depStatus.requiresInstall && existsSync(current.stagedDir)) {
          const canResolveInSource = (await checkPluginDependencies(current.sourceDir)).installed
          if (!canResolveInSource) {
            await syncBuiltinPluginToStage(current.sourceDir, current.stagedDir)
            return { pluginDir: current.stagedDir, entry: current.entry }
          }
        }
        return { pluginDir: current.sourceDir, entry: current.entry }
      },
    })

    if (services?.fxService) {
      broker.setFxService(services.fxService)
    }

    return broker
  }

  // ==================== Lifecycle Operations (Install / Verify / Register / Fork / Restore) ====================

  async installPlugin(pluginId: string): Promise<BrokerPluginCatalogEntry> {
    if (pluginId === 'mock') {
      return this.getPluginStatus('mock')!
    }
    const existing = this.inFlightInstalls.get(pluginId)
    if (existing) {
      return existing
    }
    const task = this.runPluginInstall(pluginId).finally(() => {
      this.inFlightInstalls.delete(pluginId)
    })
    this.inFlightInstalls.set(pluginId, task)
    return task
  }

  private async runPluginInstall(pluginId: string): Promise<BrokerPluginCatalogEntry> {
    const entry = this.entries.get(pluginId)
    if (!entry) {
      throw new Error(`Unknown broker plugin "${pluginId}"`)
    }
    const targetDir = entry.origin === 'builtin'
      ? (entry.stagedDir ?? resolve(this.opts.stageRootDir, pluginId))
      : dirname(resolveEntryAbsPath(entry.sourceDir, entry.entry))

    const installer = this.opts.installDependencies ?? installPluginDependencies
    entry.dependencyStatus = await installer({
      sourceDir: entry.sourceDir,
      targetDir,
    })
    await this.pool.closeAll()
    await this.reload()
    const status = this.getPluginStatus(pluginId)
    if (!status) throw new Error(`Plugin "${pluginId}" disappeared after install`)
    return status
  }

  async ensurePluginsInstalledForPresets(
    presetIds: Iterable<string>,
  ): Promise<{ installed: string[]; failed: Array<{ pluginId: string; error: string }> }> {
    const uniquePluginIds = new Set<string>()
    for (const rawPresetId of presetIds) {
      if (typeof rawPresetId !== 'string') continue
      const presetId = rawPresetId.trim()
      if (!presetId) continue
      let pluginId: string
      try {
        pluginId = this.resolvePreset(presetId).pluginId
      } catch {
        continue
      }
      if (!pluginId || pluginId === 'mock') continue
      uniquePluginIds.add(pluginId)
    }

    const installed: string[] = []
    const failed: Array<{ pluginId: string; error: string }> = []

    for (const pluginId of uniquePluginIds) {
      const entry = this.entries.get(pluginId)
      if (!entry || !entry.enabled) continue

      const depCheckDir = entry.origin === 'builtin'
        ? entry.sourceDir
        : (entry.sourceDir ? dirname(resolveEntryAbsPath(entry.sourceDir, entry.entry)) : '')
      if (!depCheckDir) continue

      const depStatus = entry.origin === 'builtin' && !entry.stagedDir
        ? entry.dependencyStatus
        : await checkPluginDependencies(depCheckDir, entry.stagedDir)
      entry.dependencyStatus = depStatus

      if (!depStatus.requiresInstall || depStatus.installed) {
        continue
      }

      try {
        await this.installPlugin(pluginId)
        installed.push(pluginId)
      } catch (err) {
        failed.push({
          pluginId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    return { installed, failed }
  }

  async verifyPlugin(opts: {
    pluginId?: string
    workspaceId?: string
    entry?: string
    runtime?: BrokerPluginRuntimeKind
  }): Promise<VerifyBrokerPluginResult> {
    let pluginDir: string
    let entryRel: string
    let id: string
    let runtime: BrokerPluginRuntimeKind = opts.runtime ?? 'auto'
    let stagedDir: string | undefined

    if (opts.workspaceId && opts.entry) {
      const ws = this.opts.resolveWorkspace(opts.workspaceId)
      if (!ws) throw new Error(`Workspace "${opts.workspaceId}" not found`)
      pluginDir = ws.dir
      entryRel = normalizeAndValidateEntryPath(opts.entry)
      id = opts.pluginId ?? basename(entryRel, extname(entryRel))
    } else if (opts.pluginId) {
      const existing = this.entries.get(opts.pluginId)
      if (!existing) throw new Error(`Broker plugin "${opts.pluginId}" not found`)
      pluginDir = existing.sourceDir
      stagedDir = existing.stagedDir
      entryRel = existing.entry
      id = existing.id
      runtime = opts.runtime ?? existing.runtime
    } else {
      throw new Error('Either pluginId or (workspaceId + entry) is required to verify a broker plugin')
    }

    const cacheDir = resolve(this.opts.cacheRootDir, `verify-${id}`)
    await mkdir(cacheDir, { recursive: true })
    const res = await runBrokerPluginOneShot({
      pluginDir,
      entry: entryRel,
      cacheDir,
      method: 'describe',
      runtime,
      timeoutMs: 20_000,
    })
    const desc = res.data as BrokerPluginDescribeResult
    if (!desc || typeof desc !== 'object' || !desc.capabilities || !Array.isArray(desc.presets)) {
      throw new Error('Plugin describe() must return { id, displayName, capabilities, presets }')
    }
    const depCheckDir = opts.workspaceId ? dirname(resolveEntryAbsPath(pluginDir, entryRel)) : pluginDir
    const dependencyStatus = await checkPluginDependencies(depCheckDir, stagedDir)

    return {
      ok: true,
      pluginId: id,
      displayName: desc.displayName || id,
      resolvedRuntime: res.resolvedRuntime,
      durationMs: res.durationMs,
      capabilities: desc.capabilities,
      presets: desc.presets,
      dependencyStatus,
      ...(res.stderr ? { stderr: res.stderr } : {}),
    }
  }

  async registerPlugin(input: {
    id: string
    workspaceId: string
    entry: string
    displayName?: string
    description?: string
    runtime?: BrokerPluginRuntimeKind
    timeoutMs?: number
    idleTimeoutMs?: number
    override?: boolean
    enabled?: boolean
  }): Promise<{ plugin: RegisteredBrokerPlugin; verify: VerifyBrokerPluginResult }> {
    if (!VALID_PLUGIN_ID_RE.test(input.id) || input.id === 'mock') {
      throw new Error(`Invalid broker plugin id "${input.id}"`)
    }
    if (this.builtinLocations.has(input.id) && !input.override) {
      throw new Error(
        `"${input.id}" is an official built-in broker plugin. Pass override=true (or use fork) to override it.`,
      )
    }
    const verify = await this.verifyPlugin({
      pluginId: input.id,
      workspaceId: input.workspaceId,
      entry: input.entry,
      runtime: input.runtime,
    })
    const saved = await this.store.upsert({
      ...input,
      displayName: input.displayName ?? verify.displayName,
    })
    await this.reload()
    return { plugin: saved, verify }
  }

  async unregisterPlugin(pluginId: string): Promise<boolean> {
    const removed = await this.store.remove(pluginId)
    await this.reload()
    return removed
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<BrokerPluginCatalogEntry> {
    if (pluginId === 'mock') throw new Error('Mock simulator cannot be disabled')
    const custom = this.store.getPlugin(pluginId)
    if (custom) {
      await this.store.setEnabled(pluginId, enabled)
    } else if (this.builtinLocations.has(pluginId)) {
      await this.store.setBuiltinOverride(pluginId, { enabled })
    } else {
      throw new Error(`Unknown broker plugin "${pluginId}"`)
    }
    await this.reload()
    return this.getPluginStatus(pluginId)!
  }

  async forkBuiltin(opts: {
    pluginId: string
    workspaceId: string
    targetDir?: string
    overwrite?: boolean
  }): Promise<ForkBrokerPluginResult> {
    const builtin = this.builtinLocations.get(opts.pluginId)
    if (!builtin) {
      throw new Error(`"${opts.pluginId}" is not an official built-in broker plugin`)
    }
    const ws = this.opts.resolveWorkspace(opts.workspaceId)
    if (!ws) {
      throw new Error(`Workspace "${opts.workspaceId}" not found`)
    }

    const relFolder = normalizeAndValidateEntryPath(opts.targetDir ?? `brokers/${opts.pluginId}`)
    let targetEntry: string
    let targetAbsPath: string

    if (builtin.isDirectory) {
      const destDir = resolveEntryAbsPath(ws.dir, relFolder)
      if (existsSync(destDir) && !opts.overwrite) {
        throw new Error(`Target directory "${relFolder}" already exists in Workspace "${ws.id}". Pass overwrite=true to replace.`)
      }
      await mkdir(destDir, { recursive: true })
      const files = await readdir(builtin.dir, { withFileTypes: true })
      for (const f of files) {
        if (f.name === 'node_modules' || f.name === '.venv') continue
        await cp(join(builtin.dir, f.name), join(destDir, f.name), { recursive: true, force: true })
      }
      // Also copy shared `_sdk.ts` and `_shared.ts` so relative `../_sdk.ts` works in Workspace!
      for (const helper of ['_sdk.ts', '_shared.ts']) {
        const helperSrc = join(this.opts.builtinDir, helper)
        const helperDest = join(dirname(destDir), helper)
        if (existsSync(helperSrc) && !existsSync(helperDest)) {
          await cp(helperSrc, helperDest, { force: true })
        }
      }
      targetEntry = normalizeAndValidateEntryPath(`${relFolder}/${builtin.entry}`)
      targetAbsPath = resolveEntryAbsPath(ws.dir, targetEntry)
    } else {
      const relFile = relFolder.endsWith(extname(builtin.entry))
        ? relFolder
        : `${relFolder}${extname(builtin.entry)}`
      targetEntry = normalizeAndValidateEntryPath(relFile)
      targetAbsPath = resolveEntryAbsPath(ws.dir, targetEntry)
      if (existsSync(targetAbsPath) && !opts.overwrite) {
        throw new Error(`Target file "${targetEntry}" already exists in Workspace "${ws.id}". Pass overwrite=true to replace.`)
      }
      await mkdir(dirname(targetAbsPath), { recursive: true })
      await cp(join(builtin.dir, builtin.entry), targetAbsPath, { force: true })
      const sharedSdk = join(this.opts.builtinDir, '_sdk.ts')
      const siblingSdk = join(dirname(targetAbsPath), '_sdk.ts')
      if (existsSync(sharedSdk) && !existsSync(siblingSdk)) {
        await cp(sharedSdk, siblingSdk, { force: true })
      }
    }

    const verify = await this.verifyPlugin({
      pluginId: opts.pluginId,
      workspaceId: ws.id,
      entry: targetEntry,
    })

    const saved = await this.store.upsert({
      id: opts.pluginId,
      workspaceId: ws.id,
      entry: targetEntry,
      displayName: verify.displayName,
      override: true,
      enabled: true,
    })
    await this.reload()

    return {
      plugin: saved,
      workspaceId: ws.id,
      workspaceDir: ws.dir,
      targetEntry,
      targetAbsPath,
      verify,
    }
  }

  async restoreBuiltin(pluginId: string): Promise<BrokerPluginCatalogEntry> {
    if (!this.builtinLocations.has(pluginId)) {
      throw new Error(`"${pluginId}" does not have an official built-in broker plugin to restore`)
    }
    await this.store.remove(pluginId)
    await this.store.setBuiltinOverride(pluginId, null)
    await this.reload()
    return this.getPluginStatus(pluginId)!
  }

  async closeAll(): Promise<void> {
    await this.pool.closeAll()
  }
}

export function createScriptBrokerManager(opts: ScriptBrokerManagerOptions): ScriptBrokerManager {
  return new ScriptBrokerManager(opts)
}
