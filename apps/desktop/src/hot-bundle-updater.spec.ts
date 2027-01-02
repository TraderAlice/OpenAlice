import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CURRENT_SHELL_API_VERSION,
  type SignedBundleManifest,
} from '@traderalice/update-lifecycle'
import {
  createDeterministicTarGz,
  generateBundleSigningKeyPair,
  sha256Hex,
  signBundleManifest,
} from '@traderalice/update-lifecycle/node'
import {
  DesktopHotBundleController,
  isHotBundleRuntimeEnabled,
} from './hot-bundle-updater.js'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'openalice-desktop-hot-bundle-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function buildArchive(version: string): Buffer {
  return createDeterministicTarGz([
    {
      path: 'package.json',
      data: Buffer.from(JSON.stringify({ name: 'open-alice', version }), 'utf8'),
    },
    {
      path: 'dist/bundle-main.mjs',
      data: Buffer.from(`export const V = ${JSON.stringify(version)};\n`, 'utf8'),
    },
    {
      path: 'services/connector/dist/connector.cjs',
      data: Buffer.from('module.exports = {};\n', 'utf8'),
    },
    {
      path: 'ui/dist/index.html',
      data: Buffer.from('<!doctype html><div id="root"></div>', 'utf8'),
    },
  ])
}

function makeSignedRelease(
  version: string,
  kp: { keyId: string; privateKeyPem: string },
  overrides: Partial<SignedBundleManifest> = {},
): { archive: Buffer; manifest: SignedBundleManifest } {
  const archive = buildArchive(version)
  const manifest = signBundleManifest(
    {
      schemaVersion: 1,
      version,
      channel: 'stable',
      commit: '1f1f0da405a2bbb5613903fe98f36abed85d06b9',
      builtAt: '2027-01-03T00:00:00.000Z',
      shellApiVersion: overrides.shellApiVersion ?? CURRENT_SHELL_API_VERSION,
      minShellVersion: overrides.minShellVersion ?? '0.95.0',
      archiveFile: `openalice-bundle-${version}.tar.gz`,
      archiveSha256: sha256Hex(archive),
      archiveSize: archive.byteLength,
    },
    kp,
  )
  return { archive, manifest }
}

describe('DesktopHotBundleController', () => {
  it('stays disabled in electron-dev unless OPENALICE_ENABLE_HOT_BUNDLE=1 is set', () => {
    expect(isHotBundleRuntimeEnabled(false, {})).toBe(false)
    expect(isHotBundleRuntimeEnabled(false, { OPENALICE_ENABLE_HOT_BUNDLE: '1' })).toBe(true)
    expect(isHotBundleRuntimeEnabled(true, {})).toBe(true)
    expect(isHotBundleRuntimeEnabled(true, { OPENALICE_DISABLE_HOT_BUNDLE: '1' })).toBe(false)
  })

  it('discovers, stages, hot-reloads in place, and rolls back to factory runtime on watchdog failure', async () => {
    const userDataDir = makeTempDir()
    const kp = generateBundleSigningKeyPair('desktop-2027-01')
    const trusted = { [kp.keyId]: kp.publicKeyPem }
    const rel961 = makeSignedRelease('0.96.1', kp)
    const rel962Bad = makeSignedRelease('0.96.2', kp)

    let servedRelease = rel961
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url.endsWith('/bundles/stable/manifest.json')) {
        return new Response(JSON.stringify(servedRelease.manifest), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.endsWith(servedRelease.manifest.archiveFile)) {
        return new Response(servedRelease.archive, { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }

    const controller = new DesktopHotBundleController({
      userDataDir,
      shellVersion: '0.95.0',
      enabled: true,
      baseUrl: 'https://download.openalice.ai',
      fetchImpl: mockFetch,
      trustedPublicKeys: trusted,
      factoryRuntime: {
        appHome: '/factory/runtime',
        aliceEntry: '/factory/app.asar/dist/main.js',
        connectorEntry: '/factory/app.asar/services/connector/dist/connector.cjs',
        uiRoot: '/factory/runtime/ui/dist',
        shellPackageJson: '/factory/app.asar/package.json',
      },
    })

    const initial = await controller.selectInitialTarget()
    expect(initial.isHotBundle).toBe(false)
    expect(initial.version).toBe('0.95.0')

    // 1. Background check stages 0.96.1 and reports phase === 'ready'
    const afterCheck = await controller.check({ channel: 'stable' })
    expect(afterCheck.phase).toBe('ready')
    expect(afterCheck.stagedVersion).toBe('0.96.1')

    // 2. Apply triggers live hot reload to 0.96.1
    const bootedVersions: string[] = []
    controller.setReloadHandler(async () => {
      await controller.bootWithWatchdog(async (target) => {
        bootedVersions.push(target.version)
      })
    })
    const afterApply = await controller.apply()
    expect(afterApply.runningVersion).toBe('0.96.1')
    expect(afterApply.stagedVersion).toBeNull()
    expect(bootedVersions).toEqual(['0.96.1'])

    // 3. Stage broken 0.96.2; when reload boot throws for 0.96.2, watchdog immediately rolls back to 0.96.1
    servedRelease = rel962Bad
    const afterSecondCheck = await controller.check({ channel: 'stable' })
    expect(afterSecondCheck.stagedVersion).toBe('0.96.2')

    const secondBootAttempts: string[] = []
    controller.setReloadHandler(async () => {
      await controller.bootWithWatchdog(async (target) => {
        secondBootAttempts.push(target.version)
        if (target.version === '0.96.2') {
          throw new Error('simulated startup crash in 0.96.2')
        }
      })
    })
    const afterFallbackReload = await controller.apply()
    expect(secondBootAttempts).toEqual(['0.96.2', '0.96.1'])
    expect(afterFallbackReload.runningVersion).toBe('0.96.1')
  })
})
