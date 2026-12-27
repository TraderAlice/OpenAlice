import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Migration } from '../types.js'

/**
 * One-time promotion of `canvas` ahead of `chat` and `market` at the top of
 * the `primary` Activity Bar group (`['canvas', 'chat', 'market', ...]`) in
 * existing `data/ui-layout.json` files whose `primary` group still starts with
 * a prior default lead (`'chat'`, `'market'`, or `'canvas'` followed by
 * `'market'`), unless the user explicitly hid `canvas` or moved it to another
 * group.
 *
 * Idempotent: once `primary.items` already has the target order (or a custom
 * user lead), subsequent runs return false without touching disk.
 */
export async function migrateCanvasFrontDoorActivityBar(userDataHome: string): Promise<boolean> {
  const path = join(userDataHome, 'data', 'ui-layout.json')
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) {
      return false
    }
    throw error
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const doc = raw as Record<string, unknown>
  if (!Array.isArray(doc['groups'])) return false

  const hidden = Array.isArray(doc['hidden']) ? doc['hidden'] : []
  if (hidden.includes('canvas')) return false

  const groups = doc['groups'] as unknown[]
  const primary = groups.find(
    (g): g is Record<string, unknown> =>
      Boolean(g) && typeof g === 'object' && !Array.isArray(g) && (g as Record<string, unknown>)['id'] === 'primary',
  )
  if (!primary || !Array.isArray(primary['items'])) return false

  const nonPrimaryItems = new Set<unknown>()
  for (const g of groups) {
    if (!g || typeof g !== 'object' || Array.isArray(g) || g === primary) continue
    const groupObj = g as Record<string, unknown>
    if (groupObj['id'] === 'primary') continue
    if (Array.isArray(groupObj['items'])) {
      for (const item of groupObj['items']) {
        nonPrimaryItems.add(item)
      }
    }
  }

  if (nonPrimaryItems.has('canvas')) return false

  const items = primary['items'] as unknown[]
  const hasDefaultLead =
    items[0] === 'market'
    || items[0] === 'chat'
    || (items[0] === 'canvas' && items[1] === 'market')
  if (!hasDefaultLead) return false

  const promotedLead: unknown[] = ['canvas']
  for (const id of ['chat', 'market'] as const) {
    if (!hidden.includes(id) && !nonPrimaryItems.has(id)) {
      promotedLead.push(id)
    }
  }

  const promotedSet = new Set<unknown>(promotedLead)
  const nextItems = [
    ...promotedLead,
    ...items.filter((item) => !promotedSet.has(item)),
  ]

  if (
    nextItems.length === items.length
    && nextItems.every((item, index) => item === items[index])
  ) {
    return false
  }

  const nextDoc = {
    ...doc,
    groups: groups.map((g) => (g === primary ? { ...primary, items: nextItems } : g)),
  }

  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temp, JSON.stringify(nextDoc, null, 2) + '\n', { mode: 0o600 })
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
  return true
}

export const migration: Migration = {
  id: '0048_canvas_front_door_activity_bar',
  appVersion: '0.95.0',
  introducedAt: '2026-12-27',
  affects: ['data/ui-layout.json'],
  summary: 'Promote Canvas ahead of Chat and Market at the top of the primary Activity Bar group in existing default-ordered ui-layout.json files.',
  up: async (ctx) => {
    await migrateCanvasFrontDoorActivityBar(ctx.userDataHome())
  },
}
