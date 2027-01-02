/**
 * Managed `omp` (`oh-my-pi`) companion kit — modeled directly after Tern's
 * `app/tern/src/managed.rs` + `omp.rs` + `managed/global.rs`.
 *
 * Key invariants:
 *   1. Zero bytes bundled inside OpenAlice installers.
 *   2. Resolution order:
 *      - OpenAlice's managed binary (`<OPENALICE_HOME>/runtime/omp/bin/omp` or
 *        `omp.exe`) when `state.managed === true` and the executable exists;
 *      - User's login-shell `PATH` + standard install directories (`~/.omp/bin`,
 *        Homebrew, `~/.bun/bin`, `~/.local/bin`, etc.).
 *   3. Directory layout under `<OPENALICE_HOME>/runtime/omp/`:
 *      - `manager.json`: `{"manager":"openalice","name":"OpenAlice"}` placed two
 *        folders above `versions/<version>` so `omp`'s realpath check leaves
 *        self-updates to OpenAlice (`omp update` stands down).
 *      - `versions/<version>` (`<version>.exe` on Windows): immutable verified
 *        executables.
 *      - `bin/omp` (`bin\omp.exe` on Windows): atomic symlink (or atomic copy on
 *        Windows, renaming any running `omp.exe` aside first).
 *      - `state.json`: persisted atomically via `atomicWriteFile`.
 *   4. One-time machine offer (`claim_offer`):
 *      - Shown at most once (`state.offered === false`) unless explicitly reset:
 *        `install` when no `omp` exists on `PATH`, or `takeover` when an external
 *        `omp` from Homebrew / Bun / npm / mise / `~/.omp` is detected (never
 *        for `nix` or a git source `checkout`).
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { atomicWriteFile } from '../core/atomic-write.js'
import { runtimePath } from '../core/paths.js'
import { buildCliPath } from './spawn-env.js'

const execFileAsync = promisify(execFile)

const DEFAULT_OMP_GITHUB_API_LATEST = 'https://api.github.com/repos/can1357/oh-my-pi/releases/latest'
const KEEP_VERSIONS = 2

export type OmpInstallOrigin =
  | 'managed'
  | 'homebrew'
  | 'mise'
  | 'npm'
  | 'bun'
  | 'nix'
  | 'installer'
  | 'checkout'
  | 'other'

export type TakeoverOrigin = Exclude<OmpInstallOrigin, 'managed' | 'nix' | 'checkout'>

export type OmpOfferKind =
  | { readonly kind: 'install' }
  | {
      readonly kind: 'takeover'
      readonly origin: TakeoverOrigin
      readonly path: string
      readonly version: string | null
    }

export interface ExternalOmpInstall {
  readonly path: string
  readonly realPath: string
  readonly origin: Exclude<OmpInstallOrigin, 'managed'>
  readonly version: string | null
}

export interface ManagedOmpPersistedState {
  readonly version: 1
  readonly managed: boolean
  readonly offered: boolean
  readonly installedVersion: string | null
  readonly sha256: string | null
  readonly lastCheckedAt: string | null
}

export interface ManagedOmpStatus {
  readonly managed: boolean
  readonly offered: boolean
  readonly activePath: string | null
  readonly activeVersion: string | null
  readonly origin: OmpInstallOrigin | null
  readonly external: ExternalOmpInstall | null
  readonly offer: OmpOfferKind | null
  readonly installing: boolean
  readonly lastCheckedAt: string | null
  readonly updateAvailable: string | null
  readonly error: string | null
}

export interface OmpReleaseAssetSpec {
  readonly version: string
  readonly assetName: string
  readonly downloadUrl: string
  readonly sha256: string
}

export interface ManagedOmpOptions {
  readonly rootDir?: string
  readonly platform?: NodeJS.Platform
  readonly arch?: NodeJS.Architecture
  readonly homeDir?: string
  readonly env?: NodeJS.ProcessEnv
  readonly fetchImpl?: typeof fetch
  readonly probeVersion?: (binaryPath: string) => Promise<string | null>
}

const DEFAULT_PERSISTED_STATE: ManagedOmpPersistedState = {
  version: 1,
  managed: false,
  offered: false,
  installedVersion: null,
  sha256: null,
  lastCheckedAt: null,
}

export function defaultManagedOmpRoot(env: NodeJS.ProcessEnv = process.env): string {
  const explicitHome = env['OPENALICE_HOME']?.trim()
  if (explicitHome) return resolve(explicitHome, 'runtime', 'omp')
  return runtimePath('omp')
}

export function ompExeName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'omp.exe' : 'omp'
}

export function managedOmpBinDir(
  rootDir = defaultManagedOmpRoot(),
): string {
  return join(rootDir, 'bin')
}

export function managedOmpBinaryPath(
  rootDir = defaultManagedOmpRoot(),
  platform: NodeJS.Platform = process.platform,
): string {
  return join(managedOmpBinDir(rootDir), ompExeName(platform))
}

/**
 * Parse `omp --version` stdout (e.g. `omp/19.9.2` or `omp 19.9.2`).
 */
export function parseOmpVersionOutput(output: string): string | null {
  for (const token of output.trim().split(/\s+/)) {
    const stripped = token.startsWith('omp/')
      ? token.slice('omp/'.length)
      : token.startsWith('v') && /^\d+\.\d+\.\d+/.test(token.slice(1))
        ? token.slice(1)
        : /^\d+\.\d+\.\d+/.test(token)
          ? token
          : null
    if (stripped && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(stripped)) {
      return stripped
    }
  }
  return null
}

export function ompReleaseAssetName(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
): string {
  if (platform === 'darwin' && arch === 'arm64') return 'omp-darwin-arm64'
  if (platform === 'darwin' && arch === 'x64') return 'omp-darwin-x64'
  if (platform === 'linux' && arch === 'arm64') return 'omp-linux-arm64'
  if (platform === 'linux' && arch === 'x64') return 'omp-linux-x64'
  if (platform === 'win32' && arch === 'arm64') return 'omp-windows-arm64.exe'
  if (platform === 'win32' && arch === 'x64') return 'omp-windows-x64.exe'
  throw new Error(`Unsupported platform/architecture for managed omp: ${platform}-${arch}`)
}

export function parseSha256Sums(raw: string, assetName: string): string | null {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(trimmed)
    if (!match) continue
    const [, hash, file] = match
    if (hash && file && (file.trim() === assetName || file.trim().endsWith(`/${assetName}`))) {
      return hash.toLowerCase()
    }
  }
  return null
}

function isCheckoutBinary(realPath: string, homeDir: string): boolean {
  const normalized = realPath.replaceAll('\\', '/')
  if (
    normalized.includes('/node_modules/') ||
    normalized.startsWith('/nix/store/') ||
    normalized.startsWith('/gnu/store/') ||
    normalized.includes('/Cellar/') ||
    normalized.includes('/mise/installs/')
  ) {
    return false
  }
  const normalizedHome = resolve(homeDir)
  let current = dirname(resolve(realPath))
  while (current && current !== dirname(current)) {
    if (normalizedHome.startsWith(current)) break
    if (existsSync(join(current, '.git'))) return true
    current = dirname(current)
  }
  return false
}

/**
 * Classify how an external `omp` binary on `PATH` was installed, mirroring
 * Tern's `Origin::classify` + `checkout()` in `app/tern/src/managed/global.rs`.
 */
export function classifyOmpOrigin(
  foundPath: string,
  realPath: string,
  homeDir = homedir(),
): Exclude<OmpInstallOrigin, 'managed'> {
  if (isCheckoutBinary(realPath, homeDir)) return 'checkout'
  const p = foundPath.replaceAll('\\', '/')
  const r = realPath.replaceAll('\\', '/')
  const either = (sub: string) => p.includes(sub) || r.includes(sub)

  if (
    either('/nix/store/') ||
    either('/gnu/store/') ||
    either('/.nix-profile/') ||
    either('/nix/profiles/') ||
    either('/nix/var/nix/')
  ) {
    return 'nix'
  }
  if (either('/Cellar/') || either('/homebrew/') || either('/.linuxbrew/')) {
    return 'homebrew'
  }
  if (either('/mise/')) return 'mise'
  if (either('/.bun/')) return 'bun'
  if (
    either('/node_modules/') ||
    either('/npm/') ||
    either('/.npm-global/') ||
    either('/pnpm/')
  ) {
    return 'npm'
  }
  const normalizedHome = resolve(homeDir).replaceAll('\\', '/')
  if (
    p.startsWith(`${normalizedHome}/.omp/`) ||
    r.startsWith(`${normalizedHome}/.omp/`) ||
    either('/AppData/Local/omp/')
  ) {
    return 'installer'
  }
  return 'other'
}

function isExecutableFile(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (platform !== 'win32') {
      accessSync(filePath, constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Synchronous binary resolution used at spawn time (`ompAdapter` & readiness).
 * Prefers OpenAlice's managed `bin/omp` when present; otherwise searches the
 * augmented CLI `PATH` (including `~/.omp/bin`, Homebrew, `~/.bun/bin`).
 */
export function resolveOmpExecutableSync(
  env: NodeJS.ProcessEnv = process.env,
  opts: {
    readonly rootDir?: string
    readonly platform?: NodeJS.Platform
    readonly homeDir?: string
    readonly strictPath?: boolean
  } = {},
): { readonly path: string; readonly managed: boolean; readonly origin: OmpInstallOrigin } | null {
  const platform = opts.platform ?? process.platform
  const explicit = env['OPENALICE_MANAGED_OMP_PATH']?.trim()
  if (explicit && isExecutableFile(explicit, platform)) {
    return { path: explicit, managed: true, origin: 'managed' }
  }

  const rootDir = opts.rootDir ?? defaultManagedOmpRoot(env)
  const managedBin = managedOmpBinaryPath(rootDir, platform)
  if (isExecutableFile(managedBin, platform)) {
    return { path: managedBin, managed: true, origin: 'managed' }
  }

  const external = findExternalOmpSync(env, {
    rootDir,
    platform,
    homeDir: opts.homeDir,
    strictPath: opts.strictPath,
  })
  return external ? { path: external.path, managed: false, origin: external.origin } : null
}

export function findExternalOmpSync(
  env: NodeJS.ProcessEnv = process.env,
  opts: {
    readonly rootDir?: string
    readonly platform?: NodeJS.Platform
    readonly homeDir?: string
    readonly strictPath?: boolean
  } = {},
): Omit<ExternalOmpInstall, 'version'> | null {
  const platform = opts.platform ?? process.platform
  const homeDir = opts.homeDir ?? env['USERPROFILE'] ?? env['HOME'] ?? homedir()
  const rootDir = resolve(opts.rootDir ?? defaultManagedOmpRoot(env))
  const managedBinDir = resolve(managedOmpBinDir(rootDir))
  const exe = ompExeName(platform)

  const cliPath = opts.strictPath
    ? (env['PATH'] ?? env['Path'] ?? '')
    : buildCliPath(env, { platform })
  const extraDirs = platform === 'win32'
    ? [join(homeDir, '.omp', 'bin'), join(env['LOCALAPPDATA'] ?? join(homeDir, 'AppData', 'Local'), 'omp', 'bin')]
    : [join(homeDir, '.omp', 'bin')]

  const dirs = [...cliPath.split(delimiter), ...extraDirs]
  const seen = new Set<string>()
  for (const rawDir of dirs) {
    const dir = rawDir?.trim()
    if (!dir) continue
    const resolvedDir = resolve(dir)
    if (resolvedDir === managedBinDir || seen.has(resolvedDir)) continue
    seen.add(resolvedDir)

    const candidate = join(resolvedDir, exe)
    if (!isExecutableFile(candidate, platform)) continue
    let real = candidate
    try {
      real = realpathSync(candidate)
    } catch {
      real = candidate
    }
    if (resolve(real).startsWith(rootDir)) continue
    return {
      path: candidate,
      realPath: real,
      origin: classifyOmpOrigin(candidate, real, homeDir),
    }
  }
  return null
}

async function defaultProbeOmpVersion(binaryPath: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ['--version'], {
      timeout: 5_000,
      windowsHide: true,
    })
    return parseOmpVersionOutput(`${stdout}\n${stderr}`)
  } catch {
    return null
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.replace(/^v/, '').split('-')[0]!.split('.').map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export class ManagedOmpManager {
  private readonly rootDir: string
  private readonly platform: NodeJS.Platform
  private readonly arch: NodeJS.Architecture
  private readonly homeDir: string
  private readonly env: NodeJS.ProcessEnv
  private readonly fetchImpl: typeof fetch
  private readonly probeVersion: (binaryPath: string) => Promise<string | null>

  private readonly strictPath: boolean
  private installing = false
  private latestRemoteVersion: string | null = null
  private lastError: string | null = null
  private installPromise: Promise<ManagedOmpStatus> | null = null

  constructor(opts: ManagedOmpOptions = {}) {
    this.strictPath = opts.env !== undefined
    this.env = opts.env ?? process.env
    this.rootDir = resolve(opts.rootDir ?? defaultManagedOmpRoot(this.env))
    this.platform = opts.platform ?? process.platform
    this.arch = opts.arch ?? process.arch
    this.homeDir = opts.homeDir ?? this.env['USERPROFILE'] ?? this.env['HOME'] ?? homedir()
    this.fetchImpl = opts.fetchImpl ?? fetch
    this.probeVersion = opts.probeVersion ?? defaultProbeOmpVersion
  }

  private get statePath(): string {
    return join(this.rootDir, 'state.json')
  }

  private get managerJsonPath(): string {
    return join(this.rootDir, 'manager.json')
  }

  private get versionsDir(): string {
    return join(this.rootDir, 'versions')
  }

  private get binPath(): string {
    return managedOmpBinaryPath(this.rootDir, this.platform)
  }

  async readState(): Promise<ManagedOmpPersistedState> {
    try {
      const parsed = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<ManagedOmpPersistedState>
      if (parsed && parsed.version === 1) {
        return {
          version: 1,
          managed: Boolean(parsed.managed),
          offered: Boolean(parsed.offered),
          installedVersion: typeof parsed.installedVersion === 'string' ? parsed.installedVersion : null,
          sha256: typeof parsed.sha256 === 'string' ? parsed.sha256 : null,
          lastCheckedAt: typeof parsed.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
        }
      }
    } catch {
      // Missing or unreadable state defaults cleanly.
    }
    return { ...DEFAULT_PERSISTED_STATE }
  }

  private async writeState(next: ManagedOmpPersistedState): Promise<void> {
    await mkdir(this.rootDir, { recursive: true })
    await atomicWriteFile(this.statePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  }

  private computeOffer(
    state: ManagedOmpPersistedState,
    managedExists: boolean,
    external: ExternalOmpInstall | null,
  ): OmpOfferKind | null {
    if ((state.managed && managedExists) || state.offered) return null
    if (!external) return { kind: 'install' }
    if (external.origin === 'nix' || external.origin === 'checkout') return null
    return {
      kind: 'takeover',
      origin: external.origin,
      path: external.path,
      version: external.version,
    }
  }

  async status(): Promise<ManagedOmpStatus> {
    const state = await this.readState()
    const managedExists = isExecutableFile(this.binPath, this.platform)
    const extFound = findExternalOmpSync(this.env, {
      rootDir: this.rootDir,
      platform: this.platform,
      homeDir: this.homeDir,
      strictPath: this.strictPath,
    })
    const external: ExternalOmpInstall | null = extFound
      ? {
          ...extFound,
          version: await this.probeVersion(extFound.path),
        }
      : null

    const activeManaged = state.managed && managedExists
    const activePath = activeManaged ? this.binPath : (external?.path ?? null)
    const activeVersion = activeManaged
      ? (state.installedVersion ?? await this.probeVersion(this.binPath))
      : (external?.version ?? null)
    const origin: OmpInstallOrigin | null = activeManaged
      ? 'managed'
      : (external?.origin ?? null)

    const updateAvailable =
      activeVersion &&
      this.latestRemoteVersion &&
      compareSemver(this.latestRemoteVersion, activeVersion) > 0
        ? this.latestRemoteVersion
        : null

    return {
      managed: activeManaged,
      offered: state.offered,
      activePath,
      activeVersion,
      origin,
      external,
      offer: this.computeOffer(state, managedExists, external),
      installing: this.installing,
      lastCheckedAt: state.lastCheckedAt,
      updateAvailable,
      error: this.lastError,
    }
  }

  /**
   * Dismiss the one-time machine offer without installing managed `omp`.
   */
  async dismissOffer(): Promise<ManagedOmpStatus> {
    const state = await this.readState()
    await this.writeState({ ...state, offered: true })
    return this.status()
  }

  /**
   * Fetch latest release metadata & SHA-256 checksum from configured mirror or
   * official `can1357/oh-my-pi` GitHub Releases.
   */
  async fetchLatestReleaseSpec(): Promise<OmpReleaseAssetSpec> {
    const assetName = ompReleaseAssetName(this.platform, this.arch)
    const customManifestUrl = this.env['OPENALICE_OMP_MANIFEST_URL']?.trim()
    if (customManifestUrl) {
      const res = await this.fetchImpl(customManifestUrl)
      if (!res.ok) throw new Error(`omp manifest returned HTTP ${res.status}`)
      const manifest = await res.json() as {
        version?: string
        assets?: Record<string, { url?: string; sha256?: string }>
      }
      const entry = manifest.assets?.[assetName]
      if (!manifest.version || !entry?.url || !entry?.sha256) {
        throw new Error(`omp manifest missing ${assetName}`)
      }
      return {
        version: manifest.version.replace(/^v/, ''),
        assetName,
        downloadUrl: entry.url,
        sha256: entry.sha256.toLowerCase(),
      }
    }

    const apiUrl = this.env['OPENALICE_OMP_RELEASE_API_URL']?.trim() || DEFAULT_OMP_GITHUB_API_LATEST
    const releaseRes = await this.fetchImpl(apiUrl, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'OpenAlice-ManagedOmp' },
    })
    if (!releaseRes.ok) {
      throw new Error(`Failed to query latest omp release (HTTP ${releaseRes.status})`)
    }
    const release = await releaseRes.json() as {
      tag_name?: string
      assets?: Array<{ name?: string; browser_download_url?: string }>
    }
    const tagName = release.tag_name?.trim()
    if (!tagName) throw new Error('Latest omp release response lacked tag_name')
    const version = tagName.replace(/^v/, '')
    const assets = Array.isArray(release.assets) ? release.assets : []
    const binaryAsset = assets.find((a) => a.name === assetName)
    const sumsAsset = assets.find((a) => a.name === 'SHA256SUMS.txt')
    if (!binaryAsset?.browser_download_url) {
      throw new Error(`omp release ${tagName} has no asset ${assetName}`)
    }
    if (!sumsAsset?.browser_download_url) {
      throw new Error(`omp release ${tagName} has no SHA256SUMS.txt`)
    }

    const sumsRes = await this.fetchImpl(sumsAsset.browser_download_url, {
      headers: { 'User-Agent': 'OpenAlice-ManagedOmp' },
    })
    if (!sumsRes.ok) {
      throw new Error(`Failed to fetch omp SHA256SUMS.txt (HTTP ${sumsRes.status})`)
    }
    const sha256 = parseSha256Sums(await sumsRes.text(), assetName)
    if (!sha256) {
      throw new Error(`SHA256SUMS.txt for omp ${tagName} did not list ${assetName}`)
    }

    return {
      version,
      assetName,
      downloadUrl: binaryAsset.browser_download_url,
      sha256,
    }
  }

  /**
   * Check for updates without installing unless already managed and `installIfNewer` is true.
   */
  async checkForUpdates(opts: { readonly installIfNewer?: boolean } = {}): Promise<ManagedOmpStatus> {
    this.lastError = null
    try {
      const spec = await this.fetchLatestReleaseSpec()
      this.latestRemoteVersion = spec.version
      const state = await this.readState()
      const checkedState: ManagedOmpPersistedState = {
        ...state,
        lastCheckedAt: new Date().toISOString(),
      }
      await this.writeState(checkedState)

      if (
        opts.installIfNewer &&
        state.managed &&
        (!state.installedVersion || compareSemver(spec.version, state.installedVersion) > 0)
      ) {
        return await this.installOrUpdate(spec)
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
    }
    return this.status()
  }

  /**
   * Opt into OpenAlice-managed `omp` and install (or donor-copy) the latest
   * verified release immediately.
   */
  async installOrUpdate(preloadedSpec?: OmpReleaseAssetSpec): Promise<ManagedOmpStatus> {
    if (this.installPromise) return this.installPromise
    this.installPromise = this.performInstall(preloadedSpec).finally(() => {
      this.installPromise = null
    })
    return this.installPromise
  }

  private async performInstall(preloadedSpec?: OmpReleaseAssetSpec): Promise<ManagedOmpStatus> {
    this.installing = true
    this.lastError = null
    try {
      const spec = preloadedSpec ?? await this.fetchLatestReleaseSpec()
      this.latestRemoteVersion = spec.version

      await mkdir(this.versionsDir, { recursive: true })
      await mkdir(dirname(this.binPath), { recursive: true })

      // Write manager.json BEFORE placing the executable so omp sees OpenAlice
      // as its lifecycle owner two folders above versions/<ver>.
      await atomicWriteFile(
        this.managerJsonPath,
        `${JSON.stringify({ manager: 'openalice', name: 'OpenAlice' }, null, 2)}\n`,
      )

      const versionFileName = this.platform === 'win32' ? `${spec.version}.exe` : spec.version
      const versionTarget = join(this.versionsDir, versionFileName)

      let placed = false
      if (isExecutableFile(versionTarget, this.platform)) {
        const existingHash = await sha256File(versionTarget).catch(() => null)
        if (existingHash === spec.sha256) placed = true
      }

      // Donor check (mirrors Tern's Donor optimization): if an external omp on
      // PATH already matches the exact release SHA-256, copy it instead of
      // downloading ~370 MB over the network.
      if (!placed) {
        const ext = findExternalOmpSync(this.env, {
          rootDir: this.rootDir,
          platform: this.platform,
          homeDir: this.homeDir,
        })
        if (ext) {
          const donorHash = await sha256File(ext.realPath).catch(() => null)
          if (donorHash === spec.sha256) {
            const tmpDonor = `${versionTarget}.donor-${process.pid}.tmp`
            await copyFile(ext.realPath, tmpDonor)
            if (this.platform !== 'win32') await chmod(tmpDonor, 0o755)
            await rename(tmpDonor, versionTarget)
            placed = true
          }
        }
      }

      if (!placed) {
        const res = await this.fetchImpl(spec.downloadUrl, {
          headers: { 'User-Agent': 'OpenAlice-ManagedOmp' },
        })
        if (!res.ok) {
          throw new Error(`Downloading omp ${spec.version} failed (HTTP ${res.status})`)
        }
        const bytes = Buffer.from(await res.arrayBuffer())
        const actualHash = createHash('sha256').update(bytes).digest('hex')
        if (actualHash !== spec.sha256) {
          throw new Error(`omp SHA-256 mismatch: expected ${spec.sha256}, got ${actualHash}`)
        }
        const tmpDownload = `${versionTarget}.dl-${process.pid}.tmp`
        await writeFile(tmpDownload, bytes, { mode: 0o755 })
        if (this.platform !== 'win32') await chmod(tmpDownload, 0o755)
        await rename(tmpDownload, versionTarget)
      }

      await this.activateVersionBinary(versionTarget, versionFileName)
      await this.pruneOldVersions(versionFileName)

      await this.writeState({
        version: 1,
        managed: true,
        offered: true,
        installedVersion: spec.version,
        sha256: spec.sha256,
        lastCheckedAt: new Date().toISOString(),
      })
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
    } finally {
      this.installing = false
    }
    return this.status()
  }

  private async activateVersionBinary(versionTarget: string, versionFileName: string): Promise<void> {
    if (this.platform === 'win32') {
      const staleAside = `${this.binPath}.old-${Date.now()}`
      if (existsSync(this.binPath)) {
        await rename(this.binPath, staleAside).catch(() => rm(this.binPath, { force: true }))
      }
      const tmpCopy = `${this.binPath}.tmp-${process.pid}`
      await copyFile(versionTarget, tmpCopy)
      await rename(tmpCopy, this.binPath)
      await rm(staleAside, { force: true }).catch(() => undefined)
      return
    }

    const tmpLink = `${this.binPath}.lnk-${process.pid}-${Date.now()}`
    await rm(tmpLink, { force: true }).catch(() => undefined)
    await symlink(join('..', 'versions', versionFileName), tmpLink)
    await rename(tmpLink, this.binPath)
  }

  private async pruneOldVersions(keepCurrentFile: string): Promise<void> {
    try {
      const entries = (await readdir(this.versionsDir))
        .filter((name) => !name.endsWith('.tmp'))
        .sort((a, b) => compareSemver(b.replace(/\.exe$/i, ''), a.replace(/\.exe$/i, '')))
      const keep = new Set<string>([keepCurrentFile, ...entries.slice(0, KEEP_VERSIONS)])
      for (const entry of entries) {
        if (!keep.has(entry)) {
          await rm(join(this.versionsDir, entry), { force: true }).catch(() => undefined)
        }
      }
    } catch {
      // Best-effort pruning.
    }
  }

  /**
   * Stop managing `omp`: removes `bin/omp`, `manager.json`, and pruned binaries
   * while leaving any external user-installed `omp` untouched.
   */
  async stopManaging(): Promise<ManagedOmpStatus> {
    this.lastError = null
    await rm(this.binPath, { force: true }).catch(() => undefined)
    await rm(this.managerJsonPath, { force: true }).catch(() => undefined)
    await rm(this.versionsDir, { recursive: true, force: true }).catch(() => undefined)
    const prev = await this.readState()
    await this.writeState({
      ...prev,
      managed: false,
      offered: true,
      installedVersion: null,
      sha256: null,
    })
    return this.status()
  }
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}
