/**
 * Zero-Git, single-root synchronizer and catalog manager for OpenAlice-owned
 * built-in Skills (`alice-harness`: `.agents/skills/<builtin>/`).
 *
 * Design principles:
 * - Single canonical skill root: `.agents/skills/<builtin>/`.
 * - User-created skills outside `LEGACY_ALICE_HARNESS_SKILLS` are never touched.
 * - Strictly respects `.alice/alice-harness-config.json` enable/disable choices.
 * - Automatically removes legacy `.claude/skills/<builtin>/` and `.pi/skills/<builtin>/`
 *   duplicates as well as retired `.alice/template-upgrade` / `.alice/alice-harness-upgrade` state.
 * - Zero Git mutations: never runs `git add` or `git commit`, and never defers on `staged_changes`.
 */

import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, resolve, sep } from 'node:path'

import { CLI_EXPORTS } from '../server/cli-commands.js'
import { aliceHarnessSkillCatalog, aliceHarnessSourceVersion } from './alice-harness-assets.js'
import {
  ALICE_HARNESS_CONFIG_PATH,
  ALICE_HARNESS_SKILLS,
  ALICE_HARNESS_VERSION_PATH,
  LEGACY_ALICE_HARNESS_SKILLS,
  parseAliceHarnessConfig,
  readAliceHarnessConfig,
} from './alice-harness-policy.js'
import type { Logger } from './logger.js'
import type { TemplateMeta, TemplateRegistry } from './template-registry.js'
import { WorkspaceOperationGuard } from './workspace-operation-guard.js'
import type { WorkspaceMeta, WorkspaceRegistry } from './workspace-registry.js'
import type { WorkspaceRuntimeActivity } from './workspace-runtime-activity.js'

const CANONICAL_SKILL_ROOT = '.agents/skills' as const
const LEGACY_SKILL_ROOTS = ['.agents/skills', '.claude/skills', '.pi/skills'] as const
const MAX_PREVIEW_CHARS = 24_000

export type AliceHarnessSyncResult =
  | { readonly status: 'current'; readonly version: string }
  | {
      readonly status: 'updated'
      readonly fromVersion: string | null
      readonly toVersion: string
      readonly changedPaths: readonly string[]
    }
  | { readonly status: 'deferred'; readonly reason: 'busy'; readonly version: string }

export interface SkillProjectionRequest {
  readonly skill: typeof ALICE_HARNESS_SKILLS[number]
  readonly action: 'install' | 'update' | 'remove' | 'restore'
}

export class AliceHarnessError extends Error {
  constructor(
    public readonly code: 'not_found' | 'busy' | 'bad_request',
    message: string,
  ) {
    super(message)
    this.name = 'AliceHarnessError'
  }
}

export interface SyncAliceHarnessOptions {
  readonly workspace: WorkspaceMeta
  readonly template?: TemplateMeta
  readonly operationGuard: WorkspaceOperationGuard
  readonly logger: Logger
  /** Test seam for deterministic catalog/version injection. */
  readonly catalog?: () => Promise<Array<{ name: string; files: Array<{ path: string; content: string }> }>>
  readonly sourceVersion?: () => Promise<string>
}

interface StoredVersionFile {
  schemaVersion: 1
  template: 'alice-harness'
  appliedVersion: string
  appliedAt: string
  skillVersions: Record<string, { version: string; appliedAt: string }>
  source: 'creation' | 'upgrade'
}

function isENOENT(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ENOENT'
}

async function readVersionRecord(workspaceDir: string): Promise<StoredVersionFile | null> {
  try {
    const parsed = JSON.parse(
      (await readFile(join(workspaceDir, ALICE_HARNESS_VERSION_PATH), 'utf8')).replace(/^\uFEFF/, ''),
    ) as Partial<StoredVersionFile>
    if (
      parsed?.schemaVersion === 1
      && parsed.template === 'alice-harness'
      && typeof parsed.appliedVersion === 'string'
    ) {
      return {
        schemaVersion: 1,
        template: 'alice-harness',
        appliedVersion: parsed.appliedVersion,
        appliedAt: typeof parsed.appliedAt === 'string' ? parsed.appliedAt : new Date().toISOString(),
        skillVersions: parsed.skillVersions && typeof parsed.skillVersions === 'object' ? parsed.skillVersions : {},
        source: parsed.source === 'creation' ? 'creation' : 'upgrade',
      }
    }
    return null
  } catch (err) {
    if (isENOENT(err)) return null
    return null
  }
}

async function atomicWriteFile(absPath: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(absPath), { recursive: true })
  const temp = `${absPath}.${process.pid}.tmp`
  await writeFile(temp, content)
  await rename(temp, absPath)
}

async function ensureMetadataExcluded(workspaceDir: string): Promise<void> {
  if (!existsSync(join(workspaceDir, '.git'))) return
  const excludePath = join(workspaceDir, '.git', 'info', 'exclude')
  await mkdir(dirname(excludePath), { recursive: true })
  let current = ''
  try {
    current = await readFile(excludePath, 'utf8')
  } catch (err) {
    if (!isENOENT(err)) throw err
  }
  const required = [`/${ALICE_HARNESS_VERSION_PATH}`]
  const lines = new Set(current.split(/\r?\n/))
  const missing = required.filter((line) => !lines.has(line))
  if (!missing.length) return
  const sepChars = current.length === 0 || current.endsWith('\n') ? '' : '\n'
  await writeFile(excludePath, `${current}${sepChars}${missing.join('\n')}\n`, 'utf8')
}

export async function recordInitialAliceHarnessVersion(
  workspace: WorkspaceMeta,
  template: TemplateMeta,
): Promise<void> {
  const version = await aliceHarnessSourceVersion()
  const appliedAt = new Date().toISOString()
  const config = await readAliceHarnessConfig(workspace.dir)
  const skillVersions: Record<string, { version: string; appliedAt: string }> = {}
  for (const skill of ALICE_HARNESS_SKILLS) {
    const enabled = config.skills?.[skill] ?? (template.injectTools || skill === 'self-scheduling')
    if (enabled) {
      skillVersions[skill] = { version, appliedAt }
    }
  }
  await ensureMetadataExcluded(workspace.dir)
  const record: StoredVersionFile = {
    schemaVersion: 1,
    template: 'alice-harness',
    appliedVersion: version,
    appliedAt,
    skillVersions,
    source: 'creation',
  }
  await atomicWriteFile(join(workspace.dir, ALICE_HARNESS_VERSION_PATH), `${JSON.stringify(record, null, 2)}\n`)
}

async function listManagedSkillFilesOnDisk(workspaceDir: string): Promise<Map<string, Buffer>> {
  const found = new Map<string, Buffer>()
  const managedNames = new Set<string>(LEGACY_ALICE_HARNESS_SKILLS)

  async function walk(absDir: string, relPrefix: string): Promise<void> {
    let entries
    try {
      entries = await readdir(absDir, { withFileTypes: true })
    } catch (err) {
      if (isENOENT(err)) return
      throw err
    }
    for (const entry of entries) {
      const rel = `${relPrefix}/${entry.name}`
      const abs = join(absDir, entry.name)
      if (entry.isDirectory()) {
        await walk(abs, rel)
      } else if (entry.isFile()) {
        found.set(rel, await readFile(abs))
      }
    }
  }

  for (const root of LEGACY_SKILL_ROOTS) {
    const absRoot = join(workspaceDir, root)
    let skillDirs
    try {
      skillDirs = await readdir(absRoot, { withFileTypes: true })
    } catch (err) {
      if (isENOENT(err)) continue
      throw err
    }
    for (const entry of skillDirs) {
      if (!entry.isDirectory() || !managedNames.has(entry.name)) continue
      await walk(join(absRoot, entry.name), `${root}/${entry.name}`)
    }
  }

  return found
}

async function removeEmptyManagedDirs(workspaceDir: string): Promise<void> {
  const managedNames = new Set<string>(LEGACY_ALICE_HARNESS_SKILLS)

  async function pruneDir(absDir: string): Promise<boolean> {
    let entries
    try {
      entries = await readdir(absDir, { withFileTypes: true })
    } catch (err) {
      if (isENOENT(err)) return true
      return false
    }
    let remaining = 0
    for (const entry of entries) {
      const child = join(absDir, entry.name)
      if (entry.isDirectory()) {
        const empty = await pruneDir(child)
        if (!empty) remaining++
      } else {
        remaining++
      }
    }
    if (remaining === 0) {
      await rm(absDir, { recursive: true, force: true }).catch(() => undefined)
      return true
    }
    return false
  }

  for (const root of LEGACY_SKILL_ROOTS) {
    for (const name of managedNames) {
      const target = join(workspaceDir, root, name)
      if (existsSync(target)) await pruneDir(target)
    }
  }
  for (const legacyRoot of ['.claude/skills', '.pi/skills', '.claude', '.pi']) {
    const target = join(workspaceDir, legacyRoot)
    if (existsSync(target)) await pruneDir(target)
  }
}

export async function syncWorkspaceAliceHarness(opts: SyncAliceHarnessOptions): Promise<AliceHarnessSyncResult> {
  const { workspace, template, operationGuard, logger } = opts
  if (!existsSync(workspace.dir)) {
    throw new Error(`Workspace directory missing: ${workspace.dir}`)
  }

  const availableVersion = await (opts.sourceVersion ? opts.sourceVersion() : aliceHarnessSourceVersion())
  const storedRecord = await readVersionRecord(workspace.dir)
  const installedVersion = storedRecord?.appliedVersion ?? null
  const config = await readAliceHarnessConfig(workspace.dir)
  const injectTools = template?.injectTools === true
  const catalog = await (opts.catalog ? opts.catalog() : aliceHarnessSkillCatalog())

  const enabledSkills = new Set<string>(
    ALICE_HARNESS_SKILLS.filter((skill) => config.skills?.[skill] ?? (injectTools || skill === 'self-scheduling')),
  )

  // Desired file map for enabled built-in skills under the single canonical `.agents/skills` root.
  const desired = new Map<string, string>()
  for (const skill of catalog) {
    if (!enabledSkills.has(skill.name)) continue
    for (const file of skill.files) {
      desired.set(`${CANONICAL_SKILL_ROOT}/${skill.name}/${file.path}`, file.content)
    }
  }

  const onDisk = await listManagedSkillFilesOnDisk(workspace.dir)
  const toWrite: Array<{ rel: string; content: string }> = []
  const toDelete: string[] = []

  for (const [rel, content] of desired) {
    const existing = onDisk.get(rel)
    if (!existing || Buffer.compare(existing, Buffer.from(content, 'utf8')) !== 0) {
      toWrite.push({ rel, content })
    }
  }
  for (const rel of onDisk.keys()) {
    if (!desired.has(rel)) {
      toDelete.push(rel)
    }
  }

  const hasLegacyUpgradeDirs =
    existsSync(join(workspace.dir, '.alice/alice-harness-upgrade'))
    || existsSync(join(workspace.dir, '.alice/template-upgrade'))

  const changedPaths = [...toWrite.map((item) => item.rel), ...toDelete].sort()
  if (changedPaths.length === 0 && !hasLegacyUpgradeDirs && installedVersion === availableVersion) {
    return { status: 'current', version: availableVersion }
  }

  const lease = operationGuard.acquire(workspace.id, 'alice-harness-sync')
  if (!lease) {
    return { status: 'deferred', reason: 'busy', version: availableVersion }
  }

  try {
    for (const item of toWrite) {
      const abs = join(workspace.dir, item.rel)
      try {
        const st = await lstat(abs)
        if (st.isSymbolicLink()) await rm(abs, { force: true })
      } catch (err) {
        if (!isENOENT(err)) throw err
      }
      await atomicWriteFile(abs, item.content)
    }

    for (const rel of toDelete) {
      await rm(join(workspace.dir, rel), { force: true })
    }
    if (toDelete.length > 0) {
      await removeEmptyManagedDirs(workspace.dir)
    }

    if (hasLegacyUpgradeDirs) {
      await rm(join(workspace.dir, '.alice/alice-harness-upgrade'), { recursive: true, force: true }).catch(() => undefined)
      await rm(join(workspace.dir, '.alice/template-upgrade'), { recursive: true, force: true }).catch(() => undefined)
    }

    await ensureMetadataExcluded(workspace.dir)

    const appliedAt = new Date().toISOString()
    const skillVersions: Record<string, { version: string; appliedAt: string }> = {}
    for (const skill of ALICE_HARNESS_SKILLS) {
      if (enabledSkills.has(skill)) {
        skillVersions[skill] = { version: availableVersion, appliedAt }
      }
    }

    const versionRecord: StoredVersionFile = {
      schemaVersion: 1,
      template: 'alice-harness',
      appliedVersion: availableVersion,
      appliedAt,
      skillVersions,
      source: 'upgrade',
    }
    await atomicWriteFile(
      join(workspace.dir, ALICE_HARNESS_VERSION_PATH),
      `${JSON.stringify(versionRecord, null, 2)}\n`,
    )

    logger.info('alice_harness_sync.updated', {
      workspaceId: workspace.id,
      fromVersion: installedVersion,
      toVersion: availableVersion,
      changedCount: changedPaths.length,
    })

    return {
      status: 'updated',
      fromVersion: installedVersion,
      toVersion: availableVersion,
      changedPaths,
    }
  } finally {
    lease.release()
  }
}

function safeWorkspacePath(workspaceDir: string, relPath: string): string {
  const clean = normalize(relPath)
  if (clean === '..' || clean.startsWith(`..${sep}`)) throw new Error(`unsafe path: ${relPath}`)
  const root = resolve(workspaceDir)
  const abs = resolve(root, clean)
  if (abs !== root && !abs.startsWith(`${root}${sep}`)) throw new Error(`unsafe path: ${relPath}`)
  return abs
}

async function parentPathIssue(workspaceDir: string, relPath: string): Promise<string | null> {
  const parts = relPath.replaceAll('\\', '/').split('/').slice(0, -1)
  let current = workspaceDir
  const traversed: string[] = []
  for (const part of parts) {
    current = join(current, part)
    traversed.push(part)
    try {
      const stat = await lstat(current)
      if (stat.isSymbolicLink()) return `${traversed.join('/')} is a symlink`
      if (!stat.isDirectory()) return `${traversed.join('/')} is not a directory`
    } catch (err) {
      if (isENOENT(err)) return null
      throw err
    }
  }
  return null
}

function truncatePreview(content: string | null): { value: string | null; truncated: boolean } {
  if (content === null) return { value: null, truncated: false }
  return {
    value: content.length > MAX_PREVIEW_CHARS ? content.slice(0, MAX_PREVIEW_CHARS) : content,
    truncated: content.length > MAX_PREVIEW_CHARS,
  }
}

export interface AliceHarnessManagerOptions {
  readonly registry: WorkspaceRegistry
  readonly templates: TemplateRegistry
  readonly workspaceRuntimeActivity?: (workspaceId: string) => WorkspaceRuntimeActivity
  readonly operationGuard?: WorkspaceOperationGuard
  readonly logger: Logger
}

export class AliceHarnessManager {
  private readonly operationGuard: WorkspaceOperationGuard

  constructor(private readonly opts: AliceHarnessManagerOptions) {
    this.operationGuard = opts.operationGuard ?? new WorkspaceOperationGuard()
  }

  async currentVersion(workspace: WorkspaceMeta): Promise<string | undefined> {
    const record = await readVersionRecord(workspace.dir)
    return record?.appliedVersion
  }

  async projectHarnessCatalog() {
    const version = await aliceHarnessSourceVersion()
    const skills = await aliceHarnessSkillCatalog()
    const workspaces = []
    for (const workspace of this.opts.registry.list()) {
      try {
        const appliedVersion = (await this.currentVersion(workspace)) ?? null
        const projections = await this.skillProjections(workspace, skills, version, false)
        workspaces.push({
          id: workspace.id,
          name: workspace.tag,
          template: workspace.template ?? 'custom',
          appliedVersion,
          availableVersion: version,
          projections,
        })
      } catch (error) {
        workspaces.push({
          id: workspace.id,
          name: workspace.tag,
          template: workspace.template ?? 'custom',
          error: (error as Error).message,
        })
      }
    }
    const commands = Object.fromEntries(
      Object.values(CLI_EXPORTS)
        .filter((exp) => exp.binary !== 'alice-workspace')
        .map((exp) => [
          exp.binary,
          Object.fromEntries(Object.entries(exp.commands).map(([group, verbs]) => [group, Object.keys(verbs)])),
        ]),
    )
    return { version, skills, workspaces, commands }
  }

  async skillProjection(workspaceId: string, skill: string) {
    const workspace = this.opts.registry.get(workspaceId)
    if (!workspace) throw new AliceHarnessError('not_found', 'Workspace not found')
    const version = await aliceHarnessSourceVersion()
    const sources = (await aliceHarnessSkillCatalog()).filter((source) => source.name === skill)
    if (!sources.length) throw new AliceHarnessError('not_found', 'Project Skill not found')
    return (await this.skillProjections(workspace, sources, version, true))[0]!
  }

  async harnessStatus(workspaceId: string) {
    const workspace = this.opts.registry.get(workspaceId)
    if (!workspace) throw new AliceHarnessError('not_found', 'Workspace not found')
    return {
      appliedVersion: (await this.currentVersion(workspace)) ?? null,
      availableVersion: await aliceHarnessSourceVersion(),
      runtimeAuthority: 'alice-project' as const,
      skillDefaults: Object.fromEntries(
        ALICE_HARNESS_SKILLS.map((name) => [
          name,
          this.opts.templates.get(workspace.template ?? '')?.injectTools === true || name === 'self-scheduling',
        ]),
      ),
      managedSkillNames: [...LEGACY_ALICE_HARNESS_SKILLS],
      config: await readAliceHarnessConfig(workspace.dir),
      commands: Object.fromEntries(
        Object.values(CLI_EXPORTS)
          .filter((exp) => exp.binary !== 'alice-workspace')
          .map((exp) => [exp.binary, Object.keys(exp.commands)]),
      ),
    }
  }

  async configureHarness(workspaceId: string, value: unknown): Promise<void> {
    const config = parseAliceHarnessConfig(value)
    const workspace = this.opts.registry.get(workspaceId)
    if (!workspace) throw new AliceHarnessError('not_found', 'Workspace not found')
    if (this.opts.workspaceRuntimeActivity?.(workspaceId).busy) {
      throw new AliceHarnessError('busy', 'Pause Workspace Sessions before changing CLI configuration')
    }
    const lease = this.operationGuard.acquire(workspaceId, 'alice-harness-config')
    if (!lease) throw new AliceHarnessError('busy', 'Workspace has another directory operation')
    try {
      const unsafeParent = await parentPathIssue(workspace.dir, ALICE_HARNESS_CONFIG_PATH)
      if (unsafeParent) throw new Error(`Unsafe config path: ${unsafeParent}`)
      await atomicWriteFile(join(workspace.dir, ALICE_HARNESS_CONFIG_PATH), `${JSON.stringify(config, null, 2)}\n`)
    } finally {
      lease.release()
    }
    const template = workspace.template ? this.opts.templates.get(workspace.template) : undefined
    const res = await syncWorkspaceAliceHarness({
      workspace,
      template,
      operationGuard: this.operationGuard,
      logger: this.opts.logger,
    })
    if (res.status === 'deferred') {
      throw new AliceHarnessError('busy', 'Workspace is busy with another directory operation')
    }
  }

  async syncWorkspace(workspaceId: string, projection?: SkillProjectionRequest): Promise<AliceHarnessSyncResult> {
    const workspace = this.opts.registry.get(workspaceId)
    if (!workspace) throw new AliceHarnessError('not_found', 'Workspace not found')
    if (projection) {
      const lease = this.operationGuard.acquire(workspaceId, 'alice-harness-config')
      if (!lease) throw new AliceHarnessError('busy', 'Workspace has another directory operation')
      try {
        const unsafeParent = await parentPathIssue(workspace.dir, ALICE_HARNESS_CONFIG_PATH)
        if (unsafeParent) throw new Error(`Unsafe config path: ${unsafeParent}`)
        const currentConfig = await readAliceHarnessConfig(workspace.dir)
        const nextEnabled = projection.action !== 'remove'
        const nextConfig = {
          ...currentConfig,
          skills: {
            ...(currentConfig.skills ?? {}),
            [projection.skill]: nextEnabled,
          },
        }
        await atomicWriteFile(join(workspace.dir, ALICE_HARNESS_CONFIG_PATH), `${JSON.stringify(nextConfig, null, 2)}\n`)
      } finally {
        lease.release()
      }
    }

    const template = workspace.template ? this.opts.templates.get(workspace.template) : undefined
    const result = await syncWorkspaceAliceHarness({
      workspace,
      template,
      operationGuard: this.operationGuard,
      logger: this.opts.logger,
    })
    if (result.status === 'deferred') {
      throw new AliceHarnessError('busy', 'Workspace is busy with another directory operation')
    }
    return result
  }

  private async skillProjections(
    workspace: WorkspaceMeta,
    sources: Awaited<ReturnType<typeof aliceHarnessSkillCatalog>>,
    availableVersion: string,
    includeContent: boolean,
  ) {
    const state = await readVersionRecord(workspace.dir)
    const config = await readAliceHarnessConfig(workspace.dir)
    const defaults = this.opts.templates.get(workspace.template ?? '')?.injectTools === true
    const onDisk = await listManagedSkillFilesOnDisk(workspace.dir)

    return Promise.all(
      sources.map(async (source) => {
        const prototype = new Map(source.files.map((f) => [`${CANONICAL_SKILL_ROOT}/${source.name}/${f.path}`, f.content]))
        const diskPathsForSkill = [...onDisk.keys()].filter((rel) =>
          LEGACY_SKILL_ROOTS.some((root) => rel.startsWith(`${root}/${source.name}/`)),
        )
        const allPaths = [...new Set([...prototype.keys(), ...diskPathsForSkill])].sort()

        const files = await Promise.all(
          allPaths.map(async (relPath) => {
            const abs = safeWorkspacePath(workspace.dir, relPath)
            const issue = await parentPathIssue(workspace.dir, relPath)
            let localText: string | null = null
            let unverified = Boolean(issue)
            if (!issue) {
              try {
                const st = await lstat(abs)
                if (st.isSymbolicLink() || !st.isFile()) {
                  unverified = true
                } else {
                  localText = await readFile(abs, 'utf8')
                }
              } catch (err) {
                if (!isENOENT(err)) throw err
              }
            }
            const protoText = prototype.get(relPath) ?? null
            const differs = unverified || localText !== protoText
            const localPrev = truncatePreview(localText)
            const protoPrev = truncatePreview(protoText)
            return {
              path: relPath,
              ...(includeContent ? { currentPreview: localPrev.value, sourcePreview: protoPrev.value } : {}),
              truncated: localPrev.truncated || protoPrev.truncated,
              differs,
              unverified,
            }
          }),
        )

        const canonicalPresent = diskPathsForSkill.some((rel) => rel.startsWith(`${CANONICAL_SKILL_ROOT}/${source.name}/`))
        const legacyMirrorPresent = diskPathsForSkill.some(
          (rel) => rel.startsWith(`.claude/skills/${source.name}/`) || rel.startsWith(`.pi/skills/${source.name}/`),
        )
        const injectedVersion = state?.skillVersions?.[source.name]?.version ?? null
        const injectedAt = state?.skillVersions?.[source.name]?.appliedAt ?? null
        const hasDiff = files.some((f) => f.differs)

        return {
          name: source.name,
          injectedVersion,
          injectedAt,
          enabled: config.skills?.[source.name] ?? (defaults || source.name === 'self-scheduling'),
          installed: diskPathsForSkill.length > 0,
          canonicalPresent,
          mirrorDiverged: legacyMirrorPresent,
          customized: hasDiff && injectedVersion === availableVersion,
          sourceChanged: injectedVersion !== availableVersion,
          files,
        }
      }),
    )
  }
}
