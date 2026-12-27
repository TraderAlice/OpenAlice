/**
 * Project-scoped persistent store for custom Workspace-hosted Datafeed scripts
 * and asset-to-source bindings (`$OPENALICE_HOME/data/datafeeds.json`).
 *
 * Stores ONLY pointers (`workspaceId`, workspace-relative `entry`, runtime options)
 * and asset bindings (`assetClass:symbol -> sourceId|nativeSymbol`). Actual scraper
 * code, Git history, and dependencies remain inside each owning Coding Workspace.
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, normalize, relative, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { AssetClass } from '../aggregate-search.js'
import {
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_RUNTIME_KINDS,
  VALID_SOURCE_ID_RE,
  type ScriptRuntimeKind,
} from './script-protocol.js'

const VALID_ASSET_CLASSES = ['equity', 'crypto', 'currency', 'commodity'] as const

const scriptRuntimeSchema = z.enum(SCRIPT_RUNTIME_KINDS as [ScriptRuntimeKind, ...ScriptRuntimeKind[]])

const registeredSourceSchema = z.object({
  id: z.string().regex(VALID_SOURCE_ID_RE, 'source id must match /^[a-z0-9][a-z0-9_-]{0,63}$/'),
  workspaceId: z.string().min(1),
  entry: z.string().min(1),
  displayName: z.string().min(1).max(120).optional(),
  runtime: scriptRuntimeSchema.optional(),
  timeoutMs: z.number().int().min(MIN_SCRIPT_TIMEOUT_MS).max(MAX_SCRIPT_TIMEOUT_MS).optional(),
  override: z.boolean().optional(),
  enabled: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
}).strict()

const assetBindingSchema = z.object({
  assetKey: z.string().min(1),
  assetClass: z.enum(VALID_ASSET_CLASSES),
  symbol: z.string().min(1),
  sourceId: z.string().min(1),
  nativeSymbol: z.string().min(1),
  displayName: z.string().min(1).max(120).optional(),
  updatedAt: z.string().min(1),
}).strict()

const builtinOverrideSchema = z.object({
  enabled: z.boolean().optional(),
}).strict()

const customDatafeedsFileSchema = z.object({
  schemaVersion: z.literal(1),
  sources: z.record(z.string(), registeredSourceSchema),
  bindings: z.record(z.string(), assetBindingSchema),
  builtinOverrides: z.record(z.string(), builtinOverrideSchema).optional(),
}).strict()

export type RegisteredScriptSource = z.infer<typeof registeredSourceSchema>
export type AssetDatafeedBinding = z.infer<typeof assetBindingSchema>
export type BuiltinDatafeedOverride = z.infer<typeof builtinOverrideSchema>
export type CustomDatafeedsFile = z.infer<typeof customDatafeedsFileSchema>

export interface UpsertScriptSourceInput {
  id: string
  workspaceId: string
  entry: string
  displayName?: string
  runtime?: ScriptRuntimeKind
  timeoutMs?: number
  override?: boolean
  enabled?: boolean
}

export interface UpsertAssetBindingInput {
  assetClass: AssetClass
  symbol: string
  sourceId: string
  nativeSymbol?: string
  displayName?: string
}

export function canonicalAssetKey(assetClass: AssetClass, symbol: string): string {
  return `${assetClass}:${symbol.trim().toLowerCase()}`
}

/**
 * Validate that a workspace-relative script entry stays strictly within `workspaceDir`
 * and normalize it to forward-slash POSIX notation for cross-platform storage.
 */
export function normalizeAndValidateEntryPath(entry: string, workspaceDir?: string): string {
  const trimmed = entry.trim()
  if (!trimmed) throw new Error('Script entry path is required')
  if (isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    throw new Error(`Script entry must be relative to the Workspace root: "${entry}"`)
  }
  const normalized = normalize(trimmed).replaceAll('\\', '/').replace(/^\.\//, '')
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error(`Script entry must stay inside the Workspace root (no ".."): "${entry}"`)
  }
  if (workspaceDir) {
    const root = resolve(workspaceDir)
    const full = resolve(root, normalized)
    const rel = relative(root, full)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`Resolved script path escapes Workspace root: "${entry}"`)
    }
  }
  return normalized
}

export function resolveEntryAbsPath(workspaceDir: string, entry: string): string {
  const normalized = normalizeAndValidateEntryPath(entry, workspaceDir)
  return resolve(workspaceDir, normalized.split('/').join(sep))
}

function emptyFile(): CustomDatafeedsFile {
  return { schemaVersion: 1, sources: {}, bindings: {} }
}

export class ScriptDatafeedStore {
  private cache: CustomDatafeedsFile = emptyFile()
  private loaded = false
  private writeChain: Promise<void> = Promise.resolve()

  constructor(readonly filePath: string) {}

  async load(): Promise<CustomDatafeedsFile> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = customDatafeedsFileSchema.parse(JSON.parse(raw))
      this.cache = parsed
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cache = emptyFile()
      } else {
        throw new Error(`Invalid custom datafeeds file at ${this.filePath}: ${err instanceof Error ? err.message : String(err)}`, { cause: err })
      }
    }
    this.loaded = true
    return this.snapshot()
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.load()
  }

  private async persist(): Promise<void> {
    const payload = JSON.stringify(this.cache, null, 2) + '\n'
    const dir = dirname(this.filePath)
    await mkdir(dir, { recursive: true })
    const tmpPath = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await writeFile(tmpPath, payload, 'utf8')
      await rename(tmpPath, this.filePath)
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      throw err
    }
  }

  private serializeWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn)
    this.writeChain = next.then(() => undefined, () => undefined)
    return next
  }

  snapshot(): CustomDatafeedsFile {
    return {
      schemaVersion: 1,
      sources: { ...this.cache.sources },
      bindings: { ...this.cache.bindings },
      ...(this.cache.builtinOverrides ? { builtinOverrides: { ...this.cache.builtinOverrides } } : {}),
    }
  }

  getBuiltinOverrideSync(id: string): BuiltinDatafeedOverride | undefined {
    return this.cache.builtinOverrides?.[id]
  }

  async setBuiltinEnabled(id: string, enabled: boolean): Promise<void> {
    return this.serializeWrite(async () => {
      await this.ensureLoaded()
      const current = this.cache.builtinOverrides ?? {}
      this.cache.builtinOverrides = {
        ...current,
        [id]: { ...(current[id] ?? {}), enabled },
      }
      await this.persist()
    })
  }

  listSourcesSync(): RegisteredScriptSource[] {
    return Object.values(this.cache.sources).sort((a, b) => a.id.localeCompare(b.id))
  }

  getSourceSync(id: string): RegisteredScriptSource | undefined {
    return this.cache.sources[id]
  }

  listBindingsSync(): AssetDatafeedBinding[] {
    return Object.values(this.cache.bindings).sort((a, b) => a.assetKey.localeCompare(b.assetKey))
  }

  resolveBindingSync(assetClass: AssetClass, symbol: string): AssetDatafeedBinding | null {
    const key = canonicalAssetKey(assetClass, symbol)
    return this.cache.bindings[key] ?? null
  }

  async upsertSource(input: UpsertScriptSourceInput, workspaceDir?: string): Promise<RegisteredScriptSource> {
    return this.serializeWrite(async () => {
      await this.ensureLoaded()
      const id = input.id.trim()
      if (!VALID_SOURCE_ID_RE.test(id)) {
        throw new Error(`Invalid source id "${id}" (expected lowercase letters, digits, "-" or "_", starting with letter/digit)`)
      }
      const entry = normalizeAndValidateEntryPath(input.entry, workspaceDir)
      const now = new Date().toISOString()
      const existing = this.cache.sources[id]
      const record: RegisteredScriptSource = registeredSourceSchema.parse({
        id,
        workspaceId: input.workspaceId.trim(),
        entry,
        ...(input.displayName?.trim() ? { displayName: input.displayName.trim() } : existing?.displayName && input.displayName === undefined ? { displayName: existing.displayName } : {}),
        ...(input.runtime ? { runtime: input.runtime } : existing?.runtime && input.runtime === undefined ? { runtime: existing.runtime } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : existing?.timeoutMs !== undefined ? { timeoutMs: existing.timeoutMs } : {}),
        ...(input.override !== undefined ? { override: input.override } : existing?.override !== undefined ? { override: existing.override } : {}),
        enabled: input.enabled ?? existing?.enabled ?? true,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      })
      this.cache.sources[id] = record
      await this.persist()
      return record
    })
  }

  async setSourceEnabled(id: string, enabled: boolean): Promise<RegisteredScriptSource | null> {
    return this.serializeWrite(async () => {
      await this.ensureLoaded()
      const existing = this.cache.sources[id]
      if (!existing) return null
      const updated: RegisteredScriptSource = {
        ...existing,
        enabled,
        updatedAt: new Date().toISOString(),
      }
      this.cache.sources[id] = updated
      await this.persist()
      return updated
    })
  }

  async removeSource(id: string, opts: { removeBindings?: boolean } = {}): Promise<{ removed: boolean; removedBindings: number }> {
    return this.serializeWrite(async () => {
      await this.ensureLoaded()
      if (!this.cache.sources[id]) return { removed: false, removedBindings: 0 }
      delete this.cache.sources[id]
      let removedBindings = 0
      if (opts.removeBindings) {
        for (const [key, binding] of Object.entries(this.cache.bindings)) {
          if (binding.sourceId === id) {
            delete this.cache.bindings[key]
            removedBindings++
          }
        }
      }
      await this.persist()
      return { removed: true, removedBindings }
    })
  }

  async upsertBinding(input: UpsertAssetBindingInput): Promise<AssetDatafeedBinding> {
    return this.serializeWrite(async () => {
      await this.ensureLoaded()
      const symbol = input.symbol.trim()
      if (!symbol) throw new Error('Asset symbol is required')
      const sourceId = input.sourceId.trim()
      if (!sourceId) throw new Error('sourceId is required')
      const nativeSymbol = (input.nativeSymbol ?? symbol).trim()
      if (!nativeSymbol) throw new Error('nativeSymbol must not be empty')
      const assetKey = canonicalAssetKey(input.assetClass, symbol)
      const existing = this.cache.bindings[assetKey]
      const displayName = input.displayName !== undefined
        ? input.displayName.trim() || undefined
        : existing?.displayName
      const record: AssetDatafeedBinding = assetBindingSchema.parse({
        assetKey,
        assetClass: input.assetClass,
        symbol,
        sourceId,
        nativeSymbol,
        ...(displayName ? { displayName } : {}),
        updatedAt: new Date().toISOString(),
      })
      this.cache.bindings[assetKey] = record
      await this.persist()
      return record
    })
  }

  async removeBinding(assetClass: AssetClass, symbol: string): Promise<boolean> {
    return this.serializeWrite(async () => {
      await this.ensureLoaded()
      const assetKey = canonicalAssetKey(assetClass, symbol)
      if (!this.cache.bindings[assetKey]) return false
      delete this.cache.bindings[assetKey]
      await this.persist()
      return true
    })
  }
}
