/**
 * Project-scoped persistent store for custom/forked Workspace Broker Plugins
 * and built-in plugin overrides (`$OPENALICE_HOME/data/brokers.json`).
 *
 * Mirrors `ScriptDatafeedStore` / `ScriptNewsfeedStore` so all three hot-script
 * subsystems (`datafeed`, `newsfeed`, `broker`) share the same isolation model.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  normalizeAndValidateEntryPath,
  resolveEntryAbsPath,
} from '../../market-data/datafeed/script-store.js'
import {
  BROKER_PLUGIN_RUNTIMES,
  MAX_PLUGIN_TIMEOUT_MS,
  MIN_PLUGIN_TIMEOUT_MS,
  VALID_PLUGIN_ID_RE,
  type BrokerPluginRuntimeKind,
} from './plugin-protocol.js'

export { normalizeAndValidateEntryPath, resolveEntryAbsPath }

const pluginRuntimeSchema = z.enum(
  BROKER_PLUGIN_RUNTIMES as unknown as [BrokerPluginRuntimeKind, ...BrokerPluginRuntimeKind[]],
)

const registeredBrokerPluginSchema = z.object({
  id: z.string().regex(VALID_PLUGIN_ID_RE, 'plugin id must match /^[a-z0-9][a-z0-9_-]{0,63}$/'),
  workspaceId: z.string().min(1),
  entry: z.string().min(1),
  displayName: z.string().min(1).max(120).optional(),
  description: z.string().max(400).optional(),
  runtime: pluginRuntimeSchema.optional(),
  timeoutMs: z.number().int().min(MIN_PLUGIN_TIMEOUT_MS).max(MAX_PLUGIN_TIMEOUT_MS).optional(),
  idleTimeoutMs: z.number().int().min(0).max(600_000).optional(),
  override: z.boolean().optional(),
  enabled: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
}).strict()

const builtinBrokerOverrideSchema = z.object({
  enabled: z.boolean().optional(),
}).strict()

const customBrokersFileSchema = z.object({
  schemaVersion: z.literal(1),
  plugins: z.record(z.string(), registeredBrokerPluginSchema),
  builtinOverrides: z.record(z.string(), builtinBrokerOverrideSchema).optional(),
}).strict()

export type RegisteredBrokerPlugin = z.infer<typeof registeredBrokerPluginSchema>
export type BuiltinBrokerOverride = z.infer<typeof builtinBrokerOverrideSchema>
export type CustomBrokersFile = z.infer<typeof customBrokersFileSchema>

export interface UpsertBrokerPluginInput {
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
}

function emptyFile(): CustomBrokersFile {
  return { schemaVersion: 1, plugins: {} }
}

export class ScriptBrokerStore {
  private snapshot: CustomBrokersFile = emptyFile()
  private writeChain: Promise<unknown> = Promise.resolve()

  constructor(private readonly filePath: string) {}

  get path(): string {
    return this.filePath
  }

  async load(): Promise<CustomBrokersFile> {
    let raw: string
    try {
      raw = await readFile(this.filePath, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.snapshot = emptyFile()
        return this.snapshot
      }
      throw err
    }

    if (!raw.trim()) {
      this.snapshot = emptyFile()
      return this.snapshot
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (err) {
      throw new Error(
        `Invalid JSON in custom brokers file at ${this.filePath}: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      )
    }

    this.snapshot = customBrokersFileSchema.parse(parsedJson)
    return this.snapshot
  }

  getSnapshot(): CustomBrokersFile {
    return {
      schemaVersion: 1,
      plugins: { ...this.snapshot.plugins },
      ...(this.snapshot.builtinOverrides ? { builtinOverrides: { ...this.snapshot.builtinOverrides } } : {}),
    }
  }

  listPlugins(): RegisteredBrokerPlugin[] {
    return Object.values(this.snapshot.plugins).sort((a, b) => a.id.localeCompare(b.id))
  }

  getPlugin(id: string): RegisteredBrokerPlugin | undefined {
    return this.snapshot.plugins[id]
  }

  getBuiltinOverride(id: string): BuiltinBrokerOverride | undefined {
    return this.snapshot.builtinOverrides?.[id]
  }

  async setBuiltinOverride(id: string, override: BuiltinBrokerOverride | null): Promise<void> {
    await this.mutate((draft) => {
      const next = { ...(draft.builtinOverrides ?? {}) }
      if (override === null || override.enabled === undefined) {
        delete next[id]
      } else {
        next[id] = { enabled: override.enabled }
      }
      if (Object.keys(next).length > 0) {
        draft.builtinOverrides = next
      } else {
        delete draft.builtinOverrides
      }
    })
  }

  async upsert(input: UpsertBrokerPluginInput): Promise<RegisteredBrokerPlugin> {
    const cleanEntry = normalizeAndValidateEntryPath(input.entry)
    const now = new Date().toISOString()
    let saved!: RegisteredBrokerPlugin
    await this.mutate((draft) => {
      const prev = draft.plugins[input.id]
      const record: RegisteredBrokerPlugin = registeredBrokerPluginSchema.parse({
        id: input.id,
        workspaceId: input.workspaceId,
        entry: cleanEntry,
        ...(input.displayName ?? prev?.displayName ? { displayName: input.displayName ?? prev?.displayName } : {}),
        ...(input.description ?? prev?.description ? { description: input.description ?? prev?.description } : {}),
        ...(input.runtime ?? prev?.runtime ? { runtime: input.runtime ?? prev?.runtime } : {}),
        ...(input.timeoutMs ?? prev?.timeoutMs ? { timeoutMs: input.timeoutMs ?? prev?.timeoutMs } : {}),
        ...(input.idleTimeoutMs ?? prev?.idleTimeoutMs ? { idleTimeoutMs: input.idleTimeoutMs ?? prev?.idleTimeoutMs } : {}),
        ...(input.override !== undefined
          ? (input.override ? { override: true } : {})
          : (prev?.override ? { override: true } : {})),
        enabled: input.enabled ?? prev?.enabled ?? true,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      })
      draft.plugins[input.id] = record
      saved = record
    })
    return saved
  }

  async setEnabled(id: string, enabled: boolean): Promise<RegisteredBrokerPlugin> {
    let updated!: RegisteredBrokerPlugin
    await this.mutate((draft) => {
      const prev = draft.plugins[id]
      if (!prev) throw new Error(`Custom broker plugin "${id}" is not registered`)
      updated = {
        ...prev,
        enabled,
        updatedAt: new Date().toISOString(),
      }
      draft.plugins[id] = updated
    })
    return updated
  }

  async remove(id: string): Promise<boolean> {
    let existed = false
    await this.mutate((draft) => {
      if (id in draft.plugins) {
        existed = true
        delete draft.plugins[id]
      }
    })
    return existed
  }

  private async mutate(fn: (draft: CustomBrokersFile) => void): Promise<void> {
    const run = async () => {
      const draft: CustomBrokersFile = {
        schemaVersion: 1,
        plugins: { ...this.snapshot.plugins },
        ...(this.snapshot.builtinOverrides ? { builtinOverrides: { ...this.snapshot.builtinOverrides } } : {}),
      }
      fn(draft)
      const validated = customBrokersFileSchema.parse(draft)
      await this.writeAtomic(validated)
      this.snapshot = validated
    }
    const next = this.writeChain.then(run, run)
    this.writeChain = next.catch(() => {})
    await next
  }

  private async writeAtomic(data: CustomBrokersFile): Promise<void> {
    const dir = dirname(this.filePath)
    await mkdir(dir, { recursive: true })
    const tmpPath = `${this.filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    const payload = JSON.stringify(data, null, 2) + '\n'
    try {
      await writeFile(tmpPath, payload, 'utf8')
      await rename(tmpPath, this.filePath)
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {})
      throw err
    }
  }
}
