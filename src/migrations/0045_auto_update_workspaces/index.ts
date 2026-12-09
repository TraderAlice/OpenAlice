import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Migration } from '../types.js'

/**
 * One-time upgrade of `data/update-preferences.json` from schema v1 (no
 * `schemaVersion` field, separate per-harness toggles) to schema v2 with
 * `autoUpdateWorkspaces: true` enabled by default for existing users too.
 *
 * Idempotent: once `schemaVersion === 2`, subsequent runs leave user choices
 * untouched so explicit opt-outs are permanently respected.
 */
export async function migrateAutoUpdateWorkspaces(userDataHome: string): Promise<boolean> {
  const path = join(userDataHome, 'data', 'update-preferences.json')
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const rec = raw as Record<string, unknown>
  if (rec['schemaVersion'] === 2) return false

  const next = {
    schemaVersion: 2,
    autoCheckApp: typeof rec['autoCheckApp'] === 'boolean' ? rec['autoCheckApp'] : true,
    autoUpdateWorkspaces: true,
    autoUpdateAutoQuant: true,
    autoUpdateAutoPrediction: true,
  }
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
  await rename(temp, path)
  return true
}

export const migration: Migration = {
  id: '0045_auto_update_workspaces',
  appVersion: '0.95.0',
  introducedAt: '2026-12-09',
  affects: ['data/update-preferences.json'],
  summary: 'Upgrade update-preferences.json to schemaVersion 2 and enable default-on Workspace auto-updates for existing users.',
  up: async (ctx) => {
    await migrateAutoUpdateWorkspaces(ctx.userDataHome())
  },
}
