/**
 * AliceProject-scoped UI Experiment & Rollout state (`$OPENALICE_HOME/data/experiments.json`).
 *
 * Stores each experiment's saved boolean/variant value alongside Orca-style
 * progressive rollout metadata (`appliedGeneration`, `userModified`, `everEnabled`),
 * allowing default-on upgrades to flip legacy defaults once while permanently
 * respecting explicit user overrides.
 */

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { dataPath } from './paths.js'

const experimentIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/

export const persistedExperimentEntrySchema = z.object({
  value: z.union([z.boolean(), z.string().trim().min(1).max(128)]),
  appliedGeneration: z.number().int().min(0).default(0),
  userModified: z.boolean().optional(),
  everEnabled: z.boolean().optional(),
  updatedAt: z.string().min(1).optional(),
})

const experimentsFileSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  entries: z.record(z.string(), persistedExperimentEntrySchema).default({}),
})

export const experimentsPatchSchema = z.object({
  entries: z.record(
    z.string().regex(experimentIdPattern, 'Invalid experiment id'),
    persistedExperimentEntrySchema.nullable(),
  ),
})

export interface PersistedExperimentEntry {
  readonly value: boolean | string
  readonly appliedGeneration: number
  readonly userModified?: boolean
  readonly everEnabled?: boolean
  readonly updatedAt: string
}

export interface ExperimentsPreferences {
  readonly schemaVersion: 1
  readonly entries: Record<string, PersistedExperimentEntry>
}

export const DEFAULT_EXPERIMENTS_PREFERENCES: ExperimentsPreferences = {
  schemaVersion: 1,
  entries: {},
}

export function experimentsPreferencesPath(): string {
  return dataPath('experiments.json')
}

function normalizeExperimentsPreferences(raw: unknown): ExperimentsPreferences {
  const parsed = experimentsFileSchema.safeParse(raw)
  if (!parsed.success) {
    return { schemaVersion: 1, entries: {} }
  }
  const now = new Date().toISOString()
  const entries: Record<string, PersistedExperimentEntry> = {}
  for (const [id, item] of Object.entries(parsed.data.entries)) {
    if (!experimentIdPattern.test(id)) continue
    entries[id] = {
      value: item.value,
      appliedGeneration: item.appliedGeneration,
      ...(item.userModified !== undefined ? { userModified: item.userModified } : {}),
      ...(item.everEnabled !== undefined ? { everEnabled: item.everEnabled } : {}),
      updatedAt: item.updatedAt ?? now,
    }
  }
  return {
    schemaVersion: 1,
    entries,
  }
}

export async function readExperimentsPreferences(
  path = experimentsPreferencesPath(),
): Promise<ExperimentsPreferences> {
  try {
    const raw = await readFile(path, 'utf8')
    return normalizeExperimentsPreferences(JSON.parse(raw))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { schemaVersion: 1, entries: {} }
    }
    return { schemaVersion: 1, entries: {} }
  }
}

async function atomicWriteJson(path: string, data: ExperimentsPreferences): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

let mutationQueue: Promise<unknown> = Promise.resolve()

export function saveExperimentsPreferencesPatch(
  patch: z.infer<typeof experimentsPatchSchema>,
  path = experimentsPreferencesPath(),
): Promise<ExperimentsPreferences> {
  const run = mutationQueue.catch(() => undefined).then(async () => {
    const current = await readExperimentsPreferences(path)
    const nextEntries: Record<string, PersistedExperimentEntry> = { ...current.entries }
    const now = new Date().toISOString()

    for (const [id, entry] of Object.entries(patch.entries)) {
      if (!experimentIdPattern.test(id)) continue
      if (entry === null) {
        delete nextEntries[id]
        continue
      }
      const prev = nextEntries[id]
      nextEntries[id] = {
        value: entry.value,
        appliedGeneration: entry.appliedGeneration,
        ...(entry.userModified !== undefined
          ? { userModified: entry.userModified }
          : prev?.userModified !== undefined
            ? { userModified: prev.userModified }
            : {}),
        ...(entry.everEnabled !== undefined
          ? { everEnabled: entry.everEnabled }
          : prev?.everEnabled !== undefined
            ? { everEnabled: prev.everEnabled }
            : {}),
        updatedAt: entry.updatedAt ?? now,
      }
    }

    const updated: ExperimentsPreferences = {
      schemaVersion: 1,
      entries: nextEntries,
    }
    await atomicWriteJson(path, updated)
    return updated
  })
  mutationQueue = run
  return run
}
