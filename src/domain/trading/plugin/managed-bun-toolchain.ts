/**
 * Lazy, zero-config Bun toolchain bootstrapper for bare-OS Desktop installations.
 *
 * When a non-developer macOS/Windows/Linux trader activates an SDK-backed broker
 * plugin (e.g. `ccxt` or `longbridge`) without `bun`, `npm`, or `pnpm` on PATH,
 * OpenAlice lazily fetches the pinned official Bun v1.4.2 release archive,
 * verifies its SHA-256 digest BEFORE extraction, and atomically installs it under
 * the machine-local runtime directory (`$OPENALICE_HOME/runtime/toolchains/bun/1.4.2`).
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { runtimePath } from '@/core/paths.js'

export const MANAGED_BUN_VERSION = '1.4.2'
export const DEFAULT_MANAGED_BUN_BASE_URL = `https://github.com/oven-sh/bun/releases/download/bun-v${MANAGED_BUN_VERSION}`

export interface ManagedBunAssetSpec {
  readonly platformArch: string
  readonly assetName: string
  readonly binaryName: 'bun' | 'bun.exe'
  readonly sha256: string
}

/**
 * Verified official SHA-256 digests from:
 * `https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/SHASUMS256.txt`
 */
export const MANAGED_BUN_ASSETS: Readonly<Record<string, ManagedBunAssetSpec>> = {
  'darwin-arm64': {
    platformArch: 'darwin-arm64',
    assetName: 'bun-darwin-aarch64.zip',
    binaryName: 'bun',
    sha256: '90987a3a16d7db556d886ac3d551e7b6d3edf0a1cf43acaed622e8676be1d12f',
  },
  'darwin-x64': {
    platformArch: 'darwin-x64',
    assetName: 'bun-darwin-x64.zip',
    binaryName: 'bun',
    sha256: '80520d7e17526308c9185d261679ac6d27798d3803a0e9f7ff9121ab8affb012',
  },
  'linux-arm64': {
    platformArch: 'linux-arm64',
    assetName: 'bun-linux-aarch64.zip',
    binaryName: 'bun',
    sha256: '54328bbc2d9c8e0c9f892c544d66c57a83b84139e34909e5ee81758f1ac8fda7',
  },
  'linux-x64': {
    platformArch: 'linux-x64',
    assetName: 'bun-linux-x64.zip',
    binaryName: 'bun',
    sha256: '36368faef7527875d5ffa52e53cd48021741f2a83eb6208a8dd64068d422a913',
  },
  'win32-arm64': {
    platformArch: 'win32-arm64',
    assetName: 'bun-windows-aarch64.zip',
    binaryName: 'bun.exe',
    sha256: 'a7a16b876a305fd1029c66dbd27007b4f6112ae896532f675878731a21e50cfd',
  },
  'win32-x64': {
    platformArch: 'win32-x64',
    assetName: 'bun-windows-x64.zip',
    binaryName: 'bun.exe',
    sha256: 'ce4c17497b2f29712a99d3d53f028de28cd42e3bacb8589599e7f000e49b6405',
  },
}

export interface EnsureManagedBunOptions {
  baseUrl?: string
  toolchainsRootDir?: string
  platform?: NodeJS.Platform
  arch?: string
  /** Test-only override for offline fixture archives; production always enforces official pinned SHA-256 digests. */
  expectedSha256?: string
}

const inFlightBootstraps = new Map<string, Promise<string>>()

export function isManagedBunDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['OPENALICE_DISABLE_MANAGED_BUN'] === '1' || process.env['OPENALICE_DISABLE_MANAGED_BUN'] === '1'
}

export function resolveManagedBunAsset(opts?: {
  platform?: NodeJS.Platform
  arch?: string
}): ManagedBunAssetSpec {
  const platform = opts?.platform ?? process.platform
  const arch = opts?.arch ?? process.arch
  const key = `${platform}-${arch}`
  const spec = MANAGED_BUN_ASSETS[key]
  if (!spec) {
    throw new Error(`Unsupported platform/architecture for managed Bun toolchain: ${key}`)
  }
  return spec
}

function resolveTarCommand(): string {
  if (process.platform !== 'win32') return 'tar'
  const systemRoot = process.env['SystemRoot'] ?? process.env['WINDIR']
  const systemTar = systemRoot ? resolve(systemRoot, 'System32', 'tar.exe') : null
  return systemTar && existsSync(systemTar) ? systemTar : 'tar.exe'
}

function runCommand(cmd: string, args: string[], timeoutMs = 60_000): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    let stderr = ''
    const child = spawn(cmd, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    })
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      rejectPromise(new Error(`Command "${cmd} ${args.join(' ')}" timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4_096)
    })
    child.once('error', (err) => {
      clearTimeout(timer)
      rejectPromise(err)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) {
        resolvePromise()
      } else {
        const detail = stderr.trim()
        rejectPromise(
          new Error(`Command "${cmd} ${args.join(' ')}" exited with code ${code}${detail ? `: ${detail}` : ''}`),
        )
      }
    })
  })
}

async function extractZipArchive(archivePath: string, extractDir: string): Promise<void> {
  const tarCmd = resolveTarCommand()
  try {
    await runCommand(tarCmd, ['-xf', archivePath, '-C', extractDir])
    return
  } catch (tarErr) {
    if (process.platform === 'win32') {
      throw tarErr
    }
    // GNU tar on Linux cannot unpack .zip archives; fall back to POSIX `unzip`.
    try {
      await runCommand('unzip', ['-q', archivePath, '-d', extractDir])
    } catch (unzipErr) {
      const tarMsg = tarErr instanceof Error ? tarErr.message : String(tarErr)
      const unzipMsg = unzipErr instanceof Error ? unzipErr.message : String(unzipErr)
      throw new Error(`Failed to extract managed Bun zip archive (tar: ${tarMsg}; unzip: ${unzipMsg})`)
    }
  }
}

function findFileRecursively(root: string, fileName: string): string | null {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const fullPath = resolve(root, entry.name)
    if (entry.isFile() && entry.name === fileName) {
      return fullPath
    }
    if (entry.isDirectory()) {
      const nested = findFileRecursively(fullPath, fileName)
      if (nested) return nested
    }
  }
  return null
}

async function bootstrapManagedBunInternal(params: {
  spec: ManagedBunAssetSpec
  baseUrl: string
  bunRootDir: string
  finalInstallDir: string
  finalBinPath: string
  expectedSha256: string
}): Promise<string> {
  const { spec, baseUrl, bunRootDir, finalInstallDir, finalBinPath, expectedSha256 } = params
  if (existsSync(finalBinPath)) {
    return finalBinPath
  }

  const downloadUrl = `${baseUrl}/${spec.assetName}`
  const res = await fetch(downloadUrl, { signal: AbortSignal.timeout(120_000) })
  if (!res.ok) {
    throw new Error(`Failed to download managed Bun toolchain (${downloadUrl}): HTTP ${res.status}`)
  }
  const bytes = Buffer.from(await res.arrayBuffer())

  // Verify SHA-256 strictly BEFORE writing or extracting any archive bytes.
  const actualSha256 = createHash('sha256').update(bytes).digest('hex')
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `Managed Bun SHA-256 mismatch for ${spec.assetName}: expected ${expectedSha256}, got ${actualSha256}`,
    )
  }

  const tempWorkDir = await mkdtemp(resolve(tmpdir(), 'openalice-managed-bun-'))
  try {
    const archivePath = resolve(tempWorkDir, spec.assetName)
    const extractDir = resolve(tempWorkDir, 'extracted')
    await mkdir(extractDir, { recursive: true })
    await writeFile(archivePath, bytes)
    await extractZipArchive(archivePath, extractDir)

    const extractedBin = findFileRecursively(extractDir, spec.binaryName)
    if (!extractedBin) {
      throw new Error(`Managed Bun binary "${spec.binaryName}" missing after extracting ${spec.assetName}`)
    }

    await mkdir(bunRootDir, { recursive: true })
    let stagingDir: string | null = await mkdtemp(resolve(bunRootDir, `.staging-${MANAGED_BUN_VERSION}-`))
    try {
      const stagedBinDir = resolve(stagingDir, 'bin')
      await mkdir(stagedBinDir, { recursive: true })
      const stagedBinPath = resolve(stagedBinDir, spec.binaryName)
      await copyFile(extractedBin, stagedBinPath)
      if (process.platform !== 'win32') {
        await chmod(stagedBinPath, 0o755)
      }

      if (!existsSync(finalBinPath)) {
        if (existsSync(finalInstallDir)) {
          await rm(finalInstallDir, { recursive: true, force: true })
        }
        try {
          await rename(stagingDir, finalInstallDir)
          stagingDir = null
        } catch (renameErr) {
          if (!existsSync(finalBinPath)) {
            throw renameErr
          }
        }
      }
    } finally {
      if (stagingDir) {
        await rm(stagingDir, { recursive: true, force: true })
      }
    }
  } finally {
    await rm(tempWorkDir, { recursive: true, force: true })
  }

  if (!existsSync(finalBinPath)) {
    throw new Error(`Managed Bun installation failed: expected binary at ${finalBinPath}`)
  }
  return finalBinPath
}

export async function ensureManagedBunBinary(opts?: EnsureManagedBunOptions): Promise<string> {
  if (isManagedBunDisabled()) {
    throw new Error(
      'Cannot install dependencies: neither bun, npm, nor pnpm was found on PATH (OPENALICE_DISABLE_MANAGED_BUN=1).',
    )
  }

  const spec = resolveManagedBunAsset({ platform: opts?.platform, arch: opts?.arch })
  const toolchainsRootDir = opts?.toolchainsRootDir
    ? resolve(opts.toolchainsRootDir)
    : runtimePath('toolchains')
  const bunRootDir = resolve(toolchainsRootDir, 'bun')
  const finalInstallDir = resolve(bunRootDir, MANAGED_BUN_VERSION)
  const finalBinPath = resolve(finalInstallDir, 'bin', spec.binaryName)

  if (existsSync(finalBinPath)) {
    return finalBinPath
  }

  const baseUrl = (
    opts?.baseUrl ??
    process.env['OPENALICE_MANAGED_BUN_BASE_URL'] ??
    DEFAULT_MANAGED_BUN_BASE_URL
  ).replace(/\/+$/, '')
  const expectedSha256 = (opts?.expectedSha256 ?? spec.sha256).toLowerCase()
  const dedupeKey = `${finalInstallDir}::${spec.platformArch}`

  const existing = inFlightBootstraps.get(dedupeKey)
  if (existing) {
    return existing
  }

  const task = bootstrapManagedBunInternal({
    spec,
    baseUrl,
    bunRootDir,
    finalInstallDir,
    finalBinPath,
    expectedSha256,
  }).finally(() => {
    inFlightBootstraps.delete(dedupeKey)
  })

  inFlightBootstraps.set(dedupeKey, task)
  return task
}
