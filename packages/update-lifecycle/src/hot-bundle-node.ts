import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { acquireRuntimeLock } from '@traderalice/guardian-runtime'
import {
  canonicalizeBundleManifest,
  CURRENT_SHELL_API_VERSION,
  evaluateHotBundleCandidate,
  isValidUnsignedBundleManifest,
  stripBundleManifestSignature,
  type HotBundleChannel,
  type HotBundleHostIdentity,
  type HotBundleStatus,
  type SignedBundleManifest,
  type UnsignedBundleManifest,
} from './hot-bundle.js'
import { compareVersions, isVersion, releaseChannelForVersion } from './release-policy.js'

/**
 * Compiled-in Ed25519 public keys (`keyId -> SPKI PEM`) trusted to sign
 * OpenAlice business hot bundles. Rotate or add keys via
 * `pnpm release:bundle:keygen --key-id <id>`; verification fails closed when no
 * matching key is present.
 */
export const TRUSTED_BUNDLE_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'openalice-prod-2027-01': [
    '-----BEGIN PUBLIC KEY-----',
    // Populated by maintainer key ceremony (`pnpm release:bundle:keygen`).
    // Wait: keep empty until official key ceremony so no unbacked key is trusted;
    // see `resolveTrustedBundlePublicKeys` below.
  ].length > 2
    ? ''
    : '',
})

export function resolveTrustedBundlePublicKeys(
  override?: Readonly<Record<string, string>>,
): Record<string, string> {
  if (override) {
    return Object.fromEntries(
      Object.entries(override).filter(([, pem]) => typeof pem === 'string' && pem.trim().length > 0),
    )
  }
  const out: Record<string, string> = {}
  for (const [keyId, pem] of Object.entries(TRUSTED_BUNDLE_PUBLIC_KEYS)) {
    if (typeof pem === 'string' && pem.includes('BEGIN PUBLIC KEY')) {
      out[keyId] = pem
    }
  }
  const envJson = process.env.OPENALICE_BUNDLE_PUBLIC_KEYS_JSON?.trim()
  if (envJson) {
    const parsed = JSON.parse(envJson) as Record<string, unknown>
    for (const [keyId, pem] of Object.entries(parsed)) {
      if (typeof pem === 'string' && pem.includes('BEGIN PUBLIC KEY')) {
        out[keyId] = pem
      }
    }
  }
  const singlePem = process.env.OPENALICE_BUNDLE_PUBLIC_KEY?.trim()
  if (singlePem && singlePem.includes('BEGIN PUBLIC KEY')) {
    const keyId = process.env.OPENALICE_BUNDLE_KEY_ID?.trim() || 'env-override'
    out[keyId] = singlePem
  }
  return out
}

export interface GeneratedBundleKeyPair {
  keyId: string
  publicKeyPem: string
  privateKeyPem: string
}

export function generateBundleSigningKeyPair(
  keyId = 'openalice-2027-01',
): GeneratedBundleKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    keyId,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
}

export function signBundleManifest(
  unsigned: UnsignedBundleManifest,
  signer: { keyId: string; privateKeyPem: string },
): SignedBundleManifest {
  const clean = stripBundleManifestSignature(unsigned)
  const payload = Buffer.from(canonicalizeBundleManifest(clean), 'utf8')
  const key = createPrivateKey(signer.privateKeyPem)
  const signatureBytes = cryptoSign(null, payload, key)
  return {
    ...clean,
    signature: {
      algorithm: 'ed25519',
      keyId: signer.keyId,
      value: signatureBytes.toString('base64'),
    },
  }
}

export type BundleSignatureVerification =
  | { ok: true; manifest: SignedBundleManifest }
  | {
      ok: false
      reason:
        | 'invalid-manifest'
        | 'missing-signature'
        | 'no-trusted-public-keys'
        | 'unknown-key-id'
        | 'invalid-signature'
    }

export function verifySignedBundleManifest(
  candidate: unknown,
  trustedPublicKeys: Readonly<Record<string, string>> = resolveTrustedBundlePublicKeys(),
): BundleSignatureVerification {
  if (!isValidUnsignedBundleManifest(candidate)) {
    return { ok: false, reason: 'invalid-manifest' }
  }
  const signed = candidate as Partial<SignedBundleManifest>
  const sig = signed.signature
  if (
    !sig ||
    sig.algorithm !== 'ed25519' ||
    typeof sig.keyId !== 'string' ||
    sig.keyId.trim().length === 0 ||
    typeof sig.value !== 'string' ||
    sig.value.trim().length === 0
  ) {
    return { ok: false, reason: 'missing-signature' }
  }

  const keyEntries = Object.keys(trustedPublicKeys)
  if (keyEntries.length === 0) {
    return { ok: false, reason: 'no-trusted-public-keys' }
  }
  const publicKeyPem = trustedPublicKeys[sig.keyId]
  if (!publicKeyPem) {
    return { ok: false, reason: 'unknown-key-id' }
  }

  try {
    const payload = Buffer.from(canonicalizeBundleManifest(candidate), 'utf8')
    const signatureBytes = Buffer.from(sig.value, 'base64')
    const verified = cryptoVerify(null, payload, createPublicKey(publicKeyPem), signatureBytes)
    if (!verified) return { ok: false, reason: 'invalid-signature' }
    return {
      ok: true,
      manifest: {
        ...stripBundleManifestSignature(candidate),
        signature: {
          algorithm: 'ed25519',
          keyId: sig.keyId,
          value: sig.value,
        },
      },
    }
  } catch {
    return { ok: false, reason: 'invalid-signature' }
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

// ---------------------------------------------------------------------------
// Deterministic POSIX ustar / PAX `.tar.gz` packer & traversal-safe unpacker
// ---------------------------------------------------------------------------

export interface TarFileInput {
  /** Normalized POSIX relative path inside archive (e.g. `dist/bundle-main.mjs`). */
  path: string
  data: Uint8Array
  mode?: number
}

function normalizeArchiveEntryPath(rawPath: string): string {
  const trimmed = rawPath.replace(/\0+$/, '')
  if (!trimmed || trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) {
    throw new Error(`Unsafe tar entry path: ${rawPath}`)
  }
  if (trimmed.includes('\\')) {
    throw new Error(`Backslash not allowed in tar entry path: ${rawPath}`)
  }
  const parts = trimmed.split('/').filter(part => part.length > 0 && part !== '.')
  if (parts.length === 0 || parts.some(part => part === '..')) {
    throw new Error(`Path traversal rejected in tar entry: ${rawPath}`)
  }
  return parts.join('/')
}

function writeOctalField(buf: Buffer, offset: number, length: number, value: number): void {
  const str = value.toString(8).padStart(length - 1, '0')
  if (str.length > length - 1) {
    throw new Error(`Tar numeric value ${value} overflows ${length}-byte octal field`)
  }
  buf.write(str, offset, length - 1, 'ascii')
  buf[offset + length - 1] = 0
}

function buildTarHeader(params: {
  name: string
  prefix?: string
  mode: number
  size: number
  typeflag: string
}): Buffer {
  const header = Buffer.alloc(512, 0)
  header.write(params.name, 0, Math.min(Buffer.byteLength(params.name), 100), 'utf8')
  writeOctalField(header, 100, 8, params.mode & 0o7777)
  writeOctalField(header, 108, 8, 0) // uid = 0
  writeOctalField(header, 116, 8, 0) // gid = 0
  writeOctalField(header, 124, 12, params.size)
  writeOctalField(header, 136, 12, 0) // mtime = 0 for deterministic archives
  header.fill(0x20, 148, 156) // checksum placeholder spaces
  header.write(params.typeflag, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  if (params.prefix) {
    header.write(params.prefix, 345, Math.min(Buffer.byteLength(params.prefix), 155), 'utf8')
  }
  let sum = 0
  for (let i = 0; i < 512; i++) sum += header[i]
  const chk = sum.toString(8).padStart(6, '0')
  header.write(chk, 148, 6, 'ascii')
  header[154] = 0
  header[155] = 0x20
  return header
}

function encodePaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  const bodyBytes = Buffer.byteLength(body, 'utf8')
  let digits = String(bodyBytes).length
  let total = bodyBytes + digits
  if (String(total).length > digits) {
    digits = String(total).length
    total = bodyBytes + digits
  }
  return Buffer.from(`${total}${body}`, 'utf8')
}

function padTo512(bytes: Uint8Array): Buffer {
  const rem = bytes.byteLength % 512
  if (rem === 0) return Buffer.from(bytes)
  const out = Buffer.alloc(bytes.byteLength + (512 - rem), 0)
  out.set(bytes, 0)
  return out
}

function splitUstarPath(entryPath: string): { name: string; prefix: string } | null {
  if (!/^[\x20-\x7e]+$/.test(entryPath)) return null
  if (Buffer.byteLength(entryPath) <= 100) return { name: entryPath, prefix: '' }
  const idx = entryPath.lastIndexOf('/', 155)
  if (idx <= 0) return null
  const prefix = entryPath.slice(0, idx)
  const name = entryPath.slice(idx + 1)
  if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) {
    return { name, prefix }
  }
  return null
}

/**
 * Pack files into a bit-for-bit deterministic `.tar.gz` archive across OSes.
 */
export function createDeterministicTarGz(inputs: readonly TarFileInput[]): Buffer {
  const sorted = [...inputs]
    .map(item => ({
      path: normalizeArchiveEntryPath(item.path),
      data: item.data,
      mode: item.mode ?? 0o644,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const chunks: Buffer[] = []
  const seenPaths = new Set<string>()
  for (const entry of sorted) {
    if (seenPaths.has(entry.path)) {
      throw new Error(`Duplicate tar entry path: ${entry.path}`)
    }
    seenPaths.add(entry.path)

    const split = splitUstarPath(entry.path)
    if (!split) {
      const paxPayload = encodePaxRecord('path', entry.path)
      chunks.push(
        buildTarHeader({
          name: `PaxHeader/${posix.basename(entry.path).slice(0, 80)}`,
          mode: 0o644,
          size: paxPayload.byteLength,
          typeflag: 'x',
        }),
        padTo512(paxPayload),
      )
    }

    chunks.push(
      buildTarHeader({
        name: split ? split.name : entry.path.slice(-100),
        prefix: split?.prefix,
        mode: entry.mode,
        size: entry.data.byteLength,
        typeflag: '0',
      }),
    )
    if (entry.data.byteLength > 0) {
      chunks.push(padTo512(entry.data))
    }
  }

  // Two 512-byte zero blocks mark end-of-archive.
  chunks.push(Buffer.alloc(1024, 0))
  const tarBytes = Buffer.concat(chunks)
  const gz = Buffer.from(gzipSync(tarBytes, { level: 9 }))
  // Normalize RFC 1952 gzip header mtime (bytes 4..7) and OS byte (byte 9 = 255).
  if (gz.byteLength >= 10 && gz[0] === 0x1f && gz[1] === 0x8b) {
    gz[4] = 0
    gz[5] = 0
    gz[6] = 0
    gz[7] = 0
    gz[9] = 0xff
  }
  return gz
}

function parseOctalOrBase256(field: Uint8Array): number {
  if (field.length > 0 && (field[0] & 0x80) !== 0) {
    let val = 0n
    for (let i = 1; i < field.length; i++) {
      val = (val << 8n) | BigInt(field[i])
    }
    if (field[0] !== 0x80) {
      throw new Error('Unsupported base-256 tar header size')
    }
    return Number(val)
  }
  const text = Buffer.from(field)
    .toString('ascii')
    .replace(/\0.*$/, '')
    .trim()
  if (!text) return 0
  if (!/^[0-7]+$/.test(text)) {
    throw new Error(`Invalid tar octal field: ${text}`)
  }
  return Number.parseInt(text, 8)
}

function parsePaxHeaders(payload: Uint8Array): Record<string, string> {
  const text = Buffer.from(payload).toString('utf8')
  const out: Record<string, string> = {}
  let cursor = 0
  while (cursor < text.length) {
    const spaceIdx = text.indexOf(' ', cursor)
    if (spaceIdx === -1) break
    const byteLen = Number.parseInt(text.slice(cursor, spaceIdx), 10)
    if (!Number.isFinite(byteLen) || byteLen <= 0) {
      throw new Error('Malformed PAX extended header length')
    }
    // Slice by UTF-8 byte length from the raw buffer.
    const prefixByteStart = Buffer.byteLength(text.slice(0, cursor), 'utf8')
    const record = Buffer.from(payload.subarray(prefixByteStart, prefixByteStart + byteLen)).toString('utf8')
    const recordSpace = record.indexOf(' ')
    const body = record.slice(recordSpace + 1).replace(/\n$/, '')
    const eqIdx = body.indexOf('=')
    if (eqIdx > 0) {
      out[body.slice(0, eqIdx)] = body.slice(eqIdx + 1)
    }
    cursor += record.length
  }
  return out
}

/**
 * Safely extract a `.tar.gz` archive into `destDir`.
 * Rejects path traversal (`..`, absolute paths), symlinks, hardlinks, devices, and FIFOs.
 */
export async function extractTarGzSafe(
  archiveBytes: Uint8Array,
  destDir: string,
): Promise<string[]> {
  const resolvedDest = resolve(destDir)
  await mkdir(resolvedDest, { recursive: true })
  const tar = gunzipSync(archiveBytes)
  if (tar.byteLength % 512 !== 0) {
    throw new Error('Truncated or malformed tar stream')
  }

  const extractedFiles: string[] = []
  let offset = 0
  let pendingPaxPath: string | null = null
  let pendingPaxSize: number | null = null

  while (offset + 512 <= tar.byteLength) {
    const header = tar.subarray(offset, offset + 512)
    offset += 512

    let allZero = true
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) continue

    const rawName = Buffer.from(header.subarray(0, 100)).toString('utf8').replace(/\0.*$/, '')
    const rawPrefix = Buffer.from(header.subarray(345, 500)).toString('utf8').replace(/\0.*$/, '')
    const mode = parseOctalOrBase256(header.subarray(100, 108))
    const headerSize = parseOctalOrBase256(header.subarray(124, 136))
    const size = pendingPaxSize ?? headerSize
    const typeByte = header[156]
    const typeflag = typeByte === 0 ? '0' : String.fromCharCode(typeByte)

    if (!Number.isFinite(size) || size < 0 || offset + size > tar.byteLength) {
      throw new Error('Tar entry exceeds archive bounds')
    }
    const payload = tar.subarray(offset, offset + size)
    const paddedBlocks = Math.ceil(size / 512) * 512
    offset += paddedBlocks

    if (typeflag === 'x') {
      const pax = parsePaxHeaders(payload)
      if (pax.path) pendingPaxPath = pax.path
      if (pax.size) pendingPaxSize = Number.parseInt(pax.size, 10)
      continue
    }
    if (typeflag === 'L') {
      pendingPaxPath = Buffer.from(payload).toString('utf8').replace(/\0+$/, '')
      continue
    }

    const combinedName = pendingPaxPath ?? (rawPrefix ? `${rawPrefix}/${rawName}` : rawName)
    pendingPaxPath = null
    pendingPaxSize = null

    if (typeflag !== '0' && typeflag !== '5') {
      throw new Error(`Disallowed tar entry type '${typeflag}' for ${combinedName}`)
    }

    const cleanRel = normalizeArchiveEntryPath(combinedName)
    const targetPath = resolve(resolvedDest, ...cleanRel.split('/'))
    if (targetPath !== resolvedDest && !targetPath.startsWith(resolvedDest + sep)) {
      throw new Error(`Tar entry escaped destination root: ${combinedName}`)
    }

    if (typeflag === '5') {
      await mkdir(targetPath, { recursive: true })
    } else {
      await mkdir(dirname(targetPath), { recursive: true })
      const executable = (mode & 0o111) !== 0
      await writeFile(targetPath, payload, { mode: executable ? 0o755 : 0o644 })
      extractedFiles.push(cleanRel)
    }
  }

  return extractedFiles
}

// ---------------------------------------------------------------------------
// Native Shell Fingerprint (Fast-Lane vs Slow-Lane CI Gate)
// ---------------------------------------------------------------------------

function walkDeterministicFiles(
  rootDir: string,
  predicate: (relPosix: string) => boolean,
): string[] {
  if (!existsSync(rootDir)) return []
  const results: string[] = []
  const stack = [rootDir]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name.startsWith('.')
      ) {
        continue
      }
      const full = join(current, entry.name)
      const relPosix = relative(rootDir, full).split(sep).join('/')
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile() && predicate(relPosix)) {
        results.push(full)
      }
    }
  }
  return results.sort()
}

export interface NativeShellFingerprintResult {
  fingerprint: string
  shellApiVersion: number
  inputs: Record<string, string>
}

/**
 * Deterministic SHA-256 over every file and dependency constraint that affects
 * the compiled Electron shell (`OpenAlice.app` / NSIS installer) or standalone
 * Bun launcher (`bin/openalice`). When this fingerprint matches the latest
 * shipped native shell tag, a release is 100% Fast-Lane Hot-Bundle eligible.
 */
export function computeNativeShellFingerprint(repoRoot: string): NativeShellFingerprintResult {
  const root = resolve(repoRoot)
  const inputs: Record<string, string> = {
    'abi:shellApiVersion': String(CURRENT_SHELL_API_VERSION),
  }

  const desktopFiles = walkDeterministicFiles(
    join(root, 'apps', 'desktop'),
    rel => !rel.endsWith('.spec.ts') && !rel.endsWith('.test.ts'),
  )
  const buildFiles = walkDeterministicFiles(join(root, 'build'), () => true)
  const explicitFiles = [
    'packages/cli/bin/openalice-bun.ts',
    'packages/cli/src/bun-standalone.mjs',
    'scripts/cli/build-bun-release.ts',
    'scripts/desktop/desktop-after-pack.mjs',
    'scripts/desktop/vendor-managed-runtime.mjs',
  ]
    .map(rel => join(root, ...rel.split('/')))
    .filter(full => existsSync(full) && statSync(full).isFile())

  for (const full of [...desktopFiles, ...buildFiles, ...explicitFiles]) {
    const relPosix = relative(root, full).split(sep).join('/')
    inputs[`file:${relPosix}`] = sha256Hex(readFileSync(full))
  }

  const pkgPath = join(root, 'package.json')
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>
      build?: unknown
    }
    const nativeSubset = {
      dependencies: {
        'node-pty': pkg.dependencies?.['node-pty'] ?? null,
        dugite: pkg.dependencies?.dugite ?? null,
        'electron-updater': pkg.dependencies?.['electron-updater'] ?? null,
      },
      build: pkg.build ?? null,
    }
    inputs['manifest:package.json#native'] = sha256Hex(
      Buffer.from(JSON.stringify(nativeSubset), 'utf8'),
    )
  }

  const sortedEntries = Object.entries(inputs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const digest = createHash('sha256')
  for (const [key, hash] of sortedEntries) {
    digest.update(`${key}=${hash}\n`)
  }
  return {
    fingerprint: digest.digest('hex'),
    shellApiVersion: CURRENT_SHELL_API_VERSION,
    inputs: Object.fromEntries(sortedEntries),
  }
}

// ---------------------------------------------------------------------------
// Client HotBundleStore (Atomic Staging, Boot Selection, Watchdog Quarantine)
// ---------------------------------------------------------------------------

export interface HotBundleStateRecord {
  schemaVersion: 1
  activeVersion: string | null
  stagedVersion: string | null
  lastGoodVersion: string | null
  bootingVersion: string | null
  bootAttemptStartedAt: string | null
  quarantinedSha256s: string[]
  quarantinedVersions: Record<string, { sha256: string; reason: string; at: string }>
  lastCheck?: {
    checkedAt: string
    channel: HotBundleChannel
    availableVersion?: string
    requiresNativeUpdateVersion?: string
    releaseNotesUrl?: string
    error?: string
  }
}

export interface ResolvedHotBundle {
  version: string
  rootDir: string
  aliceEntry: string
  connectorEntry: string
  uiRoot: string
  manifest: SignedBundleManifest
}

const BUNDLE_MANIFEST_RECEIPT = '.bundle-manifest.json'

function emptyStateRecord(): HotBundleStateRecord {
  return {
    schemaVersion: 1,
    activeVersion: null,
    stagedVersion: null,
    lastGoodVersion: null,
    bootingVersion: null,
    bootAttemptStartedAt: null,
    quarantinedSha256s: [],
    quarantinedVersions: {},
  }
}

export interface DiscoverAndStageOptions {
  baseUrl: string
  channel: HotBundleChannel
  host: Omit<HotBundleHostIdentity, 'quarantinedSha256s'>
  intent?: 'update' | 'switch-channel'
  fetchImpl?: typeof fetch
  trustedPublicKeys?: Readonly<Record<string, string>>
  onDownloading?: (manifest: SignedBundleManifest) => void
}

export type DiscoverAndStageResult =
  | { status: 'staged'; manifest: SignedBundleManifest }
  | { status: 'already-staged'; manifest: SignedBundleManifest }
  | { status: 'current'; manifest: SignedBundleManifest; reason: string }
  | { status: 'requires-native-update'; manifest: SignedBundleManifest; reason: string }
  | { status: 'quarantined'; manifest: SignedBundleManifest; reason: string }
  | { status: 'no-feed' }

export class HotBundleStore {
  readonly rootDir: string
  readonly versionsDir: string
  readonly statePath: string
  readonly lockPath: string

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir)
    this.versionsDir = join(this.rootDir, 'versions')
    this.statePath = join(this.rootDir, 'state.json')
    this.lockPath = join(this.rootDir, 'state.lock')
  }

  private async locked<T>(action: () => Promise<T>): Promise<T> {
    await mkdir(this.rootDir, { recursive: true })
    const lease = await acquireRuntimeLock(this.lockPath, { launcher: 'hot-bundle-store' })
    try {
      return await action()
    } finally {
      await lease.release()
    }
  }

  async readState(): Promise<HotBundleStateRecord> {
    try {
      const raw = JSON.parse(await readFile(this.statePath, 'utf8')) as Partial<HotBundleStateRecord>
      if (raw.schemaVersion !== 1) return emptyStateRecord()
      return {
        schemaVersion: 1,
        activeVersion: typeof raw.activeVersion === 'string' ? raw.activeVersion : null,
        stagedVersion: typeof raw.stagedVersion === 'string' ? raw.stagedVersion : null,
        lastGoodVersion: typeof raw.lastGoodVersion === 'string' ? raw.lastGoodVersion : null,
        bootingVersion: typeof raw.bootingVersion === 'string' ? raw.bootingVersion : null,
        bootAttemptStartedAt:
          typeof raw.bootAttemptStartedAt === 'string' ? raw.bootAttemptStartedAt : null,
        quarantinedSha256s: Array.isArray(raw.quarantinedSha256s)
          ? raw.quarantinedSha256s.filter((x): x is string => typeof x === 'string')
          : [],
        quarantinedVersions:
          raw.quarantinedVersions && typeof raw.quarantinedVersions === 'object'
            ? raw.quarantinedVersions
            : {},
        lastCheck: raw.lastCheck,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyStateRecord()
      return emptyStateRecord()
    }
  }

  private async writeState(state: HotBundleStateRecord): Promise<void> {
    await mkdir(this.rootDir, { recursive: true })
    const temp = `${this.statePath}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, JSON.stringify(state, null, 2) + '\n', 'utf8')
      await rename(temp, this.statePath)
    } finally {
      await rm(temp, { force: true })
    }
  }

  private loadValidatedBundleSync(
    version: string,
    trustedPublicKeys?: Readonly<Record<string, string>>,
  ): ResolvedHotBundle | null {
    if (!isVersion(version)) return null
    const dir = join(this.versionsDir, version)
    const receiptPath = join(dir, BUNDLE_MANIFEST_RECEIPT)
    const pkgPath = join(dir, 'package.json')
    const aliceEntry = join(dir, 'dist', 'bundle-main.mjs')
    const connectorEntry = join(dir, 'services', 'connector', 'dist', 'connector.cjs')
    const uiIndex = join(dir, 'ui', 'dist', 'index.html')

    if (
      !existsSync(receiptPath) ||
      !existsSync(pkgPath) ||
      !existsSync(aliceEntry) ||
      !existsSync(connectorEntry) ||
      !existsSync(uiIndex)
    ) {
      return null
    }

    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; version?: string }
      if (pkg.name !== 'open-alice' || pkg.version !== version) return null
      const manifestRaw = JSON.parse(readFileSync(receiptPath, 'utf8')) as unknown
      const keys = resolveTrustedBundlePublicKeys(trustedPublicKeys)
      const verified = verifySignedBundleManifest(manifestRaw, keys)
      if (!verified.ok || verified.manifest.version !== version) return null
      return {
        version,
        rootDir: dir,
        aliceEntry,
        connectorEntry,
        uiRoot: join(dir, 'ui', 'dist'),
        manifest: verified.manifest,
      }
    } catch {
      return null
    }
  }

  private isBundleCompatibleWithHost(
    bundle: ResolvedHotBundle,
    host: { shellVersion: string; shellApiVersion: number },
    quarantinedSha256s: readonly string[],
  ): boolean {
    if (!isVersion(host.shellVersion)) return false
    const sha = bundle.manifest.archiveSha256.toLowerCase()
    if (quarantinedSha256s.some(q => q.toLowerCase() === sha)) return false
    if (bundle.manifest.shellApiVersion !== host.shellApiVersion) return false
    if (compareVersions(host.shellVersion, bundle.manifest.minShellVersion) < 0) return false
    // Native shell upgrade precedence: if the host binary/DMG was upgraded to >= bundle.version,
    // stand down the hot bundle and run the newer factory runtime.
    if (compareVersions(bundle.version, host.shellVersion) <= 0) return false
    return true
  }

  private recordQuarantine(
    state: HotBundleStateRecord,
    version: string,
    reason: string,
  ): void {
    let sha256 = 'unknown'
    try {
      const receipt = JSON.parse(
        readFileSync(join(this.versionsDir, version, BUNDLE_MANIFEST_RECEIPT), 'utf8'),
      ) as { archiveSha256?: string }
      if (typeof receipt.archiveSha256 === 'string') {
        sha256 = receipt.archiveSha256.toLowerCase()
      }
    } catch {
      // Best-effort receipt lookup when quarantining a broken directory.
    }
    if (sha256 !== 'unknown' && !state.quarantinedSha256s.includes(sha256)) {
      state.quarantinedSha256s.push(sha256)
    }
    state.quarantinedVersions[version] = {
      sha256,
      reason,
      at: new Date().toISOString(),
    }
  }

  /**
   * Verify Ed25519 signature, SHA-256 digest, eligibility, and required payload
   * entries, then atomically stage `<versions>/<version>/` for hot reload or next boot.
   */
  async stageArchive(params: {
    manifest: unknown
    archiveBytes: Uint8Array
    host: Omit<HotBundleHostIdentity, 'quarantinedSha256s'>
    requestedChannel: HotBundleChannel
    intent?: 'update' | 'switch-channel'
    trustedPublicKeys?: Readonly<Record<string, string>>
  }): Promise<ResolvedHotBundle> {
    const keys = resolveTrustedBundlePublicKeys(params.trustedPublicKeys)
    const verified = verifySignedBundleManifest(params.manifest, keys)
    if (!verified.ok) {
      throw new Error(`Hot-bundle signature verification failed: ${verified.reason}`)
    }
    const manifest = verified.manifest

    if (params.archiveBytes.byteLength !== manifest.archiveSize) {
      throw new Error(
        `Hot-bundle size mismatch: expected ${manifest.archiveSize}, got ${params.archiveBytes.byteLength}`,
      )
    }
    const actualSha = sha256Hex(params.archiveBytes)
    if (actualSha !== manifest.archiveSha256.toLowerCase()) {
      throw new Error(
        `Hot-bundle SHA-256 mismatch: expected ${manifest.archiveSha256}, got ${actualSha}`,
      )
    }

    return this.locked(async () => {
      const state = await this.readState()
      const eligibility = evaluateHotBundleCandidate(
        manifest,
        {
          ...params.host,
          quarantinedSha256s: state.quarantinedSha256s,
        },
        params.requestedChannel,
        params.intent ?? 'update',
      )
      if (eligibility.status !== 'eligible') {
        throw new Error(
          `Hot-bundle ${manifest.version} is not eligible (${eligibility.status}: ${eligibility.reason})`,
        )
      }

      await mkdir(this.versionsDir, { recursive: true })
      const tempDir = join(this.versionsDir, `.staging-${manifest.version}-${randomUUID()}`)
      const finalDir = join(this.versionsDir, manifest.version)
      try {
        await extractTarGzSafe(params.archiveBytes, tempDir)
        await writeFile(
          join(tempDir, BUNDLE_MANIFEST_RECEIPT),
          JSON.stringify(manifest, null, 2) + '\n',
          'utf8',
        )
        await rm(finalDir, { recursive: true, force: true })
        await rename(tempDir, finalDir)
      } finally {
        await rm(tempDir, { recursive: true, force: true })
      }

      const resolved = this.loadValidatedBundleSync(manifest.version, keys)
      if (!resolved) {
        await rm(finalDir, { recursive: true, force: true })
        throw new Error(
          `Extracted hot-bundle ${manifest.version} is missing required OpenAlice runtime files`,
        )
      }

      state.stagedVersion = manifest.version
      await this.writeState(state)
      return resolved
    })
  }

  /**
   * Read-only inspection of the bundle that is currently active (or staged for
   * next boot) and compatible with `shellVersion`, without mutating boot state.
   */
  async peekEffectiveBundle(params: {
    shellVersion: string
    shellApiVersion?: number
    trustedPublicKeys?: Readonly<Record<string, string>>
  }): Promise<ResolvedHotBundle | null> {
    const shellApiVersion = params.shellApiVersion ?? CURRENT_SHELL_API_VERSION
    const host = { shellVersion: params.shellVersion, shellApiVersion }
    const state = await this.readState()
    for (const candidateVersion of [state.stagedVersion, state.activeVersion, state.lastGoodVersion]) {
      if (!candidateVersion) continue
      const loaded = this.loadValidatedBundleSync(candidateVersion, params.trustedPublicKeys)
      if (loaded && this.isBundleCompatibleWithHost(loaded, host, state.quarantinedSha256s)) {
        return loaded
      }
    }
    return null
  }

  /**
   * Select the business bundle to boot on process startup:
   * - Quarantines any leftover `bootingVersion` that crashed before `markBootHealthy()`
   * - Auto-promotes a compatible `stagedVersion`
   * - Automatically stands down if the Native Shell was upgraded to `>= bundle.version`
   */
  async selectBootBundle(params: {
    shellVersion: string
    shellApiVersion?: number
    trustedPublicKeys?: Readonly<Record<string, string>>
  }): Promise<ResolvedHotBundle | null> {
    const shellApiVersion = params.shellApiVersion ?? CURRENT_SHELL_API_VERSION
    const host = { shellVersion: params.shellVersion, shellApiVersion }
    return this.locked(async () => {
      const state = await this.readState()
      let mutated = false

      if (state.bootingVersion) {
        const crashed = state.bootingVersion
        this.recordQuarantine(state, crashed, 'previous-boot-crashed')
        if (state.stagedVersion === crashed) state.stagedVersion = null
        state.activeVersion =
          state.lastGoodVersion && state.lastGoodVersion !== crashed
            ? state.lastGoodVersion
            : null
        state.bootingVersion = null
        state.bootAttemptStartedAt = null
        mutated = true
      }

      if (state.stagedVersion) {
        const staged = this.loadValidatedBundleSync(state.stagedVersion, params.trustedPublicKeys)
        if (staged && this.isBundleCompatibleWithHost(staged, host, state.quarantinedSha256s)) {
          state.activeVersion = staged.version
        }
        state.stagedVersion = null
        mutated = true
      }

      if (state.activeVersion) {
        const active = this.loadValidatedBundleSync(state.activeVersion, params.trustedPublicKeys)
        if (active && this.isBundleCompatibleWithHost(active, host, state.quarantinedSha256s)) {
          state.bootingVersion = active.version
          state.bootAttemptStartedAt = new Date().toISOString()
          await this.writeState(state)
          return active
        }

        // Active version is incompatible (e.g. native shell upgraded) or corrupted; try lastGoodVersion.
        if (state.lastGoodVersion && state.lastGoodVersion !== state.activeVersion) {
          const fallback = this.loadValidatedBundleSync(
            state.lastGoodVersion,
            params.trustedPublicKeys,
          )
          if (
            fallback &&
            this.isBundleCompatibleWithHost(fallback, host, state.quarantinedSha256s)
          ) {
            state.activeVersion = fallback.version
            state.bootingVersion = fallback.version
            state.bootAttemptStartedAt = new Date().toISOString()
            await this.writeState(state)
            return fallback
          }
        }

        state.activeVersion = null
        mutated = true
      }

      if (mutated) {
        await this.writeState(state)
      }
      return null
    })
  }

  /**
   * Promote a staged bundle immediately for a live 1-second hot reload while
   * preserving `lastGoodVersion` for instant watchdog rollback if boot fails.
   */
  async activateStagedForHotReload(params: {
    shellVersion: string
    shellApiVersion?: number
    trustedPublicKeys?: Readonly<Record<string, string>>
  }): Promise<ResolvedHotBundle> {
    const shellApiVersion = params.shellApiVersion ?? CURRENT_SHELL_API_VERSION
    const host = { shellVersion: params.shellVersion, shellApiVersion }
    return this.locked(async () => {
      const state = await this.readState()
      if (!state.stagedVersion) {
        throw new Error('No staged hot bundle is waiting to be applied')
      }
      const staged = this.loadValidatedBundleSync(state.stagedVersion, params.trustedPublicKeys)
      if (!staged || !this.isBundleCompatibleWithHost(staged, host, state.quarantinedSha256s)) {
        state.stagedVersion = null
        await this.writeState(state)
        throw new Error('Staged hot bundle is no longer compatible with this native shell')
      }
      state.activeVersion = staged.version
      state.stagedVersion = null
      state.bootingVersion = staged.version
      state.bootAttemptStartedAt = new Date().toISOString()
      await this.writeState(state)
      return staged
    })
  }

  /**
   * Mark `version` healthy after `/api/health` (`waitForAliceReady`) succeeds
   * and garbage-collect unreferenced bundle directories.
   */
  async markBootHealthy(version: string): Promise<void> {
    await this.locked(async () => {
      const state = await this.readState()
      state.activeVersion = version
      state.lastGoodVersion = version
      if (state.bootingVersion === version) {
        state.bootingVersion = null
        state.bootAttemptStartedAt = null
      }
      await this.writeState(state)
      await this.pruneUnusedVersions(state)
    })
  }

  /**
   * Same-launch boot watchdog handler: quarantines `failedVersion` and returns
   * `lastGoodVersion` (if valid) or `null` (factory runtime) so the host can
   * immediately respawn without crashing the user's launch.
   */
  async rollbackFailedBoot(params: {
    failedVersion: string
    reason: string
    shellVersion: string
    shellApiVersion?: number
    trustedPublicKeys?: Readonly<Record<string, string>>
  }): Promise<ResolvedHotBundle | null> {
    const shellApiVersion = params.shellApiVersion ?? CURRENT_SHELL_API_VERSION
    const host = { shellVersion: params.shellVersion, shellApiVersion }
    return this.locked(async () => {
      const state = await this.readState()
      this.recordQuarantine(state, params.failedVersion, params.reason)
      if (state.stagedVersion === params.failedVersion) state.stagedVersion = null
      state.bootingVersion = null
      state.bootAttemptStartedAt = null

      if (state.lastGoodVersion && state.lastGoodVersion !== params.failedVersion) {
        const fallback = this.loadValidatedBundleSync(
          state.lastGoodVersion,
          params.trustedPublicKeys,
        )
        if (
          fallback &&
          this.isBundleCompatibleWithHost(fallback, host, state.quarantinedSha256s)
        ) {
          state.activeVersion = fallback.version
          state.bootingVersion = fallback.version
          state.bootAttemptStartedAt = new Date().toISOString()
          await this.writeState(state)
          return fallback
        }
      }

      state.activeVersion = null
      await this.writeState(state)
      return null
    })
  }

  private async pruneUnusedVersions(state: HotBundleStateRecord): Promise<void> {
    if (!existsSync(this.versionsDir)) return
    const keep = new Set(
      [state.activeVersion, state.stagedVersion, state.lastGoodVersion].filter(
        (v): v is string => typeof v === 'string' && v.length > 0,
      ),
    )
    const entries = await readdir(this.versionsDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.staging-')) continue
      if (!keep.has(entry.name)) {
        await rm(join(this.versionsDir, entry.name), { recursive: true, force: true })
      }
    }
  }

  async getStatus(params: {
    shellVersion: string
    runningVersion: string
    shellApiVersion?: number
  }): Promise<HotBundleStatus> {
    const shellApiVersion = params.shellApiVersion ?? CURRENT_SHELL_API_VERSION
    const state = await this.readState()
    const phase = state.stagedVersion
      ? 'ready'
      : state.lastCheck?.error
        ? 'error'
        : state.lastCheck?.requiresNativeUpdateVersion
          ? 'requires-native-update'
          : state.lastCheck
            ? 'current'
            : 'idle'
    return {
      phase,
      shellVersion: params.shellVersion,
      shellApiVersion,
      runningVersion: params.runningVersion,
      activeBundleVersion: state.activeVersion,
      stagedVersion: state.stagedVersion,
      availableVersion: state.stagedVersion ?? state.lastCheck?.availableVersion,
      requiresNativeUpdateVersion: state.lastCheck?.requiresNativeUpdateVersion,
      releaseNotesUrl: state.lastCheck?.releaseNotesUrl,
      lastCheckedAt: state.lastCheck?.checkedAt,
      message: state.lastCheck?.error,
    }
  }

  /**
   * Discover `<baseUrl>/bundles/<channel>/manifest.json`, verify Ed25519 signature,
   * evaluate ABI/SemVer compatibility, and download + stage when eligible.
   */
  async discoverAndStage(opts: DiscoverAndStageOptions): Promise<DiscoverAndStageResult> {
    const fetchFn = opts.fetchImpl ?? fetch
    const base = opts.baseUrl.replace(/\/+$/, '')
    const manifestUrl = `${base}/bundles/${opts.channel}/manifest.json`
    const keys = resolveTrustedBundlePublicKeys(opts.trustedPublicKeys)

    const recordCheck = async (patch: Partial<NonNullable<HotBundleStateRecord['lastCheck']>>) => {
      await this.locked(async () => {
        const state = await this.readState()
        state.lastCheck = {
          checkedAt: new Date().toISOString(),
          channel: opts.channel,
          ...patch,
        }
        await this.writeState(state)
      })
    }

    const res = await fetchFn(manifestUrl, {
      headers: { Accept: 'application/json' },
    })
    if (res.status === 404) {
      await recordCheck({})
      return { status: 'no-feed' }
    }
    if (!res.ok) {
      const msg = `Failed to fetch hot-bundle manifest (${res.status})`
      await recordCheck({ error: msg })
      throw new Error(msg)
    }

    const rawManifest = (await res.json()) as unknown
    const verified = verifySignedBundleManifest(rawManifest, keys)
    if (!verified.ok) {
      const msg = `Untrusted hot-bundle manifest (${verified.reason})`
      await recordCheck({ error: msg })
      throw new Error(msg)
    }
    const manifest = verified.manifest

    const state = await this.readState()
    if (
      state.stagedVersion === manifest.version &&
      this.loadValidatedBundleSync(manifest.version, keys)
    ) {
      await recordCheck({
        availableVersion: manifest.version,
        releaseNotesUrl: manifest.releaseNotesUrl,
      })
      return { status: 'already-staged', manifest }
    }

    const effectiveVersion = state.stagedVersion ?? opts.host.currentVersion
    const effectiveChannel = state.stagedVersion
      ? (releaseChannelForVersion(state.stagedVersion) ?? opts.host.currentChannel)
      : opts.host.currentChannel

    const eligibility = evaluateHotBundleCandidate(
      manifest,
      {
        ...opts.host,
        currentVersion: effectiveVersion,
        currentChannel: effectiveChannel,
        quarantinedSha256s: state.quarantinedSha256s,
      },
      opts.channel,
      opts.intent ?? 'update',
    )

    if (eligibility.status === 'current') {
      await recordCheck({ releaseNotesUrl: manifest.releaseNotesUrl })
      return { status: 'current', manifest, reason: eligibility.reason }
    }
    if (eligibility.status === 'quarantined') {
      await recordCheck({ releaseNotesUrl: manifest.releaseNotesUrl })
      return { status: 'quarantined', manifest, reason: eligibility.reason }
    }
    if (eligibility.status === 'requires-native-update') {
      await recordCheck({
        requiresNativeUpdateVersion: manifest.version,
        releaseNotesUrl: manifest.releaseNotesUrl,
      })
      return { status: 'requires-native-update', manifest, reason: eligibility.reason }
    }
    if (eligibility.status !== 'eligible') {
      const msg = `Invalid hot-bundle candidate (${eligibility.reason})`
      await recordCheck({ error: msg })
      throw new Error(msg)
    }

    opts.onDownloading?.(manifest)
    const archiveUrl = manifest.archiveUrl
      ? new URL(manifest.archiveUrl, `${base}/`).toString()
      : `${base}/bundles/artifacts/${manifest.archiveFile}`
    const archiveRes = await fetchFn(archiveUrl)
    if (!archiveRes.ok) {
      const msg = `Failed to download hot-bundle archive (${archiveRes.status})`
      await recordCheck({ error: msg })
      throw new Error(msg)
    }
    const archiveBytes = new Uint8Array(await archiveRes.arrayBuffer())

    await this.stageArchive({
      manifest,
      archiveBytes,
      host: opts.host,
      requestedChannel: opts.channel,
      intent: opts.intent,
      trustedPublicKeys: keys,
    })

    await recordCheck({
      availableVersion: manifest.version,
      releaseNotesUrl: manifest.releaseNotesUrl,
    })
    return { status: 'staged', manifest }
  }
}
