/**
 * Clean, deterministic synchronizer for OpenAlice-owned built-in Skills
 * (`alice-harness`: `.agents/skills/<builtin>/` and `.claude/skills/<builtin>/`).
 *
 * Design principles:
 * - OpenAlice owns built-in Skill files (`ALICE_HARNESS_SKILLS`); user-created
 *   Skills outside `LEGACY_ALICE_HARNESS_SKILLS` are never touched.
 * - Strictly respects `.alice/alice-harness-config.json` enable/disable choices.
 * - Removes legacy `.pi/skills/<builtin>/` duplicates and disabled built-in Skills.
 * - Commits ONLY the changed managed Skill paths so `git status` stays clean for
 *   `HarnessSourceUpgradeManager` without touching unstaged user files.
 * - Defers quietly (`status: 'deferred'`) when the Workspace is locked or has
 *   staged Git changes — never throws noisy errors on transient activity.
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import { aliceHarnessSkillCatalog, aliceHarnessSourceVersion } from './alice-harness-assets.js'
import {
  ALICE_HARNESS_SKILLS,
  ALICE_HARNESS_VERSION_PATH,
  LEGACY_ALICE_HARNESS_SKILLS,
  readAliceHarnessConfig,
} from './alice-harness-policy.js'
import { exec as gitExec } from './git-execution.js'
import type { Logger } from './logger.js'
import type { TemplateMeta } from './template-registry.js'
import type { WorkspaceOperationGuard } from './workspace-operation-guard.js'
import type { WorkspaceMeta } from './workspace-registry.js'

const gzipAsync = promisify(gzip)

const SKILL_ROOTS = ['.agents/skills', '.claude/skills'] as const
const LEGACY_SKILL_ROOTS = ['.agents/skills', '.claude/skills', '.pi/skills'] as const
const UPGRADE_DIR = '.alice/alice-harness-upgrade'
const BASELINE_REL = `${UPGRADE_DIR}/baseline.json.gz`
const GIT_TIMEOUT_MS = 15_000
const MAX_GIT_BUFFER = 8 * 1024 * 1024

export type AliceHarnessSyncResult =
  | { readonly status: 'current'; readonly version: string }
  | {
      readonly status: 'updated'
      readonly fromVersion: string | null
      readonly toVersion: string
      readonly changedPaths: readonly string[]
      readonly commit?: string
    }
  | { readonly status: 'deferred'; readonly reason: 'busy' | 'staged_changes'; readonly version: string }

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
  source: 'upgrade'
  commit?: string
}

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function isENOENT(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ENOENT'
}

async function readVersionFile(workspaceDir: string): Promise<string | null> {
  try {
    const parsed = JSON.parse(await readFile(join(workspaceDir, ALICE_HARNESS_VERSION_PATH), 'utf8')) as Partial<StoredVersionFile>
    if (parsed?.schemaVersion === 1 && parsed.template === 'alice-harness' && typeof parsed.appliedVersion === 'string') {
      return parsed.appliedVersion
    }
    return null
  } catch (err) {
    if (isENOENT(err)) return null
    return null
  }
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
}

async function ensureExcludes(workspaceDir: string): Promise<void> {
  const excludePath = join(workspaceDir, '.git', 'info', 'exclude')
  if (!existsSync(join(workspaceDir, '.git'))) return
  await mkdir(dirname(excludePath), { recursive: true })
  let current = ''
  try {
    current = await readFile(excludePath, 'utf8')
  } catch (err) {
    if (!isENOENT(err)) throw err
  }
  const required = [`/${UPGRADE_DIR}/`, `/${ALICE_HARNESS_VERSION_PATH}`]
  const lines = new Set(current.split(/\r?\n/))
  const missing = required.filter((line) => !lines.has(line))
  if (!missing.length) return
  const sep = current.length === 0 || current.endsWith('\n') ? '' : '\n'
  await writeFile(excludePath, `${current}${sep}${missing.join('\n')}\n`, 'utf8')
}

async function isGitRepo(workspaceDir: string): Promise<boolean> {
  if (!existsSync(join(workspaceDir, '.git'))) return false
  const res = await gitExec(['rev-parse', '--is-inside-work-tree'], workspaceDir, {
    maxBuffer: MAX_GIT_BUFFER,
    signal: AbortSignal.timeout(GIT_TIMEOUT_MS),
  })
  return res.exitCode === 0 && String(res.stdout).trim() === 'true'
}

async function hasStagedChanges(workspaceDir: string): Promise<boolean> {
  const res = await gitExec(['diff', '--cached', '--name-only'], workspaceDir, {
    maxBuffer: MAX_GIT_BUFFER,
    signal: AbortSignal.timeout(GIT_TIMEOUT_MS),
  })
  return res.exitCode === 0 && String(res.stdout).trim().length > 0
}

async function commitManagedPaths(
  workspaceDir: string,
  changedPaths: readonly string[],
  version: string,
): Promise<string | undefined> {
  if (changedPaths.length === 0) return undefined
  const gitOpts = { maxBuffer: MAX_GIT_BUFFER, signal: AbortSignal.timeout(GIT_TIMEOUT_MS) }

  const addRes = await gitExec(['add', '-A', '--', ...changedPaths], workspaceDir, gitOpts)
  if (addRes.exitCode !== 0) {
    throw new Error(`git add failed (${addRes.exitCode}): ${String(addRes.stderr).slice(0, 400)}`)
  }

  // Only commit if staging actually produced a Git diff (e.g. files might be gitignored).
  const stagedAfter = await gitExec(['diff', '--cached', '--name-only'], workspaceDir, gitOpts)
  if (stagedAfter.exitCode !== 0 || String(stagedAfter.stdout).trim().length === 0) {
    return undefined
  }

  const commitRes = await gitExec([
    '-c', 'user.email=launcher@local',
    '-c', 'user.name=OpenAlice',
    'commit', '-q', '-m', `alice-harness: sync built-in skills -> ${version}`,
  ], workspaceDir, gitOpts)
  if (commitRes.exitCode !== 0) {
    throw new Error(`git commit failed (${commitRes.exitCode}): ${String(commitRes.stderr).slice(0, 400)}`)
  }
  const headRes = await gitExec(['rev-parse', 'HEAD'], workspaceDir, gitOpts)
  return headRes.exitCode === 0 ? String(headRes.stdout).trim() : undefined
}

async function atomicWriteFile(absPath: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(absPath), { recursive: true })
  const temp = `${absPath}.${process.pid}.tmp`
  await writeFile(temp, content)
  await rename(temp, absPath)
}

export async function syncWorkspaceAliceHarness(opts: SyncAliceHarnessOptions): Promise<AliceHarnessSyncResult> {
  const { workspace, template, operationGuard, logger } = opts
  if (!existsSync(workspace.dir)) {
    throw new Error(`Workspace directory missing: ${workspace.dir}`)
  }

  const availableVersion = await (opts.sourceVersion ? opts.sourceVersion() : aliceHarnessSourceVersion())
  const installedVersion = await readVersionFile(workspace.dir)
  const config = await readAliceHarnessConfig(workspace.dir)
  const injectTools = template?.injectTools === true
  const catalog = await (opts.catalog ? opts.catalog() : aliceHarnessSkillCatalog())

  const enabledSkills = new Set<string>(
    ALICE_HARNESS_SKILLS.filter((skill) => config.skills?.[skill] ?? (injectTools || skill === 'self-scheduling')),
  )

  // Desired file map for enabled built-in skills across canonical roots.
  const desired = new Map<string, string>()
  for (const skill of catalog) {
    if (!enabledSkills.has(skill.name)) continue
    for (const root of SKILL_ROOTS) {
      for (const file of skill.files) {
        desired.set(`${root}/${skill.name}/${file.path}`, file.content)
      }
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

  const changedPaths = [...toWrite.map((item) => item.rel), ...toDelete].sort()
  if (changedPaths.length === 0 && installedVersion === availableVersion) {
    return { status: 'current', version: availableVersion }
  }

  const lease = operationGuard.acquire(workspace.id, 'alice-harness-sync')
  if (!lease) {
    return { status: 'deferred', reason: 'busy', version: availableVersion }
  }

  try {
    const gitRepo = await isGitRepo(workspace.dir)
    if (gitRepo && changedPaths.length > 0 && await hasStagedChanges(workspace.dir)) {
      return { status: 'deferred', reason: 'staged_changes', version: availableVersion }
    }

    // Apply file additions / updates.
    for (const item of toWrite) {
      const abs = join(workspace.dir, item.rel)
      // Replace symlinks cleanly instead of writing through them.
      try {
        const st = await lstat(abs)
        if (st.isSymbolicLink()) await rm(abs, { force: true })
      } catch (err) {
        if (!isENOENT(err)) throw err
      }
      await atomicWriteFile(abs, item.content)
    }

    // Apply removals (disabled built-in skills, stale files, legacy .pi/skills/<builtin>).
    for (const rel of toDelete) {
      await rm(join(workspace.dir, rel), { force: true })
    }
    if (toDelete.length > 0) {
      await removeEmptyManagedDirs(workspace.dir)
    }

    // Ensure metadata stays excluded from Git before writing metadata or committing.
    if (gitRepo) {
      await ensureExcludes(workspace.dir)
    }

    const commit = gitRepo && changedPaths.length > 0
      ? await commitManagedPaths(workspace.dir, changedPaths, availableVersion)
      : undefined

    // Persist state + baseline compatible with TemplateUpgradeManager & ProjectUpdateCoordinator.
    const appliedAt = new Date().toISOString()
    const skillVersions: Record<string, { version: string; appliedAt: string }> = {}
    for (const skill of ALICE_HARNESS_SKILLS) {
      if (enabledSkills.has(skill)) {
        skillVersions[skill] = { version: availableVersion, appliedAt }
      }
    }

    const baselineFiles: Record<string, { kind: 'file'; content: string; fingerprint: string }> = {}
    for (const [rel, content] of desired) {
      baselineFiles[rel] = { kind: 'file', content, fingerprint: sha256(content) }
    }
    await atomicWriteFile(
      join(workspace.dir, BASELINE_REL),
      await gzipAsync(Buffer.from(JSON.stringify({ schemaVersion: 1, files: baselineFiles }))),
    )

    const versionRecord: StoredVersionFile = {
      schemaVersion: 1,
      template: 'alice-harness',
      appliedVersion: availableVersion,
      appliedAt,
      skillVersions,
      source: 'upgrade',
      ...(commit ? { commit } : {}),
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
      ...(commit ? { commit } : {}),
    })

    return {
      status: 'updated',
      fromVersion: installedVersion,
      toVersion: availableVersion,
      changedPaths,
      ...(commit ? { commit } : {}),
    }
  } finally {
    lease.release()
  }
}
