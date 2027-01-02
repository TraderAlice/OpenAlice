import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Migration } from '../types.js'

const RETIRED_TO_OMP = new Set(['pi', 'grok'])

function mapAgentId(id: unknown): string | unknown {
  if (typeof id !== 'string') return id
  const trimmed = id.trim()
  return RETIRED_TO_OMP.has(trimmed) ? 'omp' : id
}

function mapAgentList(list: unknown, dropGrok = true): { changed: boolean; next: string[] } | null {
  if (!Array.isArray(list)) return null
  let changed = false
  const next: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    if (typeof item !== 'string') {
      changed = true
      continue
    }
    const trimmed = item.trim()
    if (!trimmed) {
      changed = true
      continue
    }
    if (trimmed === 'grok' && dropGrok) {
      changed = true
      continue
    }
    const mapped = trimmed === 'pi' ? 'omp' : trimmed
    if (mapped !== item) changed = true
    if (seen.has(mapped)) {
      changed = true
      continue
    }
    seen.add(mapped)
    next.push(mapped)
  }
  return { changed, next }
}

function migrateAgentRecordMap(map: unknown): boolean {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false
  const rec = map as Record<string, unknown>
  let changed = false
  if (Object.hasOwn(rec, 'pi')) {
    if (!Object.hasOwn(rec, 'omp')) {
      rec['omp'] = rec['pi']
    }
    delete rec['pi']
    changed = true
  }
  if (Object.hasOwn(rec, 'grok')) {
    if (!Object.hasOwn(rec, 'omp')) {
      rec['omp'] = rec['grok']
    }
    delete rec['grok']
    changed = true
  }
  return changed
}

async function readJsonObj(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}

async function writeTextAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(temp, content)
    await rename(temp, path)
  } catch (err) {
    await unlink(temp).catch(() => undefined)
    throw err
  }
}

async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  await writeTextAtomic(path, `${JSON.stringify(data, null, 2)}\n`)
}

async function migratePreferencesFile(userDataHome: string): Promise<boolean> {
  const prefPath = join(userDataHome, 'data', 'preferences.json')
  const doc = await readJsonObj(prefPath)
  if (!doc) return false
  let changed = false

  const quickChat = doc['quickChat']
  if (quickChat && typeof quickChat === 'object' && !Array.isArray(quickChat)) {
    const qc = quickChat as Record<string, unknown>
    if (migrateAgentRecordMap(qc['lastCredentialByAgent'])) changed = true
    const recentLaunch = qc['recentLaunch']
    if (recentLaunch && typeof recentLaunch === 'object' && !Array.isArray(recentLaunch)) {
      const rl = recentLaunch as Record<string, unknown>
      const mapped = mapAgentId(rl['agent'])
      if (mapped !== rl['agent']) {
        rl['agent'] = mapped
        changed = true
      }
    }
  }

  const agentRuntimes = doc['agentRuntimes']
  if (agentRuntimes && typeof agentRuntimes === 'object' && !Array.isArray(agentRuntimes)) {
    const ar = agentRuntimes as Record<string, unknown>
    const qa = mapAgentList(ar['quickAccessIds'], true)
    if (qa?.changed) {
      ar['quickAccessIds'] = qa.next
      changed = true
    }
    const recent = mapAgentList(ar['recentAgentIds'], true)
    if (recent?.changed) {
      ar['recentAgentIds'] = recent.next
      changed = true
    }
    if (!Array.isArray(ar['customAcpAgents'])) {
      ar['customAcpAgents'] = []
      changed = true
    }
  }

  if (changed) await writeJsonAtomic(prefPath, doc)
  return changed
}

async function migrateWorkspaceDir(wsDir: string): Promise<void> {
  if (!existsSync(wsDir)) return

  // 1. Clean obsolete 3-way template upgrade directories.
  await rm(join(wsDir, '.alice', 'template-upgrade'), { recursive: true, force: true }).catch(() => undefined)
  await rm(join(wsDir, '.alice', 'alice-harness-upgrade'), { recursive: true, force: true }).catch(() => undefined)

  // 2. Migrate `.alice/settings.json` runtime defaults & agent preference maps.
  const settingsPath = join(wsDir, '.alice', 'settings.json')
  const settings = await readJsonObj(settingsPath)
  if (settings) {
    let settingsChanged = false
    const runtime = settings['runtime']
    if (runtime && typeof runtime === 'object' && !Array.isArray(runtime)) {
      const rt = runtime as Record<string, unknown>
      for (const modeKey of ['interactive', 'headless'] as const) {
        const mode = rt[modeKey]
        if (!mode || typeof mode !== 'object' || Array.isArray(mode)) continue
        const m = mode as Record<string, unknown>
        if (typeof m['defaultAgent'] === 'string') {
          const nextAgent = mapAgentId(m['defaultAgent'])
          if (nextAgent !== m['defaultAgent']) {
            m['defaultAgent'] = nextAgent
            settingsChanged = true
          }
        }
        if (migrateAgentRecordMap(m['agents'])) settingsChanged = true
        const recent = m['recent']
        if (recent && typeof recent === 'object' && !Array.isArray(recent)) {
          const rec = recent as Record<string, unknown>
          if (typeof rec['agent'] === 'string') {
            const nextRecent = mapAgentId(rec['agent'])
            if (nextRecent !== rec['agent']) {
              rec['agent'] = nextRecent
              settingsChanged = true
            }
          }
          if (migrateAgentRecordMap(rec['agents'])) settingsChanged = true
        }
      }
    }
    if (settingsChanged) await writeJsonAtomic(settingsPath, settings)
  }

  // 3. Migrate `.alice/sessions/*.json` dossier files if present.
  await migrateSessionDossierDir(join(wsDir, '.alice', 'sessions'))

  // 4. Migrate `.alice/issues/*.md` frontmatter `agent: pi | grok` -> `agent: omp`.
  await migrateWorkspaceIssueFrontmatter(join(wsDir, '.alice', 'issues'))
}

async function migrateWorkspaceIssueFrontmatter(issuesDir: string): Promise<void> {
  let entries
  try {
    entries = await readdir(issuesDir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const filePath = join(issuesDir, entry.name)
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch {
      continue
    }
    const fmMatch = /^---\r?\n([\s\S]*?\r?\n)---(\r?\n|$)/.exec(raw)
    if (!fmMatch || !fmMatch[1]) continue
    const replacedFm = fmMatch[1].replace(
      /^(\s*agent:\s*)(['"]?)(pi|grok)\2(\s*)$/gm,
      '$1omp$4',
    )
    if (replacedFm !== fmMatch[1]) {
      const updated = `---\n${replacedFm.replace(/\r\n/g, '\n')}---${fmMatch[2]}${raw.slice(fmMatch[0].length)}`
      await writeTextAtomic(filePath, updated)
    }
  }
}

async function migrateSessionDossierDir(dir: string): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
    throw err
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const filePath = join(dir, entry.name)
    const doc = await readJsonObj(filePath)
    if (!doc) continue
    let changed = false
    if (typeof doc['agent'] === 'string' && RETIRED_TO_OMP.has(doc['agent'].trim())) {
      doc['agent'] = 'omp'
      delete doc['agentSessionId']
      changed = true
    }
    for (const listKey of ['records', 'sessions'] as const) {
      const list = doc[listKey]
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const row = item as Record<string, unknown>
          if (typeof row['agent'] === 'string' && RETIRED_TO_OMP.has(row['agent'].trim())) {
            row['agent'] = 'omp'
            delete row['agentSessionId']
            changed = true
          }
        }
      }
    }
    if (changed) await writeJsonAtomic(filePath, doc)
  }
}

async function migrateLauncherState(launcherRoot: string): Promise<void> {
  const workspaceDirs = new Set<string>()

  const workspacesFile = await readJsonObj(join(launcherRoot, 'workspaces.json'))
  if (workspacesFile && Array.isArray(workspacesFile['workspaces'])) {
    for (const row of workspacesFile['workspaces']) {
      if (row && typeof row === 'object' && typeof (row as Record<string, unknown>)['dir'] === 'string') {
        workspaceDirs.add((row as Record<string, string>)['dir']!)
      }
    }
  }

  const catalogFile = await readJsonObj(join(launcherRoot, 'state', 'workspace-catalog.json'))
  if (catalogFile && Array.isArray(catalogFile['workspaces'])) {
    for (const row of catalogFile['workspaces']) {
      if (!row || typeof row !== 'object') continue
      const r = row as Record<string, unknown>
      if (r['lifecycle'] === 'purged' || r['lifecycle'] === 'purging') continue
      if (typeof r['activeDir'] === 'string') workspaceDirs.add(r['activeDir'])
      if (typeof r['departedDir'] === 'string') workspaceDirs.add(r['departedDir'])
    }
  }

  for (const wsDir of workspaceDirs) {
    await migrateWorkspaceDir(wsDir)
  }

  // Migrate state/sessions/*.json & state/commander-sessions/*.json & state/workspace-manager-sessions/*.json
  await migrateSessionDossierDir(join(launcherRoot, 'state', 'sessions'))
  await migrateSessionDossierDir(join(launcherRoot, 'state', 'commander-sessions'))
  await migrateSessionDossierDir(join(launcherRoot, 'state', 'workspace-manager-sessions'))

  // Migrate state/resume-identities.json
  const resumePath = join(launcherRoot, 'state', 'resume-identities.json')
  const resumeDoc = await readJsonObj(resumePath)
  if (resumeDoc) {
    let resumeChanged = false
    for (const key of ['identities', 'records'] as const) {
      if (Array.isArray(resumeDoc[key])) {
        for (const item of resumeDoc[key] as unknown[]) {
          if (item && typeof item === 'object' && !Array.isArray(item)) {
            const rec = item as Record<string, unknown>
            if (typeof rec['agent'] === 'string' && RETIRED_TO_OMP.has(rec['agent'].trim())) {
              rec['agent'] = 'omp'
              // Clear incompatible native session id from retired runtime so resumed turns start cleanly on omp.
              delete rec['agentSessionId']
              resumeChanged = true
            }
          }
        }
      } else if (resumeDoc[key] && typeof resumeDoc[key] === 'object') {
        for (const val of Object.values(resumeDoc[key] as Record<string, unknown>)) {
          if (val && typeof val === 'object' && !Array.isArray(val)) {
            const rec = val as Record<string, unknown>
            if (typeof rec['agent'] === 'string' && RETIRED_TO_OMP.has(rec['agent'].trim())) {
              rec['agent'] = 'omp'
              delete rec['agentSessionId']
              resumeChanged = true
            }
          }
        }
      }
    }
    if (resumeChanged) await writeJsonAtomic(resumePath, resumeDoc)
  }

  // Migrate state/commander.json
  const commanderPath = join(launcherRoot, 'state', 'commander.json')
  const commanderDoc = await readJsonObj(commanderPath)
  if (commanderDoc && typeof commanderDoc['agent'] === 'string' && RETIRED_TO_OMP.has(commanderDoc['agent'].trim())) {
    commanderDoc['agent'] = 'omp'
    await writeJsonAtomic(commanderPath, commanderDoc)
  }
}

export async function migrateSingleOmpAcpHarness(opts: {
  readonly userDataHome: string
  readonly launcherRoot: string
  readonly readConfigJson?: <T = unknown>(filename: string) => Promise<T | undefined>
  readonly writeConfigJson?: (filename: string, data: unknown) => Promise<void>
}): Promise<void> {
  await migratePreferencesFile(opts.userDataHome)

  if (opts.readConfigJson && opts.writeConfigJson) {
    const aiCfg = await opts.readConfigJson<Record<string, unknown>>('ai-provider-manager.json')
    if (aiCfg && typeof aiCfg === 'object' && !Array.isArray(aiCfg)) {
      let cfgChanged = false
      for (const field of ['workspaceDefaultAgent', 'issueDefaultAgent'] as const) {
        if (typeof aiCfg[field] === 'string' && RETIRED_TO_OMP.has((aiCfg[field] as string).trim())) {
          aiCfg[field] = 'omp'
          cfgChanged = true
        }
      }
      if (migrateAgentRecordMap(aiCfg['workspaceCredentialDefaults'])) cfgChanged = true
      if (cfgChanged) await opts.writeConfigJson('ai-provider-manager.json', aiCfg)
    }
  }

  await migrateLauncherState(opts.launcherRoot)
}

export const migration: Migration = {
  id: '0049_single_omp_acp_harness',
  appVersion: '0.96.0',
  introducedAt: '2027-01-02',
  affects: [
    'ai-provider-manager.json',
    'data/preferences.json',
    'workspaces/*/.alice/settings.json',
    'state/resume-identities.json',
    'state/sessions/*.json',
  ],
  summary:
    'Migrate retired pi and grok runtime references to Managed omp, preserve external CLIs on the unified ACP catalog, and remove obsolete 3-way template-upgrade directories.',
  up: async (ctx) => {
    await migrateSingleOmpAcpHarness({
      userDataHome: ctx.userDataHome(),
      launcherRoot: ctx.launcherRoot(),
      readConfigJson: (f) => ctx.readJson(f),
      writeConfigJson: (f, d) => ctx.writeJson(f, d),
    })
  },
}
