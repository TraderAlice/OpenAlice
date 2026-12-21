/**
 * Project-scoped persistent store for custom/forked Workspace Newsfeed scripts,
 * built-in overrides, and durable incremental cursors (`$OPENALICE_HOME/data/newsfeeds.json`).
 *
 * Stores ONLY pointers (`workspaceId`, workspace-relative `entry`, runtime options)
 * and cursor state. Actual scraper code, Git history, and dependencies remain
 * inside each owning Coding Workspace.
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
  MAX_NEWSFEED_POLL_MS,
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_NEWSFEED_POLL_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_NEWSFEED_MODES,
  SCRIPT_RUNTIME_KINDS,
  VALID_SOURCE_ID_RE,
  type ScriptNewsfeedMode,
  type ScriptRuntimeKind,
} from './script-protocol.js'

export { normalizeAndValidateEntryPath, resolveEntryAbsPath }

const scriptRuntimeSchema = z.enum(SCRIPT_RUNTIME_KINDS as [ScriptRuntimeKind, ...ScriptRuntimeKind[]])
const scriptModeSchema = z.enum(SCRIPT_NEWSFEED_MODES)

const registeredNewsSourceSchema = z.object({
  id: z.string().regex(VALID_SOURCE_ID_RE, 'source id must match /^[a-z0-9][a-z0-9_-]{0,63}$/'),
  workspaceId: z.string().min(1),
  entry: z.string().min(1),
  displayName: z.string().min(1).max(120).optional(),
  description: z.string().max(400).optional(),
  mode: scriptModeSchema.optional(),
  pollIntervalMs: z.number().int().min(MIN_NEWSFEED_POLL_MS).max(MAX_NEWSFEED_POLL_MS).optional(),
  runtime: scriptRuntimeSchema.optional(),
  timeoutMs: z.number().int().min(MIN_SCRIPT_TIMEOUT_MS).max(MAX_SCRIPT_TIMEOUT_MS).optional(),
  override: z.boolean().optional(),
  enabled: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
}).strict()

const builtinNewsOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  pollIntervalMs: z.number().int().min(MIN_NEWSFEED_POLL_MS).max(MAX_NEWSFEED_POLL_MS).optional(),
}).strict()

const sourceCursorSchema = z.object({
  cursor: z.string().nullable().optional(),
  lastSuccessTs: z.number().int().nonnegative().optional(),
  updatedAt: z.string().min(1),
}).strict()

const customNewsfeedsFileSchema = z.object({
  schemaVersion: z.literal(1),
  sources: z.record(z.string(), registeredNewsSourceSchema),
  builtinOverrides: z.record(z.string(), builtinNewsOverrideSchema).optional(),
  cursors: z.record(z.string(), sourceCursorSchema).optional(),
}).strict()

export type RegisteredNewsScriptSource = z.infer<typeof registeredNewsSourceSchema>
export type BuiltinNewsfeedOverride = z.infer<typeof builtinNewsOverrideSchema>
export type NewsfeedCursorRecord = z.infer<typeof sourceCursorSchema>
export type CustomNewsfeedsFile = z.infer<typeof customNewsfeedsFileSchema>

export interface UpsertNewsScriptSourceInput {
  id: string
  workspaceId: string
  entry: string
  displayName?: string
  description?: string
  mode?: ScriptNewsfeedMode
  pollIntervalMs?: number
  runtime?: ScriptRuntimeKind
  timeoutMs?: number
  override?: boolean
  enabled?: boolean
}

function emptyFile(): CustomNewsfeedsFile {
  return { schemaVersion: 1, sources: {} }
}

export class ScriptNewsfeedStore {
  private snapshot: CustomNewsfeedsFile = emptyFile()
  private writeChain: Promise<unknown> = Promise.resolve()

  constructor(private readonly filePath: string) {}

  get path(): string {
    return this.filePath
  }

  async load(): Promise<CustomNewsfeedsFile> {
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
        `Invalid JSON in custom newsfeeds file at ${this.filePath}: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      )
    }

    this.snapshot = customNewsfeedsFileSchema.parse(parsedJson)
    return this.snapshot
  }

  getSnapshot(): CustomNewsfeedsFile {
    return {
      schemaVersion: 1,
      sources: { ...this.snapshot.sources },
      ...(this.snapshot.builtinOverrides ? { builtinOverrides: { ...this.snapshot.builtinOverrides } } : {}),
      ...(this.snapshot.cursors ? { cursors: { ...this.snapshot.cursors } } : {}),
    }
  }

  listSources(): RegisteredNewsScriptSource[] {
    return Object.values(this.snapshot.sources).sort((a, b) => a.id.localeCompare(b.id))
  }

  getSource(id: string): RegisteredNewsScriptSource | undefined {
    return this.snapshot.sources[id]
  }

  getBuiltinOverride(id: string): BuiltinNewsfeedOverride | undefined {
    return this.snapshot.builtinOverrides?.[id]
  }

  getCursor(id: string): NewsfeedCursorRecord | undefined {
    return this.snapshot.cursors?.[id]
  }

  async setBuiltinOverride(id: string, override: BuiltinNewsfeedOverride | null): Promise<void> {
    await this.mutate((draft) => {
      const next = { ...(draft.builtinOverrides ?? {}) }
      if (override === null || (override.enabled === undefined && override.pollIntervalMs === undefined)) {
        delete next[id]
      } else {
        next[id] = {
          ...(override.enabled !== undefined ? { enabled: override.enabled } : {}),
          ...(override.pollIntervalMs !== undefined ? { pollIntervalMs: override.pollIntervalMs } : {}),
        }
      }
      if (Object.keys(next).length > 0) {
        draft.builtinOverrides = next
      } else {
        delete draft.builtinOverrides
      }
    })
  }

  async setCursor(id: string, update: { cursor?: string | null; lastSuccessTs?: number }): Promise<void> {
    const now = new Date().toISOString()
    await this.mutate((draft) => {
      const prev = draft.cursors?.[id]
      const nextCursors = { ...(draft.cursors ?? {}) }
      nextCursors[id] = {
        ...(update.cursor !== undefined
          ? { cursor: update.cursor }
          : prev?.cursor !== undefined
            ? { cursor: prev.cursor }
            : {}),
        ...(update.lastSuccessTs !== undefined
          ? { lastSuccessTs: update.lastSuccessTs }
          : prev?.lastSuccessTs !== undefined
            ? { lastSuccessTs: prev.lastSuccessTs }
            : {}),
        updatedAt: now,
      }
      draft.cursors = nextCursors
    })
  }

  async upsertSource(input: UpsertNewsScriptSourceInput, workspaceDir?: string): Promise<RegisteredNewsScriptSource> {
    const id = input.id.trim()
    if (!VALID_SOURCE_ID_RE.test(id)) {
      throw new Error(`Invalid newsfeed source id "${id}": must match /^[a-z0-9][a-z0-9_-]{0,63}$/`)
    }
    const workspaceId = input.workspaceId.trim()
    if (!workspaceId) throw new Error('workspaceId is required')
    const entry = normalizeAndValidateEntryPath(input.entry, workspaceDir)
    const now = new Date().toISOString()

    return this.mutate((draft) => {
      const prev = draft.sources[id]
      const record: RegisteredNewsScriptSource = registeredNewsSourceSchema.parse({
        id,
        workspaceId,
        entry,
        ...(input.displayName?.trim()
          ? { displayName: input.displayName.trim() }
          : prev?.displayName
            ? { displayName: prev.displayName }
            : {}),
        ...(input.description?.trim()
          ? { description: input.description.trim() }
          : prev?.description
            ? { description: prev.description }
            : {}),
        ...(input.mode
          ? { mode: input.mode }
          : prev?.mode
            ? { mode: prev.mode }
            : {}),
        ...(input.pollIntervalMs !== undefined
          ? { pollIntervalMs: input.pollIntervalMs }
          : prev?.pollIntervalMs !== undefined
            ? { pollIntervalMs: prev.pollIntervalMs }
            : {}),
        ...(input.runtime
          ? { runtime: input.runtime }
          : prev?.runtime
            ? { runtime: prev.runtime }
            : {}),
        ...(input.timeoutMs !== undefined
          ? { timeoutMs: input.timeoutMs }
          : prev?.timeoutMs !== undefined
            ? { timeoutMs: prev.timeoutMs }
            : {}),
        ...(input.override !== undefined
          ? { override: input.override }
          : prev?.override !== undefined
            ? { override: prev.override }
            : {}),
        enabled: input.enabled ?? prev?.enabled ?? true,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      })
      draft.sources[id] = record
      return record
    })
  }

  async removeSource(id: string): Promise<{ removed: boolean }> {
    const key = id.trim()
    return this.mutate((draft) => {
      const existed = Boolean(draft.sources[key])
      delete draft.sources[key]
      if (draft.cursors?.[key]) {
        const nextCursors = { ...draft.cursors }
        delete nextCursors[key]
        if (Object.keys(nextCursors).length > 0) draft.cursors = nextCursors
        else delete draft.cursors
      }
      return { removed: existed }
    })
  }

  private mutate<T>(fn: (draft: CustomNewsfeedsFile) => T): Promise<T> {
    const op = this.writeChain.then(async () => {
      const draft: CustomNewsfeedsFile = {
        schemaVersion: 1,
        sources: { ...this.snapshot.sources },
        ...(this.snapshot.builtinOverrides ? { builtinOverrides: { ...this.snapshot.builtinOverrides } } : {}),
        ...(this.snapshot.cursors ? { cursors: { ...this.snapshot.cursors } } : {}),
      }
      const result = fn(draft)
      const validated = customNewsfeedsFileSchema.parse(draft)
      await this.writeAtomic(validated)
      this.snapshot = validated
      return result
    })
    this.writeChain = op.catch(() => {})
    return op
  }

  private async writeAtomic(data: CustomNewsfeedsFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`
    try {
      await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
      await rename(tmp, this.filePath)
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {})
      throw err
    }
  }
}
