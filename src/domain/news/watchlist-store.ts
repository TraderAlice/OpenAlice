/**
 * Project-scoped Watchlist store (`$OPENALICE_HOME/data/watchlist.json`).
 *
 * Bridges the browser Watchlist with backend services (such as ScriptNewsfeedManager
 * Watchlist pre-fetching) while remaining within the AliceProject state-isolation boundary.
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'

const WATCHLIST_ASSET_CLASSES = ['equity', 'crypto', 'currency', 'commodity'] as const

export type WatchlistAssetClass = typeof WATCHLIST_ASSET_CLASSES[number]

const watchlistEntrySchema = z.object({
  assetClass: z.enum(WATCHLIST_ASSET_CLASSES),
  symbol: z.string().trim().min(1).max(64),
  addedAt: z.number().finite(),
})

const watchlistFileSchema = z.object({
  schemaVersion: z.literal(1),
  entries: z.array(watchlistEntrySchema),
  dismissedBoundKeys: z.array(z.string().min(1)).default([]),
})

export type WatchlistEntryItem = z.infer<typeof watchlistEntrySchema>
export type WatchlistSnapshot = z.infer<typeof watchlistFileSchema>

function entryKey(assetClass: WatchlistAssetClass, symbol: string): string {
  return `${assetClass}:${symbol.trim().toLowerCase()}`
}

function emptySnapshot(): WatchlistSnapshot {
  return { schemaVersion: 1, entries: [], dismissedBoundKeys: [] }
}

function normalizeSnapshot(input: {
  entries?: ReadonlyArray<WatchlistEntryItem>
  dismissedBoundKeys?: ReadonlyArray<string>
}): WatchlistSnapshot {
  const dismissedSet = new Set<string>()
  for (const raw of input.dismissedBoundKeys ?? []) {
    const k = raw.trim().toLowerCase()
    if (k) dismissedSet.add(k)
  }

  const byKey = new Map<string, WatchlistEntryItem>()
  for (const item of input.entries ?? []) {
    const symbol = item.symbol.trim()
    if (!symbol) continue
    const key = entryKey(item.assetClass, symbol)
    const prev = byKey.get(key)
    if (!prev || item.addedAt > prev.addedAt) {
      byKey.set(key, {
        assetClass: item.assetClass,
        symbol,
        addedAt: Number.isFinite(item.addedAt) ? item.addedAt : Date.now(),
      })
    }
  }

  const entries = [...byKey.values()].sort((a, b) => b.addedAt - a.addedAt)
  return {
    schemaVersion: 1,
    entries,
    dismissedBoundKeys: [...dismissedSet],
  }
}

export class ProjectWatchlistStore {
  private snapshot: WatchlistSnapshot = emptySnapshot()
  private writeChain: Promise<unknown> = Promise.resolve()

  constructor(private readonly filePath: string) {}

  async load(): Promise<WatchlistSnapshot> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      if (!raw.trim()) {
        this.snapshot = emptySnapshot()
        return this.snapshot
      }
      const parsed = watchlistFileSchema.parse(JSON.parse(raw))
      this.snapshot = normalizeSnapshot(parsed)
      return this.snapshot
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.snapshot = emptySnapshot()
        return this.snapshot
      }
      return this.snapshot
    }
  }

  getSnapshot(): WatchlistSnapshot {
    return {
      schemaVersion: 1,
      entries: [...this.snapshot.entries],
      dismissedBoundKeys: [...this.snapshot.dismissedBoundKeys],
    }
  }

  getEntries(): WatchlistEntryItem[] {
    return [...this.snapshot.entries]
  }

  async replace(next: {
    entries: ReadonlyArray<WatchlistEntryItem>
    dismissedBoundKeys?: ReadonlyArray<string>
  }): Promise<WatchlistSnapshot> {
    const normalized = normalizeSnapshot(next)
    return this.enqueueWrite(normalized)
  }

  async merge(incoming: {
    entries?: ReadonlyArray<WatchlistEntryItem>
    dismissedBoundKeys?: ReadonlyArray<string>
  }): Promise<WatchlistSnapshot> {
    const dismissedSet = new Set<string>([
      ...this.snapshot.dismissedBoundKeys,
      ...(incoming.dismissedBoundKeys ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean),
    ])
    const combined = [...this.snapshot.entries, ...(incoming.entries ?? [])].filter(
      (item) => !dismissedSet.has(entryKey(item.assetClass, item.symbol)),
    )
    const normalized = normalizeSnapshot({
      entries: combined,
      dismissedBoundKeys: [...dismissedSet],
    })
    if (
      normalized.entries.length === this.snapshot.entries.length &&
      normalized.dismissedBoundKeys.length === this.snapshot.dismissedBoundKeys.length
    ) {
      return this.getSnapshot()
    }
    return this.enqueueWrite(normalized)
  }

  private enqueueWrite(next: WatchlistSnapshot): Promise<WatchlistSnapshot> {
    const op = this.writeChain.then(async () => {
      this.snapshot = next
      await mkdir(dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`
      try {
        await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
        await rename(tmp, this.filePath)
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => {})
        throw err
      }
      return this.getSnapshot()
    })
    this.writeChain = op.catch(() => {})
    return op
  }
}
