import { fixtureMachO } from '../../../scripts/fixtures/macho.mjs'
import { pinnedBunVersion } from '../../../scripts/cli/bun-toolchain.mjs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import { cliExecutableName } from '../../../packages/cli/src/release-targets.mjs'
import { bunReleaseContentIdentity } from '../../../scripts/cli/bun-release-content-identity.mjs'
import { buildCliPackageChannels } from '../../../scripts/cli/build-cli-package-channels.mjs'

const execFileAsync = promisify(execFile)
const version = '0.90.1'
const releasedAt = '2026-08-30T00:00:00.000Z'
const temporaryPaths = []

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('CLI package-manager channel generation', () => {
  it('generates identical system metadata without Windows archives or npm materialization', async () => {
    const root = await fixture()
    const common = { inputDir: join(root, 'input'), version, releasedAt }
    buildCliPackageChannels({ ...common, outputDir: join(root, 'all'), requireAll: true })
    for (const arch of ['arm64', 'x64']) {
      await rm(join(root, 'input', `openalice-cli-${version}-win32-${arch}.tar.gz`))
    }
    const manifest = buildCliPackageChannels({ ...common, outputDir: join(root, 'system'), systemOnly: true })
    expect(manifest.targets).toHaveLength(4)
    expect(manifest.npm).toBeNull()
    for (const path of ['homebrew/openalice.rb', 'aur/PKGBUILD', 'aur/.SRCINFO']) {
      expect(await readFile(join(root, 'system', path), 'utf8'))
        .toBe(await readFile(join(root, 'all', path), 'utf8'))
    }
    await expect(readFile(join(root, 'system/npm/openalice/package.json'))).rejects.toThrow()
    expect(() => buildCliPackageChannels({ ...common, outputDir: join(root, 'invalid'), requireAll: true }))
      .toThrow('all 6 native CLI targets are required')
    await rm(join(root, 'input', `openalice-cli-${version}-linux-arm64.tar.gz`))
    expect(() => buildCliPackageChannels({ ...common, outputDir: join(root, 'missing'), systemOnly: true }))
      .toThrow('all POSIX CLI targets')
    expect(() => buildCliPackageChannels({ ...common, outputDir: join(root, 'conflict'), systemOnly: true, npmOnly: true }))
      .toThrow('cannot be combined')
  })

  it('derives npm, Homebrew, and AUR metadata from all accepted archives', async () => {
    const root = await fixture()
    const output = join(root, 'output')
    const manifest = buildCliPackageChannels({
      inputDir: join(root, 'input'),
      outputDir: output,
      version,
      releasedAt,
      requireAll: true,
    })

    expect(manifest.targets).toHaveLength(6)
    expect(manifest.executableBytesPreserved).toBe(true)
    expect(manifest.assetBaseUrl).toBe(
      `https://github.com/TraderAlice/OpenAlice/releases/download/v${version}`,
    )
    const meta = JSON.parse(await readFile(join(output, 'npm/openalice/package.json'), 'utf8'))
    expect(meta.license).toBe('MIT')
    expect(meta.optionalDependencies).toEqual({
      'openalice-darwin-arm64': version,
      'openalice-darwin-x64': version,
      'openalice-linux-arm64': version,
      'openalice-linux-x64': version,
      'openalice-windows-arm64': version,
      'openalice-windows-x64': version,
    })
    const platformExecutable = await readFile(join(
      output,
      `npm/openalice-${process.platform}-${process.arch}/release/bin/openalice`,
    ))
    expect(platformExecutable).toEqual(process.platform === 'darwin' ? fixtureMachO(process.arch, version) : Buffer.from(`#!/bin/sh\nprintf '${version}\\n'\n`))

    const formula = await readFile(join(output, 'homebrew/openalice.rb'), 'utf8')
    expect(formula).toContain('license "MIT"')
    expect(formula).toContain('depends_on "git"')
    expect(formula).toContain('depends_on "bash"')
    expect(formula.match(/releases\/download\/v0\.90\.1/g)).toHaveLength(4)
    expect(formula).toContain('method\\\":\\\"brew')
    expect(formula).toContain('(share/"openalice/release.json").write(release_metadata)')
    expect(formula).toContain('(share/"openalice/install-source.json").write(content)')
    const pkgbuild = await readFile(join(output, 'aur/PKGBUILD'), 'utf8')
    expect(pkgbuild).toContain("license=('MIT')")
    expect(pkgbuild).toContain("depends=('glibc' 'git' 'bash')")
    const srcinfo = await readFile(join(output, 'aur/.SRCINFO'), 'utf8')
    expect(srcinfo).toContain('\tlicense = MIT')
    expect(srcinfo).toContain('\tdepends = git')
    expect(srcinfo).toContain('\tdepends = bash')
    await expect(execFileAsync('bash', ['-n', join(output, 'aur/PKGBUILD')])).resolves.toBeDefined()
    expect(pkgbuild).toContain("method\": \"aur")
    expect(await readFile(join(output, 'aur/.SRCINFO'), 'utf8')).toContain('pkgname = openalice-bin')
  })

  it('can point system-manager fixtures at the same accepted local archives', async () => {
    const root = await fixture()
    const output = join(root, 'output')
    const assetBaseUrl = `file://${join(root, 'input')}`
    const manifest = buildCliPackageChannels({
      inputDir: join(root, 'input'),
      outputDir: output,
      version,
      releasedAt,
      requireAll: true,
      assetBaseUrl,
    })

    expect(manifest.assetBaseUrl).toBe(assetBaseUrl)
    expect(await readFile(join(output, 'homebrew/openalice.rb'), 'utf8'))
      .toContain(`${assetBaseUrl}/openalice-cli-${version}-darwin-arm64.tar.gz`)
    expect(await readFile(join(output, 'aur/PKGBUILD'), 'utf8'))
      .toContain(`${assetBaseUrl}/openalice-cli-${version}-linux-x64.tar.gz`)
  })

  it('materializes a native npm command and records manager ownership without a download fallback', async () => {
    const root = await fixture()
    const output = join(root, 'output')
    buildCliPackageChannels({
      inputDir: join(root, 'input'),
      outputDir: output,
      version,
      releasedAt,
      requireAll: true,
    })
    const metaRoot = join(output, 'npm/openalice')
    const packageName = `openalice-${process.platform}-${process.arch}`
    await mkdir(join(metaRoot, 'node_modules'), { recursive: true })
    await symlink(join(output, 'npm', packageName), join(metaRoot, 'node_modules', packageName), 'dir')
    // This test exercises npm's materialization/ownership, using an executable
    // host shim after archive-topology validation. Native Mach-O acceptance is
    // owned by the real package smoke, not the structural fixture.
    const executableFixture = Buffer.from(`#!/bin/sh\nprintf '${version}\\n'\n`)
    await writeFile(join(output, 'npm', packageName, 'release/bin/openalice'), executableFixture)
    await execFileAsync(process.execPath, [join(metaRoot, 'postinstall.mjs')], {
      env: { ...process.env, npm_config_user_agent: 'npm/11.0.0 node/v22.0.0' },
    })

    if (process.platform === 'darwin') {
      // Structural Mach-O fixtures prove byte preservation, not executable behavior.
      expect(await readFile(join(metaRoot, 'bin/openalice.exe'))).toEqual(executableFixture)
    } else {
      const installed = await execFileAsync(join(metaRoot, 'bin/openalice.exe'), ['--version'])
      expect(installed.stdout).toBe(`${version}\n`)
    }
    expect(JSON.parse(await readFile(join(metaRoot, 'install-source.json'), 'utf8'))).toMatchObject({
      method: 'npm',
      artifact: { platform: process.platform, arch: process.arch },
    })
    expect(await readFile(join(metaRoot, 'share/openalice/fixture.txt'), 'utf8')).toBe('resource\n')
    expect(await readFile(join(metaRoot, 'postinstall.mjs'), 'utf8')).not.toContain('npm install')
    expect(JSON.parse(await readFile(join(metaRoot, 'package.json'), 'utf8')).scripts.postinstall).toBe('node ./postinstall.mjs')
    expect(await readFile(join(metaRoot, 'README.md'), 'utf8')).toContain(
      'bun add -g --trust openalice',
    )
  })

  it('allows a current-target npm-only build but requires the full matrix for system managers', async () => {
    const root = await fixture({ targets: [[process.platform, process.arch]] })
    expect(() => buildCliPackageChannels({
      inputDir: join(root, 'input'),
      outputDir: join(root, 'all-output'),
      version,
      releasedAt,
    })).toThrow('requires all native')
    expect(() => buildCliPackageChannels({
      inputDir: join(root, 'input'),
      outputDir: join(root, 'npm-output'),
      version,
      releasedAt,
      npmOnly: true,
    })).not.toThrow()
  })
})

async function fixture(options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'openalice-cli-channels-'))
  temporaryPaths.push(root)
  const input = join(root, 'input')
  await mkdir(input)
  const targets = options.targets ?? [
    ['darwin', 'arm64'],
    ['darwin', 'x64'],
    ['linux', 'arm64'],
    ['linux', 'x64'],
    ['win32', 'arm64'],
    ['win32', 'x64'],
  ]
  for (const [platform, arch] of targets) {
    const releaseName = `openalice-cli-${version}-${platform}-${arch}`
    const releaseRoot = join(root, releaseName)
    const executable = join(releaseRoot, 'bin', cliExecutableName(platform))
    await mkdir(join(releaseRoot, 'bin'), { recursive: true })
    await mkdir(join(releaseRoot, 'share/openalice'), { recursive: true })
    await writeFile(executable, platform === 'darwin' ? fixtureMachO(arch, version) : `#!/bin/sh\nprintf '${version}\\n'\n`)
    await chmod(executable, 0o755)
    const resource = join(releaseRoot, 'share/openalice/fixture.txt')
    const license = join(releaseRoot, 'LICENSE')
    const notices = join(releaseRoot, 'THIRD_PARTY_NOTICES.md')
    await writeFile(resource, 'resource\n')
    await writeFile(license, 'license\n')
    await writeFile(notices, 'notices\n')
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
        fileEntry(`bin/${cliExecutableName(platform)}`, await readFile(executable), 0o755),
        fileEntry('share/openalice/fixture.txt', await readFile(resource)),
        fileEntry('LICENSE', await readFile(license)),
        fileEntry('THIRD_PARTY_NOTICES.md', await readFile(notices)),
      ],
    }
    release.contentIdentity = bunReleaseContentIdentity(release)
    for (const entry of release.files) if (entry.type === 'file') await chmod(join(releaseRoot, entry.path), entry.mode)
    await writeFile(join(releaseRoot, 'release.json'), JSON.stringify(release))
    const archive = join(input, `${releaseName}.tar.gz`)
    await execFileAsync('tar', ['-czf', archive, '-C', root, releaseName])
    const checksum = createHash('sha256').update(await readFile(archive)).digest('hex')
    await writeFile(`${archive}.sha256`, `${checksum}  ${basename(archive)}\n`)
  }
  return root
}

function fileEntry(path, content, mode = 0o644) {
  return {
    path,
    type: 'file',
    bytes: content.length,
    mode,
    sha256: createHash('sha256').update(content).digest('hex'),
  }
}
