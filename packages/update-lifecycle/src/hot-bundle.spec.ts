import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  canonicalizeBundleManifest,
  CURRENT_SHELL_API_VERSION,
  evaluateHotBundleCandidate,
  type SignedBundleManifest,
  type UnsignedBundleManifest,
} from './hot-bundle.js'
import {
  computeNativeShellFingerprint,
  createDeterministicTarGz,
  extractTarGzSafe,
  generateBundleSigningKeyPair,
  HotBundleStore,
  sha256Hex,
  signBundleManifest,
  verifySignedBundleManifest,
} from './hot-bundle-node.js'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'openalice-hot-bundle-spec-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function buildSampleArchive(version: string): Buffer {
  return createDeterministicTarGz([
    {
      path: 'package.json',
      data: Buffer.from(JSON.stringify({ name: 'open-alice', version }), 'utf8'),
    },
    {
      path: 'dist/bundle-main.mjs',
      data: Buffer.from(`export const VERSION = ${JSON.stringify(version)};\n`, 'utf8'),
    },
    {
      path: 'services/connector/dist/connector.cjs',
      data: Buffer.from('module.exports = {};\n', 'utf8'),
    },
    {
      path: 'ui/dist/index.html',
      data: Buffer.from(`<!doctype html><title>${version}</title>`, 'utf8'),
    },
    {
      path: 'ui/dist/assets/very/deep/nested/chunk-with-a-very-long-name-exceeding-100-bytes-for-pax-extended-header-coverage-0123456789abcdef.js',
      data: Buffer.from('console.log("ok")\n', 'utf8'),
    },
  ])
}

function buildUnsignedManifest(
  version: string,
  archive: Uint8Array,
  overrides: Partial<UnsignedBundleManifest> = {},
): UnsignedBundleManifest {
  return {
    schemaVersion: 1,
    version,
    channel: version.includes('-beta') ? 'beta' : 'stable',
    commit: '1f1f0da405a2bbb5613903fe98f36abed85d06b9',
    builtAt: '2027-01-03T00:00:00.000Z',
    shellApiVersion: CURRENT_SHELL_API_VERSION,
    minShellVersion: '0.95.0',
    archiveFile: `openalice-bundle-${version}.tar.gz`,
    archiveSha256: sha256Hex(archive),
    archiveSize: archive.byteLength,
    ...overrides,
  }
}

describe('hot-bundle Ed25519 manifest contract, deterministic tar.gz, and HotBundleStore', () => {
  it('signs and verifies Ed25519 manifests and rejects tampering or unknown keyIds', () => {
    const kp = generateBundleSigningKeyPair('test-2027-01')
    const archive = buildSampleArchive('0.96.1')
    const unsigned = buildUnsignedManifest('0.96.1', archive)
    const signed = signBundleManifest(unsigned, kp)

    const trusted = { [kp.keyId]: kp.publicKeyPem }
    expect(verifySignedBundleManifest(signed, trusted).ok).toBe(true)

    // Property-order invariance
    const reordered = {
      signature: signed.signature,
      archiveSize: signed.archiveSize,
      archiveSha256: signed.archiveSha256,
      archiveFile: signed.archiveFile,
      minShellVersion: signed.minShellVersion,
      shellApiVersion: signed.shellApiVersion,
      builtAt: signed.builtAt,
      commit: signed.commit,
      channel: signed.channel,
      version: signed.version,
      schemaVersion: signed.schemaVersion,
    }
    expect(canonicalizeBundleManifest(reordered as SignedBundleManifest)).toBe(
      canonicalizeBundleManifest(unsigned),
    )
    expect(verifySignedBundleManifest(reordered, trusted).ok).toBe(true)

    // Tampered version or sha256 must fail signature verification
    const tampered = { ...signed, version: '0.96.2' }
    expect(verifySignedBundleManifest(tampered, trusted)).toEqual({
      ok: false,
      reason: 'invalid-signature',
    })

    // Unknown keyId or empty trust root must fail closed
    expect(verifySignedBundleManifest(signed, {})).toEqual({
      ok: false,
      reason: 'no-trusted-public-keys',
    })
    expect(verifySignedBundleManifest(signed, { 'other-key': kp.publicKeyPem })).toEqual({
      ok: false,
      reason: 'unknown-key-id',
    })
  })

  it('produces bit-for-bit deterministic tar.gz archives and rejects malicious tar entries', async () => {
    const a = createDeterministicTarGz([
      { path: 'b/file.txt', data: Buffer.from('two') },
      { path: 'a/file.txt', data: Buffer.from('one') },
    ])
    const b = createDeterministicTarGz([
      { path: 'a/file.txt', data: Buffer.from('one') },
      { path: 'b/file.txt', data: Buffer.from('two') },
    ])
    expect(sha256Hex(a)).toBe(sha256Hex(b))

    const sample = buildSampleArchive('0.96.1')
    const out = makeTempDir()
    const extracted = await extractTarGzSafe(sample, out)
    expect(extracted).toContain('dist/bundle-main.mjs')
    expect(
      readFileSync(
        join(
          out,
          'ui/dist/assets/very/deep/nested/chunk-with-a-very-long-name-exceeding-100-bytes-for-pax-extended-header-coverage-0123456789abcdef.js',
        ),
        'utf8',
      ),
    ).toBe('console.log("ok")\n')

    // Forge a raw tar with `../escape.txt` and ensure extractTarGzSafe rejects it
    const rawTar = Buffer.from(gunzipSync(a))
    rawTar.write('../escape.txt\0', 0, 'ascii')
    const forgedTraversalGz = gzipSync(rawTar)
    await expect(extractTarGzSafe(forgedTraversalGz, makeTempDir())).rejects.toThrow(/traversal/i)

    // Forge a symlink entry (typeflag '2') and ensure extractTarGzSafe rejects it
    const rawSymlinkTar = Buffer.from(gunzipSync(a))
    rawSymlinkTar[156] = '2'.charCodeAt(0)
    await expect(extractTarGzSafe(gzipSync(rawSymlinkTar), makeTempDir())).rejects.toThrow(
      /Disallowed tar entry type/,
    )
  })

  it('enforces shellApiVersion, minShellVersion, and native-shell upgrade precedence', () => {
    const archive = buildSampleArchive('0.96.2')
    const baseManifest = buildUnsignedManifest('0.96.2', archive, {
      minShellVersion: '0.95.0',
      shellApiVersion: 1,
    })

    expect(
      evaluateHotBundleCandidate(
        baseManifest,
        { currentVersion: '0.95.0', currentChannel: 'stable', shellVersion: '0.95.0' },
        'stable',
      ).status,
    ).toBe('eligible')

    // ABI bump requires native shell update
    expect(
      evaluateHotBundleCandidate(
        { ...baseManifest, shellApiVersion: 2 },
        { currentVersion: '0.95.0', currentChannel: 'stable', shellVersion: '0.95.0' },
        'stable',
      ),
    ).toMatchObject({
      status: 'requires-native-update',
      reason: 'shell-api-mismatch',
    })

    // minShellVersion bump requires native shell update
    expect(
      evaluateHotBundleCandidate(
        { ...baseManifest, minShellVersion: '0.96.0' },
        { currentVersion: '0.95.0', currentChannel: 'stable', shellVersion: '0.95.0' },
        'stable',
      ),
    ).toMatchObject({
      status: 'requires-native-update',
      reason: 'shell-version-too-old',
    })

    // Newer native shell stands down older hot bundle
    expect(
      evaluateHotBundleCandidate(
        baseManifest,
        { currentVersion: '0.97.0', currentChannel: 'stable', shellVersion: '0.97.0' },
        'stable',
      ).status,
    ).toBe('current')
  })

  it('stages, boots, hot-reloads, rolls back failed boots with quarantine, and stands down after native shell upgrade', async () => {
    const kp = generateBundleSigningKeyPair('store-2027-01')
    const trusted = { [kp.keyId]: kp.publicKeyPem }
    const store = new HotBundleStore(makeTempDir())

    // 1. Stage v0.96.1 and boot it cleanly
    const archive961 = buildSampleArchive('0.96.1')
    const manifest961 = signBundleManifest(buildUnsignedManifest('0.96.1', archive961), kp)
    await store.stageArchive({
      manifest: manifest961,
      archiveBytes: archive961,
      host: { currentVersion: '0.95.0', currentChannel: 'stable', shellVersion: '0.95.0' },
      requestedChannel: 'stable',
      trustedPublicKeys: trusted,
    })

    const boot1 = await store.selectBootBundle({
      shellVersion: '0.95.0',
      trustedPublicKeys: trusted,
    })
    expect(boot1?.version).toBe('0.96.1')
    await store.markBootHealthy('0.96.1')

    // 2. Stage v0.96.2, activate for hot reload, simulate boot failure -> rolls back to 0.96.1 & quarantines 0.96.2
    const archive962 = buildSampleArchive('0.96.2')
    const manifest962 = signBundleManifest(buildUnsignedManifest('0.96.2', archive962), kp)
    await store.stageArchive({
      manifest: manifest962,
      archiveBytes: archive962,
      host: { currentVersion: '0.96.1', currentChannel: 'stable', shellVersion: '0.95.0' },
      requestedChannel: 'stable',
      trustedPublicKeys: trusted,
    })

    const hotAttempt = await store.activateStagedForHotReload({
      shellVersion: '0.95.0',
      trustedPublicKeys: trusted,
    })
    expect(hotAttempt.version).toBe('0.96.2')

    const fallback = await store.rollbackFailedBoot({
      failedVersion: '0.96.2',
      reason: 'waitForAliceReady timeout',
      shellVersion: '0.95.0',
      trustedPublicKeys: trusted,
    })
    expect(fallback?.version).toBe('0.96.1')
    await store.markBootHealthy('0.96.1')

    // Quarantined archive cannot be staged again
    await expect(
      store.stageArchive({
        manifest: manifest962,
        archiveBytes: archive962,
        host: { currentVersion: '0.96.1', currentChannel: 'stable', shellVersion: '0.95.0' },
        requestedChannel: 'stable',
        trustedPublicKeys: trusted,
      }),
    ).rejects.toThrow(/quarantined/)

    // 3. When the user upgrades the Native Shell DMG to 0.97.0, selectBootBundle automatically stands down 0.96.1
    const afterNativeUpgrade = await store.selectBootBundle({
      shellVersion: '0.97.0',
      trustedPublicKeys: trusted,
    })
    expect(afterNativeUpgrade).toBeNull()
    expect((await store.readState()).activeVersion).toBeNull()
  })

  it('computes a deterministic native-shell fingerprint for the repository', () => {
    const repoRoot = resolve(import.meta.dirname, '..', '..', '..')
    const a = computeNativeShellFingerprint(repoRoot)
    const b = computeNativeShellFingerprint(repoRoot)
    expect(a.fingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(a.fingerprint).toBe(b.fingerprint)
    expect(a.shellApiVersion).toBe(CURRENT_SHELL_API_VERSION)
  })
})
