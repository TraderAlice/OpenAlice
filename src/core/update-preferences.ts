/** AliceProject update policy. The shipped autoCheckApp field controls backend
 * release checks; `autoUpdateWorkspaces` is the single master switch covering
 * built-in Skills, managed templates, and source-backed Harnesses across every
 * active Workspace. `autoUpdateAutoQuant` and `autoUpdateAutoPrediction` remain
 * mirrored on the wire for backwards compatibility with older clients. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { dataPath } from './paths.js'

const inputSchema = z.object({
  schemaVersion: z.number().int().optional(),
  autoCheckApp: z.boolean().default(true),
  autoUpdateWorkspaces: z.boolean().optional(),
  autoUpdateAutoQuant: z.boolean().optional(),
  autoUpdateAutoPrediction: z.boolean().optional(),
})

export interface UpdatePreferences {
  readonly schemaVersion: 2
  readonly autoCheckApp: boolean
  readonly autoUpdateWorkspaces: boolean
  /** Backwards-compatible mirror of `autoUpdateWorkspaces`. */
  readonly autoUpdateAutoQuant: boolean
  /** Backwards-compatible mirror of `autoUpdateWorkspaces`. */
  readonly autoUpdateAutoPrediction: boolean
}

export interface UpdatePreferencesInput {
  readonly schemaVersion?: number
  readonly autoCheckApp?: boolean
  readonly autoUpdateWorkspaces?: boolean
  readonly autoUpdateAutoQuant?: boolean
  readonly autoUpdateAutoPrediction?: boolean
}

function normalizeUpdatePreferences(raw: unknown): UpdatePreferences {
  const parsed = inputSchema.parse(raw)
  const hasExplicitMaster = parsed.autoUpdateWorkspaces !== undefined
  const hasLegacyFlags = parsed.autoUpdateAutoQuant !== undefined || parsed.autoUpdateAutoPrediction !== undefined
  const autoUpdateWorkspaces = hasExplicitMaster
    ? parsed.autoUpdateWorkspaces!
    : hasLegacyFlags
      ? (parsed.autoUpdateAutoQuant ?? true) && (parsed.autoUpdateAutoPrediction ?? true)
      : true
  return {
    schemaVersion: 2,
    autoCheckApp: parsed.autoCheckApp,
    autoUpdateWorkspaces,
    autoUpdateAutoQuant: autoUpdateWorkspaces,
    autoUpdateAutoPrediction: autoUpdateWorkspaces,
  }
}

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = {
  schemaVersion: 2,
  autoCheckApp: true,
  autoUpdateWorkspaces: true,
  autoUpdateAutoQuant: true,
  autoUpdateAutoPrediction: true,
}

export function updatePreferencesPath(): string {
  return dataPath('update-preferences.json')
}

export async function readUpdatePreferences(path = updatePreferencesPath()): Promise<UpdatePreferences> {
  try { return normalizeUpdatePreferences(JSON.parse(await readFile(path, 'utf8'))) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_UPDATE_PREFERENCES }
    throw error
  }
}

let pending: Promise<unknown> = Promise.resolve()
export function saveUpdatePreferences(input: UpdatePreferencesInput, path = updatePreferencesPath()): Promise<UpdatePreferences> {
  const run = pending.catch(() => undefined).then(async () => {
    const value = normalizeUpdatePreferences({ ...input, schemaVersion: 2 })
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
    await rename(temp, path)
    return value
  })
  pending = run
  return run
}
