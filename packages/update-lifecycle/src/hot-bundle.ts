import {
  compareVersions,
  isVersion,
  releaseChannelMatchesVersion,
  selectRelease,
  type InstalledRelease,
  type ReleaseChannel,
} from './release-policy.js'

/**
 * Increment whenever the contract between the Native Shell (Electron main /
 * Bun standalone launcher, preload IPC, or unpacked native addons `node-pty` /
 * `dugite`) and the hot-swappable business bundle changes incompatibly.
 */
export const CURRENT_SHELL_API_VERSION = 1

export type HotBundleChannel = 'stable' | 'beta'

export interface UnsignedBundleManifest {
  schemaVersion: 1
  version: string
  channel: HotBundleChannel
  commit: string
  builtAt: string
  shellApiVersion: number
  minShellVersion: string
  nativeShellFingerprint?: string
  archiveFile: string
  archiveUrl?: string
  archiveSha256: string
  archiveSize: number
  releaseNotesUrl?: string
}

export interface BundleManifestSignature {
  algorithm: 'ed25519'
  keyId: string
  /** Base64-encoded Ed25519 signature over UTF-8 `canonicalizeBundleManifest(manifest)`. */
  value: string
}

export interface SignedBundleManifest extends UnsignedBundleManifest {
  signature: BundleManifestSignature
}

export interface HotBundleHostIdentity {
  /** Currently running business version (active hot bundle or native shell). */
  currentVersion: string
  currentChannel: InstalledRelease['channel']
  /** Immutable version of the native Electron shell or compiled CLI binary. */
  shellVersion: string
  shellApiVersion?: number
  quarantinedSha256s?: readonly string[]
}

export interface HotBundleEligibility {
  status: 'eligible' | 'current' | 'requires-native-update' | 'quarantined' | 'invalid'
  reason: string
  version?: string
}

export type HotBundlePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'ready'
  | 'applying'
  | 'current'
  | 'requires-native-update'
  | 'error'

export interface HotBundleStatus {
  phase: HotBundlePhase
  shellVersion: string
  shellApiVersion: number
  runningVersion: string
  activeBundleVersion: string | null
  stagedVersion: string | null
  availableVersion?: string
  requiresNativeUpdateVersion?: string
  releaseNotesUrl?: string
  lastCheckedAt?: string
  message?: string
}

function isSafeArchiveFileName(value: string): boolean {
  return (
    value.length > 0 &&
    value.endsWith('.tar.gz') &&
    !value.includes('..') &&
    !value.includes('/') &&
    !value.includes('\\')
  )
}

export function stripBundleManifestSignature(
  manifest: UnsignedBundleManifest | SignedBundleManifest,
): UnsignedBundleManifest {
  const out: UnsignedBundleManifest = {
    schemaVersion: manifest.schemaVersion,
    version: manifest.version,
    channel: manifest.channel,
    commit: manifest.commit,
    builtAt: manifest.builtAt,
    shellApiVersion: manifest.shellApiVersion,
    minShellVersion: manifest.minShellVersion,
    archiveFile: manifest.archiveFile,
    archiveSha256: manifest.archiveSha256.toLowerCase(),
    archiveSize: manifest.archiveSize,
  }
  if (manifest.nativeShellFingerprint !== undefined) {
    out.nativeShellFingerprint = manifest.nativeShellFingerprint
  }
  if (manifest.archiveUrl !== undefined) {
    out.archiveUrl = manifest.archiveUrl
  }
  if (manifest.releaseNotesUrl !== undefined) {
    out.releaseNotesUrl = manifest.releaseNotesUrl
  }
  return out
}

export function isValidUnsignedBundleManifest(
  value: unknown,
): value is UnsignedBundleManifest {
  if (!value || typeof value !== 'object') return false
  const m = value as Partial<UnsignedBundleManifest>
  if (m.schemaVersion !== 1) return false
  if (m.channel !== 'stable' && m.channel !== 'beta') return false
  if (typeof m.version !== 'string' || !releaseChannelMatchesVersion(m.channel, m.version)) {
    return false
  }
  if (typeof m.commit !== 'string' || !/^[a-f0-9]{7,64}$/i.test(m.commit)) return false
  if (typeof m.builtAt !== 'string' || Number.isNaN(Date.parse(m.builtAt))) return false
  if (
    typeof m.shellApiVersion !== 'number' ||
    !Number.isInteger(m.shellApiVersion) ||
    m.shellApiVersion < 1
  ) {
    return false
  }
  if (typeof m.minShellVersion !== 'string' || !isVersion(m.minShellVersion)) return false
  if (typeof m.archiveFile !== 'string' || !isSafeArchiveFileName(m.archiveFile)) return false
  if (typeof m.archiveSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(m.archiveSha256)) {
    return false
  }
  if (
    typeof m.archiveSize !== 'number' ||
    !Number.isInteger(m.archiveSize) ||
    m.archiveSize <= 0
  ) {
    return false
  }
  if (m.nativeShellFingerprint !== undefined && typeof m.nativeShellFingerprint !== 'string') {
    return false
  }
  if (m.archiveUrl !== undefined && typeof m.archiveUrl !== 'string') return false
  if (m.releaseNotesUrl !== undefined && typeof m.releaseNotesUrl !== 'string') return false
  return true
}

function sortCanonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortCanonicalValue)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) {
        sorted[key] = sortCanonicalValue(record[key])
      }
    }
    return sorted
  }
  return value
}

/**
 * Deterministic UTF-8 signing payload for Ed25519 manifest signatures.
 * Independent of property insertion order and whitespace formatting.
 */
export function canonicalizeBundleManifest(
  manifest: UnsignedBundleManifest | SignedBundleManifest,
): string {
  if (!isValidUnsignedBundleManifest(manifest)) {
    throw new Error('Cannot canonicalize invalid OpenAlice hot-bundle manifest')
  }
  const unsigned = stripBundleManifestSignature(manifest)
  return JSON.stringify(sortCanonicalValue(unsigned))
}

/**
 * Pure policy evaluation after cryptographic verification of a signed manifest.
 */
export function evaluateHotBundleCandidate(
  manifest: UnsignedBundleManifest | null | undefined,
  host: HotBundleHostIdentity,
  requestedChannel: HotBundleChannel,
  intent: 'update' | 'switch-channel' = 'update',
): HotBundleEligibility {
  if (!manifest || !isValidUnsignedBundleManifest(manifest)) {
    return { status: 'invalid', reason: 'invalid-manifest' }
  }
  if (manifest.channel !== requestedChannel) {
    return { status: 'invalid', reason: 'wrong-channel', version: manifest.version }
  }
  if (!isVersion(host.currentVersion) || !isVersion(host.shellVersion)) {
    return { status: 'invalid', reason: 'invalid-host-version', version: manifest.version }
  }

  const normalizedSha = manifest.archiveSha256.toLowerCase()
  if (host.quarantinedSha256s?.some(sha => sha.toLowerCase() === normalizedSha)) {
    return { status: 'quarantined', reason: 'quarantined-bundle', version: manifest.version }
  }

  const decision = selectRelease(
    {
      version: host.currentVersion,
      channel: host.currentChannel as ReleaseChannel | 'pinned' | 'custom' | null,
    },
    {
      channel: manifest.channel,
      version: manifest.version,
      commit: manifest.commit,
      artifactSha256: normalizedSha,
    },
    requestedChannel,
    intent,
  )

  if (decision.status === 'current') {
    return { status: 'current', reason: decision.reason, version: manifest.version }
  }
  if (decision.status === 'blocked' && decision.reason === 'older-release') {
    return { status: 'current', reason: 'older-release', version: manifest.version }
  }
  if (decision.status !== 'available') {
    return { status: 'invalid', reason: decision.reason, version: manifest.version }
  }

  // Never override a native shell that is already equal to or newer than the candidate bundle.
  if (compareVersions(manifest.version, host.shellVersion) <= 0) {
    return {
      status: 'current',
      reason: 'shell-already-newer-or-equal',
      version: manifest.version,
    }
  }

  const hostShellApiVersion = host.shellApiVersion ?? CURRENT_SHELL_API_VERSION
  if (manifest.shellApiVersion !== hostShellApiVersion) {
    return {
      status: 'requires-native-update',
      reason: 'shell-api-mismatch',
      version: manifest.version,
    }
  }
  if (compareVersions(host.shellVersion, manifest.minShellVersion) < 0) {
    return {
      status: 'requires-native-update',
      reason: 'shell-version-too-old',
      version: manifest.version,
    }
  }

  return {
    status: 'eligible',
    reason: decision.reason,
    version: manifest.version,
  }
}
