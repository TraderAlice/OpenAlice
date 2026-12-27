import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Migration } from '../types.js'

/**
 * One-time promotion of `market` to the top of the `primary` Activity Bar group
 * in existing `data/ui-layout.json` files whose `primary` group still begins
 * with `chat` and contains `market` (unless the user explicitly hid `market` or
 * moved it to a custom group).
 *
 * Idempotent: once `market` is already first in `primary` (or not eligible),
 * subsequent runs return false and leave user customizations untouched.
 */
export async function migrateMarketFirstActivityBar(userDataHome: string): Promise<boolean> {
  const path = join(userDataHome, 'data', 'ui-layout.json')
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const doc = raw as Record<string, unknown>
  if (!Array.isArray(doc['groups'])) return false

  const hidden = Array.isArray(doc['hidden']) ? doc['hidden'] : []
  if (hidden.includes('market')) return false

  const groups = doc['groups'] as Array<Record<string, unknown>>
  const primary = groups.find((g) => g && typeof g === 'object' && g['id'] === 'primary')
  if (!primary || !Array.isArray(primary['items'])) return false

  const items = primary['items'] as unknown[]
  const marketIdx = items.indexOf('market')
  if (marketIdx <= 0 || items[0] !== 'chat') return false

  const nextItems = ['market', ...items.filter((item) => item !== 'market')]
  const nextDoc = {
    ...doc,
    groups: groups.map((g) => (g === primary ? { ...g, items: nextItems } : g)),
  }

  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(nextDoc, null, 2) + '\n', { mode: 0o600 })
  await rename(temp, path)
  return true
}

export const migration: Migration = {
  id: '0046_market_first_activity_bar',
  appVersion: '0.95.0',
  introducedAt: '2026-12-15',
  affects: ['data/ui-layout.json'],
  summary: 'Promote Market to the top of the primary Activity Bar group in existing default-ordered ui-layout.json files.',
  up: async (ctx) => {
    await migrateMarketFirstActivityBar(ctx.userDataHome())
  },
}
