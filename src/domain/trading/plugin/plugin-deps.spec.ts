import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveManagedBunAsset } from './managed-bun-toolchain.js'
import { checkPluginDependencies, installPluginDependencies } from './plugin-deps.js'

function buildStoredZipBuffer(entries: Array<{ path: string; content: Buffer; mode?: number }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.path.replaceAll('\\', '/'), 'utf8')
    const data = entry.content
    const checksum = crc32(data) >>> 0
    const mode = entry.mode ?? 0o100755

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0x0021, 12)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(data.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)
    localParts.push(localHeader, nameBuf, data)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE((3 << 8) | 20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0x0021, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(data.length, 20)
    centralHeader.writeUInt32LE(data.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE((mode << 16) >>> 0, 38)
    centralHeader.writeUInt32LE(localOffset, 42)
    centralParts.push(centralHeader, nameBuf)

    localOffset += localHeader.length + nameBuf.length + data.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(localOffset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...localParts, centralDir, eocd])
}

/**
 * Generates a fake `bun` installer script executed with the current Node binary
 * so tests run offline even when `PATH=''` has no `/usr/bin/env`.
 */
function makeFakeBunInstallerScript(requireBunBeBun: boolean): string {
  const shebang = `#!${process.execPath}`
  return [
    shebang,
    `const fs = require('node:fs')`,
    `const path = require('node:path')`,
    `const args = process.argv.slice(2)`,
    `if (${requireBunBeBun} && process.env.BUN_BE_BUN !== '1') {`,
    `  console.error('expected BUN_BE_BUN=1 in standalone mode')`,
    `  process.exit(2)`,
    `}`,
    `if (args[0] !== 'install' || args[1] !== '--production') {`,
    `  console.error('unexpected args: ' + JSON.stringify(args))`,
    `  process.exit(3)`,
    `}`,
    `const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))`,
    `for (const dep of Object.keys(pkg.dependencies || {})) {`,
    `  const depDir = path.join(process.cwd(), 'node_modules', dep)`,
    `  fs.mkdirSync(depDir, { recursive: true })`,
    `  fs.writeFileSync(path.join(depDir, 'package.json'), JSON.stringify({ name: dep, version: '1.0.0', main: 'index.js' }))`,
    `  fs.writeFileSync(path.join(depDir, 'index.js'), 'module.exports = { ok: true }\\n')`,
    `}`,
    `fs.writeFileSync(path.join(process.cwd(), '.install-trace.json'), JSON.stringify({ args, bunBeBun: process.env.BUN_BE_BUN ?? null }))`,
  ].join('\n')
}

describe('plugin-deps (standalone Bun CLI + bare-OS managed Bun bootstrap)', () => {
  let tempDir = ''
  let server: Server | null = null
  const g = globalThis as { __OPENALICE_BUN_STANDALONE__?: boolean }
  const origStandalone = g.__OPENALICE_BUN_STANDALONE__
  const origDisableEnv = process.env['OPENALICE_DISABLE_MANAGED_BUN']

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'oa-plugin-deps-spec-'))
    delete g.__OPENALICE_BUN_STANDALONE__
    delete process.env['OPENALICE_DISABLE_MANAGED_BUN']
  })

  afterEach(async () => {
    if (server) {
      await new Promise<void>((r) => server!.close(() => r()))
      server = null
    }
    if (origStandalone === undefined) {
      delete g.__OPENALICE_BUN_STANDALONE__
    } else {
      g.__OPENALICE_BUN_STANDALONE__ = origStandalone
    }
    if (origDisableEnv === undefined) {
      delete process.env['OPENALICE_DISABLE_MANAGED_BUN']
    } else {
      process.env['OPENALICE_DISABLE_MANAGED_BUN'] = origDisableEnv
    }
    await rm(tempDir, { recursive: true, force: true })
  })

  async function createSampleSdkPlugin(name: string): Promise<{ sourceDir: string; targetDir: string }> {
    const builtinRoot = join(tempDir, 'builtin-brokers')
    const sourceDir = join(builtinRoot, name)
    const targetDir = join(tempDir, 'staged-brokers', name)
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(builtinRoot, '_sdk.ts'), 'export const SDK_READY = true\n', 'utf8')
    await writeFile(
      join(sourceDir, 'package.json'),
      JSON.stringify({
        name: `openalice-broker-${name}`,
        private: true,
        dependencies: {
          'fake-exchange-sdk': '^1.0.0',
        },
      }),
      'utf8',
    )
    await writeFile(join(sourceDir, 'index.ts'), 'export {}\n', 'utf8')
    return { sourceDir, targetDir }
  }

  it.skipIf(process.platform === 'win32')(
    'uses standalone Bun binary with BUN_BE_BUN=1 (`install --production`) when __OPENALICE_BUN_STANDALONE__ is set',
    async () => {
      const { sourceDir, targetDir } = await createSampleSdkPlugin('standalone-venue')
      const mockStandaloneExe = join(tempDir, 'openalice-standalone')
      await writeFile(mockStandaloneExe, makeFakeBunInstallerScript(true), 'utf8')
      await chmod(mockStandaloneExe, 0o755)

      const before = await checkPluginDependencies(sourceDir, targetDir)
      expect(before.requiresInstall).toBe(true)
      expect(before.installed).toBe(false)
      expect(before.missingPackages).toEqual(['fake-exchange-sdk'])

      g.__OPENALICE_BUN_STANDALONE__ = true
      const status = await installPluginDependencies({
        sourceDir,
        targetDir,
        execPath: mockStandaloneExe,
        extraEnv: { PATH: '' },
      })

      expect(status).toMatchObject({
        requiresInstall: true,
        installed: true,
        missingPackages: [],
      })
      expect(existsSync(join(tempDir, 'staged-brokers', '_sdk.ts'))).toBe(true)
      const trace = JSON.parse(await readFile(join(targetDir, '.install-trace.json'), 'utf8')) as {
        args: string[]
        bunBeBun: string | null
      }
      expect(trace.args).toEqual(['install', '--production'])
      expect(trace.bunBeBun).toBe('1')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'lazily bootstraps managed Bun v1.4.2 when PATH has neither bun, npm, nor pnpm',
    async () => {
      const { sourceDir, targetDir } = await createSampleSdkPlugin('bare-os-venue')
      const spec = resolveManagedBunAsset()
      const fakeBunPayload = Buffer.from(makeFakeBunInstallerScript(false), 'utf8')
      const zipBytes = buildStoredZipBuffer([
        { path: `bun-release/${spec.binaryName}`, content: fakeBunPayload },
      ])
      const zipSha256 = createHash('sha256').update(zipBytes).digest('hex')

      let downloadCount = 0
      server = createServer((req, res) => {
        if (req.url === `/${spec.assetName}`) {
          downloadCount += 1
          res.writeHead(200, { 'Content-Type': 'application/zip' })
          res.end(zipBytes)
          return
        }
        res.writeHead(404)
        res.end()
      })
      await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
      const port = (server.address() as AddressInfo).port
      const toolchainsRootDir = join(tempDir, 'runtime-toolchains')

      const status = await installPluginDependencies({
        sourceDir,
        targetDir,
        extraEnv: { PATH: '' },
        managedBunOpts: {
          baseUrl: `http://127.0.0.1:${port}`,
          toolchainsRootDir,
          expectedSha256: zipSha256,
        },
      })

      expect(downloadCount).toBe(1)
      expect(status.installed).toBe(true)
      expect(status.missingPackages).toEqual([])
      expect(existsSync(join(toolchainsRootDir, 'bun', '1.4.2', 'bin', spec.binaryName))).toBe(true)
    },
  )

  it('throws clear missing-package-manager error when PATH is empty and OPENALICE_DISABLE_MANAGED_BUN=1', async () => {
    const { sourceDir, targetDir } = await createSampleSdkPlugin('disabled-managed-bun')

    await expect(
      installPluginDependencies({
        sourceDir,
        targetDir,
        extraEnv: {
          PATH: '',
          OPENALICE_DISABLE_MANAGED_BUN: '1',
        },
      }),
    ).rejects.toThrow(/neither bun, npm, nor pnpm was found on PATH/)
  })
})
