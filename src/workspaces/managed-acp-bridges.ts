/**
 * On-demand installer & resolver for standard npm ACP bridge packages
 * (`@agentclientprotocol/claude-agent-acp` and `@agentclientprotocol/codex-acp`),
 * mirroring Tern's `lib/acp/src/install.rs`.
 *
 * Bridges are installed under `<OPENALICE_HOME>/runtime/acp-bridges/<pkg>@<ver>/`
 * only when a user actually launches a Web or Headless ACP session for a CLI
 * that requires an npm ACP adapter. Zero bytes ship in the OpenAlice installer.
 */

import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { atomicWriteFile } from '../core/atomic-write.js'
import { runtimePath } from '../core/paths.js'
import { runtimeProfileFromEnv } from '../core/runtime-profile.js'

const execFileAsync = promisify(execFile)

export interface NpmAcpBridgeSpec {
  readonly packageName: string
  readonly version: string
}

export interface ResolvedAcpBridgeCommand {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

const inFlightInstalls = new Map<string, Promise<string>>()

export function defaultAcpBridgesRoot(env: NodeJS.ProcessEnv = process.env): string {
  const explicitHome = env['OPENALICE_HOME']?.trim()
  if (explicitHome) return resolve(explicitHome, 'runtime', 'acp-bridges')
  return runtimePath('acp-bridges')
}

function sanitizePackageDirName(spec: NpmAcpBridgeSpec): string {
  return `${spec.packageName.replace(/^@/, '').replaceAll('/', '__')}@${spec.version}`
}

export function resolveAcpBridgeEntryPoint(installDir: string, packageName: string): string | null {
  const pkgRoot = join(installDir, 'node_modules', ...packageName.split('/'))
  const pkgJsonPath = join(pkgRoot, 'package.json')
  if (!existsSync(pkgJsonPath)) return null
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
      bin?: string | Record<string, string>
      main?: string
    }
    if (typeof pkg.bin === 'string') {
      const target = resolve(pkgRoot, pkg.bin)
      return existsSync(target) ? target : null
    }
    if (pkg.bin && typeof pkg.bin === 'object') {
      const firstBin = Object.values(pkg.bin).find((v): v is string => typeof v === 'string' && v.length > 0)
      if (firstBin) {
        const target = resolve(pkgRoot, firstBin)
        if (existsSync(target)) return target
      }
    }
    if (typeof pkg.main === 'string') {
      const target = resolve(pkgRoot, pkg.main)
      return existsSync(target) ? target : null
    }
  } catch {
    return null
  }
  return null
}

/**
 * Resolve the Node runtime executable + required env (`ELECTRON_RUN_AS_NODE=1`
 * when running inside packaged Electron without system `node`).
 */
export function resolveManagedNodeRunner(
  env: NodeJS.ProcessEnv = process.env,
): { readonly nodeExec: string; readonly env: Readonly<Record<string, string>> } {
  const profile = runtimeProfileFromEnv(env)
  if (profile.managedNodePath) {
    return {
      nodeExec: profile.managedNodePath,
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }
  }
  return {
    nodeExec: profile.nodeExecPath,
    env: profile.launcher === 'electron-packaged' || profile.launcher === 'electron-dev'
      ? { ELECTRON_RUN_AS_NODE: '1' }
      : {},
  }
}

export async function ensureAcpBridgeInstalled(
  spec: NpmAcpBridgeSpec,
  opts: {
    readonly env?: NodeJS.ProcessEnv
    readonly bridgesRoot?: string
  } = {},
): Promise<string> {
  const env = opts.env ?? process.env
  const root = opts.bridgesRoot ?? defaultAcpBridgesRoot(env)
  const dirName = sanitizePackageDirName(spec)
  const installDir = join(root, dirName)

  const existing = resolveAcpBridgeEntryPoint(installDir, spec.packageName)
  if (existing) return existing

  const lockKey = `${installDir}:${spec.packageName}`
  const running = inFlightInstalls.get(lockKey)
  if (running) return running

  const promise = (async () => {
    const tmpDir = `${installDir}.installing-${process.pid}-${Date.now()}`
    await mkdir(tmpDir, { recursive: true })
    try {
      await atomicWriteFile(
        join(tmpDir, 'package.json'),
        `${JSON.stringify({
          name: 'openalice-acp-bridge-host',
          private: true,
          dependencies: {
            [spec.packageName]: spec.version,
          },
        }, null, 2)}\n`,
      )

      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
      const bunCmd = process.platform === 'win32' ? 'bun.exe' : 'bun'
      let installed = false

      for (const [installer, args] of [
        [bunCmd, ['install', '--production', '--no-save', '--ignore-scripts']],
        [npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts']],
      ] as const) {
        try {
          await execFileAsync(installer, [...args], {
            cwd: tmpDir,
            env: { ...process.env, ...env },
            timeout: 120_000,
            windowsHide: true,
            shell: process.platform === 'win32' && installer.endsWith('.cmd'),
          })
          if (resolveAcpBridgeEntryPoint(tmpDir, spec.packageName)) {
            installed = true
            break
          }
        } catch {
          // Try next package manager fallback.
        }
      }

      if (!installed) {
        throw new Error(
          `Could not install ACP adapter ${spec.packageName}@${spec.version}. Ensure bun or npm is available on PATH.`,
        )
      }

      await mkdir(dirname(installDir), { recursive: true })
      await rm(installDir, { recursive: true, force: true }).catch(() => undefined)
      const { rename } = await import('node:fs/promises')
      await rename(tmpDir, installDir)

      const entry = resolveAcpBridgeEntryPoint(installDir, spec.packageName)
      if (!entry) {
        throw new Error(`Installed ${spec.packageName}@${spec.version}, but could not locate its CLI entry point.`)
      }
      return entry
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })().finally(() => {
    inFlightInstalls.delete(lockKey)
  })

  inFlightInstalls.set(lockKey, promise)
  return promise
}

export async function resolveNpmAcpBridgeLaunch(
  spec: NpmAcpBridgeSpec,
  opts: {
    readonly env?: NodeJS.ProcessEnv
    readonly bridgesRoot?: string
    readonly cliEnvVar?: string
    readonly cliExecutablePath?: string | null
  } = {},
): Promise<ResolvedAcpBridgeCommand> {
  const env = opts.env ?? process.env
  const entry = await ensureAcpBridgeInstalled(spec, opts)
  const runner = resolveManagedNodeRunner(env)
  return {
    command: runner.nodeExec,
    args: [entry],
    env: {
      ...runner.env,
      ...(opts.cliEnvVar && opts.cliExecutablePath
        ? { [opts.cliEnvVar]: opts.cliExecutablePath }
        : {}),
    },
  }
}
