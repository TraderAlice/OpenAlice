import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ensureManagedBunBinary,
  MANAGED_BUN_ASSETS,
  MANAGED_BUN_VERSION,
  resolveManagedBunAsset,
} from './managed-bun-toolchain.js'

/**
 * Builds a minimal standards-compliant uncompressed (STORE, method 0) PKZIP archive
 * in pure Node so tests work offline across macOS, Linux, and Windows without external zip CLIs.
 */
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
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4) // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0, 6) // Flags
    localHeader.writeUInt16LE(0, 8) // Compression method: 0 (STORE)
    localHeader.writeUInt16LE(0, 10) // Mod time
    localHeader.writeUInt16LE(0x0021, 12) // Mod date (1980-01-01)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(data.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, data)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central directory header signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4) // Made by UNIX, 2.0
    centralHeader.writeUInt16LE(20, 6) // Version needed
    centralHeader.writeUInt16LE(0, 8) // Flags
    centralHeader.writeUInt16LE(0, 10) // Method: STORE
    centralHeader.writeUInt16LE(0, 12) // Mod time
    centralHeader.writeUInt16LE(0x0021, 14) // Mod date (1980-01-01)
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

describe('managed-bun-toolchain (offline HTTP zip bootstrap)', () => {
  let tempDir = ''
  let server: Server | null = null
  const origDisableEnv = process.env['OPENALICE_DISABLE_MANAGED_BUN']
  const origBaseUrlEnv = process.env['OPENALICE_MANAGED_BUN_BASE_URL']

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'oa-managed-bun-spec-'))
    delete process.env['OPENALICE_DISABLE_MANAGED_BUN']
    delete process.env['OPENALICE_MANAGED_BUN_BASE_URL']
  })

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolveClose) => server!.close(() => resolveClose()))
      server = null
    }
    if (origDisableEnv === undefined) {
      delete process.env['OPENALICE_DISABLE_MANAGED_BUN']
    } else {
      process.env['OPENALICE_DISABLE_MANAGED_BUN'] = origDisableEnv
    }
    if (origBaseUrlEnv === undefined) {
      delete process.env['OPENALICE_MANAGED_BUN_BASE_URL']
    } else {
      process.env['OPENALICE_MANAGED_BUN_BASE_URL'] = origBaseUrlEnv
    }
    await rm(tempDir, { recursive: true, force: true })
  })

  it('pins Bun v1.4.2 and verified official SHA-256 digests for all 6 release targets', () => {
    expect(MANAGED_BUN_VERSION).toBe('1.4.2')
    expect(Object.keys(MANAGED_BUN_ASSETS).sort()).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-x64',
      'win32-arm64',
      'win32-x64',
    ])
    expect(resolveManagedBunAsset({ platform: 'darwin', arch: 'arm64' })).toMatchObject({
      assetName: 'bun-darwin-aarch64.zip',
      binaryName: 'bun',
      sha256: '90987a3a16d7db556d886ac3d551e7b6d3edf0a1cf43acaed622e8676be1d12f',
    })
    expect(resolveManagedBunAsset({ platform: 'win32', arch: 'x64' })).toMatchObject({
      assetName: 'bun-windows-x64.zip',
      binaryName: 'bun.exe',
      sha256: 'ce4c17497b2f29712a99d3d53f028de28cd42e3bacb8589599e7f000e49b6405',
    })
    expect(() => resolveManagedBunAsset({ platform: 'freebsd', arch: 'x64' })).toThrow(/Unsupported platform/)
  })

  it('downloads, verifies SHA-256, extracts, stages atomically, and reuses cached binary', async () => {
    const spec = resolveManagedBunAsset()
    const fakeBunScript = Buffer.from('#!/usr/bin/env node\nconsole.log("managed-bun-1.4.2")\n', 'utf8')
    const zipBytes = buildStoredZipBuffer([
      { path: `bun-archive-folder/${spec.binaryName}`, content: fakeBunScript },
    ])
    const zipSha256 = createHash('sha256').update(zipBytes).digest('hex')

    let hits = 0
    server = createServer((req, res) => {
      hits += 1
      if (req.url === `/${spec.assetName}`) {
        res.writeHead(200, { 'Content-Type': 'application/zip' })
        res.end(zipBytes)
        return
      }
      res.writeHead(404)
      res.end('not found')
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port
    process.env['OPENALICE_MANAGED_BUN_BASE_URL'] = `http://127.0.0.1:${port}/`

    const toolchainsRootDir = join(tempDir, 'toolchains')
    const binPath = await ensureManagedBunBinary({
      toolchainsRootDir,
      expectedSha256: zipSha256,
    })

    expect(binPath).toBe(join(toolchainsRootDir, 'bun', '1.4.2', 'bin', spec.binaryName))
    expect(existsSync(binPath)).toBe(true)
    expect(await readFile(binPath, 'utf8')).toContain('managed-bun-1.4.2')
    expect(hits).toBe(1)

    // Subsequent call hits disk cache immediately without making HTTP requests
    const cachedBinPath = await ensureManagedBunBinary({
      toolchainsRootDir,
      expectedSha256: zipSha256,
    })
    expect(cachedBinPath).toBe(binPath)
    expect(hits).toBe(1)
  })

  it('rejects SHA-256 mismatch strictly before extraction against official pinned digest', async () => {
    const spec = resolveManagedBunAsset()
    const tamperedZip = buildStoredZipBuffer([
      { path: `tampered/${spec.binaryName}`, content: Buffer.from('untrusted', 'utf8') },
    ])

    server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/zip' })
      res.end(tamperedZip)
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port
    const toolchainsRootDir = join(tempDir, 'toolchains-tampered')

    await expect(
      ensureManagedBunBinary({
        baseUrl: `http://127.0.0.1:${port}`,
        toolchainsRootDir,
      }),
    ).rejects.toThrow(/SHA-256 mismatch/)

    expect(existsSync(join(toolchainsRootDir, 'bun', '1.4.2'))).toBe(false)
  })

  it('deduplicates concurrent in-process bootstrap calls to a single download and extraction', async () => {
    const spec = resolveManagedBunAsset()
    const zipBytes = buildStoredZipBuffer([
      { path: `bun-concurrent/${spec.binaryName}`, content: Buffer.from('#!/bin/sh\necho ok\n', 'utf8') },
    ])
    const zipSha256 = createHash('sha256').update(zipBytes).digest('hex')

    let hits = 0
    server = createServer((_req, res) => {
      hits += 1
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/zip' })
        res.end(zipBytes)
      }, 40)
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port
    const toolchainsRootDir = join(tempDir, 'toolchains-concurrent')

    const opts = {
      baseUrl: `http://127.0.0.1:${port}`,
      toolchainsRootDir,
      expectedSha256: zipSha256,
    }
    const [p1, p2, p3, p4] = await Promise.all([
      ensureManagedBunBinary(opts),
      ensureManagedBunBinary(opts),
      ensureManagedBunBinary(opts),
      ensureManagedBunBinary(opts),
    ])

    expect(hits).toBe(1)
    expect(p1).toBe(p2)
    expect(p2).toBe(p3)
    expect(p3).toBe(p4)
    expect(existsSync(p1)).toBe(true)
  })

  it('throws clear missing-package-manager error immediately when OPENALICE_DISABLE_MANAGED_BUN=1', async () => {
    let hits = 0
    server = createServer((_req, res) => {
      hits += 1
      res.writeHead(200)
      res.end()
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port

    process.env['OPENALICE_DISABLE_MANAGED_BUN'] = '1'
    await expect(
      ensureManagedBunBinary({
        baseUrl: `http://127.0.0.1:${port}`,
        toolchainsRootDir: join(tempDir, 'toolchains-disabled'),
      }),
    ).rejects.toThrow(/neither bun, npm, nor pnpm was found on PATH/)
    expect(hits).toBe(0)
  })
})
