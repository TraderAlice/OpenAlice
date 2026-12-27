import { fixtureMachO } from '../../../scripts/fixtures/macho.mjs'
import { pinnedBunVersion } from '../../../scripts/cli/bun-toolchain.mjs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  preparePreviousCliReleaseArchives,
  syntheticPreviousVersion,
} from '../../../scripts/cli/cli-release-fixture.mjs'
import { inspectMachOSignature, rehashAdhocMachOSignature } from '../../../scripts/cli/macho-signature.mjs'
import { cliExecutableName } from '../../../packages/cli/src/release-targets.mjs'
import { bunReleaseContentIdentity } from '../../../scripts/cli/bun-release-content-identity.mjs'

vi.mock('../../../scripts/cli/sign-cli-macos.mjs', async () => {
  const { readFileSync, writeFileSync } = await import('node:fs')
  const { rehashFixtureMachO } = await import('../../../scripts/fixtures/macho.mjs')
  return { signCliMacOS: (path) => writeFileSync(path, rehashFixtureMachO(readFileSync(path))) }
})

const execFileAsync = promisify(execFile)
const temporaryPaths = []
const version = '0.90.1'

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('CLI prior-release fixture', () => {
  it('derives an isolated N-1 archive set and refreshes release identities', async () => {
    const root = await fixture()
    const output = join(root, 'previous')
    const manifest = preparePreviousCliReleaseArchives({
      inputDir: join(root, 'current'),
      outputDir: output,
      version,
    })

    expect(manifest.previousVersion).toBe('0.90.0')
    expect(manifest.targets).toHaveLength(6)
    for (const target of manifest.targets) {
      expect(target.previousContentIdentity).not.toBe(target.currentContentIdentity)
      const name = `openalice-cli-0.90.0-${target.platform}-${target.arch}`
      const archive = join(output, `${name}.tar.gz`)
      const release = JSON.parse((await execFileAsync('tar', [
        '-xOzf', archive, `${name}/release.json`,
      ])).stdout)
      expect(release).toMatchObject({
        version: '0.90.0',
        contentIdentity: target.previousContentIdentity,
      })
      expect(release.contentIdentity).toBe(bunReleaseContentIdentity(release))
      expect((await execFileAsync('tar', [
        '-xOzf', archive, `${name}/bin/${cliExecutableName(target.platform)}`,
      ])).stdout).toContain('0.90.0')
      const sidecar = await readFile(`${archive}.sha256`, 'utf8')
      expect(sidecar).toBe(`${sha256(await readFile(archive))}  ${basename(archive)}\n`)
    }
  })

  it('keeps the synthetic version byte length stable', () => {
    expect(syntheticPreviousVersion('1.10.0')).toBe('0.99.9')
    expect(syntheticPreviousVersion('0.91.0-beta')).toBe('0.90.9-beta')
    expect(syntheticPreviousVersion('0.91.0-beta.1')).toBe('0.90.9-beta.1')
    expect(() => syntheticPreviousVersion('0.0.0')).toThrow('cannot derive')
    expect(() => syntheticPreviousVersion('0.91.0-rc.1')).toThrow('stable or beta version')
  })

  it('rehashes ad-hoc Mach-O code pages in pure Node without macOS codesign', () => {
    const macho = fixtureMachO('arm64', '0.95.0')
    const idx = macho.indexOf(Buffer.from('0.95.0'))
    expect(idx).toBeGreaterThan(0)
    Buffer.from('0.94.9').copy(macho, idx)
    expect(() => inspectMachOSignature(macho, 'arm64')).toThrow('hash mismatch')
    const rehashed = rehashAdhocMachOSignature(macho, 'arm64')
    expect(inspectMachOSignature(rehashed, 'arm64').identifier).toBe('ai.openalice.cli')
  })
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'openalice-cli-release-fixture-'))
  temporaryPaths.push(root)
  const input = join(root, 'current')
  await mkdir(input)
  for (const [platform, arch] of [
    ['darwin', 'arm64'],
    ['darwin', 'x64'],
    ['linux', 'arm64'],
    ['linux', 'x64'],
    ['win32', 'arm64'],
    ['win32', 'x64'],
  ]) {
    const releaseName = `openalice-cli-${version}-${platform}-${arch}`
    const releaseRoot = join(root, releaseName)
    const executablePath = join(releaseRoot, 'bin', cliExecutableName(platform))
    const packagePath = join(releaseRoot, 'share/openalice/package.json')
    await mkdir(join(releaseRoot, 'bin'), { recursive: true })
    await mkdir(join(releaseRoot, 'share/openalice'), { recursive: true })
    await writeFile(executablePath, platform === 'darwin' ? fixtureMachO(arch, version) : `#!/bin/sh\nprintf '${version}\\n'\n`)
    await chmod(executablePath, 0o755)
    await writeFile(packagePath, `${JSON.stringify({ version })}\n`)
    const release = {
      schemaVersion: 1,
      product: 'OpenAlice CLI',
      version,
      platform,
      arch,
      bunVersion: pinnedBunVersion(),
      executable: `bin/${cliExecutableName(platform)}`,
      resourceRoot: 'share/openalice',
      files: [
        fileEntry(`bin/${cliExecutableName(platform)}`, await readFile(executablePath), 0o755),
        fileEntry('share/openalice/package.json', await readFile(packagePath)),
      ],
    }
    release.contentIdentity = bunReleaseContentIdentity(release)
    for (const entry of release.files) if (entry.type === 'file') await chmod(join(releaseRoot, entry.path), entry.mode)
    await writeFile(join(releaseRoot, 'release.json'), `${JSON.stringify(release, null, 2)}\n`)
    const archive = join(input, `${releaseName}.tar.gz`)
    await execFileAsync('tar', ['-czf', archive, '-C', root, releaseName])
    await writeFile(`${archive}.sha256`, `${sha256(await readFile(archive))}  ${basename(archive)}\n`)
  }
  return root
}

function fileEntry(path, content, mode = 0o644) {
  return { path, type: 'file', bytes: content.length, mode, sha256: sha256(content) }
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex')
}
