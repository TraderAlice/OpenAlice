/**
 * On-demand local dependency manager for UTA Broker Plugins.
 *
 * Zero-dependency plugins (e.g. `alpaca`, `ibkr`, `leverup`) run immediately from
 * `default/brokers/<id>/` with no installation step.
 *
 * SDK-backed plugins (e.g. `ccxt`, `longbridge`, or Python `pyproject.toml` plugins)
 * carry a plain-text `package.json` or `pyproject.toml`. When the user installs or
 * activates one, its source files are staged into `$OPENALICE_HOME/data/uta-brokers/<id>/`
 * and dependencies are installed locally via `bun` / `npm` / `pnpm` (or `uv` / `pip`),
 * keeping heavy/native vendor SDKs completely out of OpenAlice's core release artifacts.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, readdir } from 'node:fs/promises'
import { dirname, delimiter, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { buildScriptEnv } from '../../market-data/datafeed/script-runner.js'
import {
  ensureManagedBunBinary,
  isManagedBunDisabled,
  type EnsureManagedBunOptions,
} from './managed-bun-toolchain.js'

export interface PluginDependencyStatus {
  requiresInstall: boolean
  installed: boolean
  missingPackages: string[]
  packageManager?: 'bun' | 'npm' | 'pnpm' | 'uv' | 'pip'
  stagedDir?: string
  reason?: string
}

function findBin(name: string, pathEnv: string | undefined): string | null {
  if (!pathEnv) return null
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, `${name}${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

async function readDeclaredNpmDeps(dir: string): Promise<string[]> {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) return []
  try {
    const raw = JSON.parse(await readFile(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>
    }
    return Object.keys(raw.dependencies ?? {}).filter((k) => !k.startsWith('@traderalice/'))
  } catch {
    return []
  }
}

function canResolveNpmDep(baseDir: string, pkgName: string): boolean {
  try {
    const req = createRequire(join(baseDir, 'package.json'))
    req.resolve(pkgName)
    return true
  } catch {
    return existsSync(join(baseDir, 'node_modules', pkgName))
  }
}

export async function checkPluginDependencies(
  sourceDir: string,
  stagedDir?: string,
): Promise<PluginDependencyStatus> {
  const npmDeps = await readDeclaredNpmDeps(sourceDir)
  const hasPyproject = existsSync(join(sourceDir, 'pyproject.toml'))

  if (npmDeps.length === 0 && !hasPyproject) {
    return { requiresInstall: false, installed: true, missingPackages: [] }
  }

  if (npmDeps.length > 0) {
    // Check stagedDir first (if staged), then sourceDir (e.g. monorepo workspace / user workspace).
    const probeDirs = [stagedDir, sourceDir].filter((d): d is string => Boolean(d && existsSync(d)))
    const missing = npmDeps.filter((dep) => !probeDirs.some((d) => canResolveNpmDep(d, dep)))
    return {
      requiresInstall: true,
      installed: missing.length === 0,
      missingPackages: missing,
      ...(stagedDir ? { stagedDir } : {}),
      ...(missing.length > 0
        ? { reason: `Missing local dependencies: ${missing.join(', ')}. Run install to fetch them.` }
        : {}),
    }
  }

  // Python pyproject.toml check
  const checkDirs = [stagedDir, sourceDir].filter((d): d is string => Boolean(d && existsSync(d)))
  const hasVenv = checkDirs.some((d) =>
    existsSync(process.platform === 'win32' ? join(d, '.venv', 'Scripts', 'python.exe') : join(d, '.venv', 'bin', 'python')),
  )
  const env = buildScriptEnv(sourceDir)
  const hasUv = Boolean(findBin('uv', env['PATH']))
  const pyReady = hasVenv || hasUv
  return {
    requiresInstall: true,
    installed: pyReady,
    missingPackages: pyReady ? [] : ['pyproject.toml (.venv)'],
    ...(stagedDir ? { stagedDir } : {}),
    ...(!pyReady ? { reason: 'Python plugin requires `.venv` or `uv` on PATH.' } : {}),
  }
}

/**
 * Sync non-node_modules source files from `builtinPluginDir` into `stagedDir`
 * so updates to built-in `.ts` plugin code take effect without wiping `node_modules`.
 */
export async function syncBuiltinPluginToStage(builtinPluginDir: string, stagedDir: string): Promise<void> {
  await mkdir(stagedDir, { recursive: true })
  const entries = await readdir(builtinPluginDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.venv') continue
    const src = resolve(builtinPluginDir, entry.name)
    const dst = resolve(stagedDir, entry.name)
    await cp(src, dst, { recursive: true, force: true })
  }
  // Copy shared sibling helpers (`_sdk.ts`, `_shared.ts`) into stage parent so relative `../_sdk.ts` resolves outside default/brokers.
  const builtinParent = dirname(resolve(builtinPluginDir))
  const stagedParent = dirname(resolve(stagedDir))
  for (const helper of ['_sdk.ts', '_shared.ts']) {
    const helperSrc = join(builtinParent, helper)
    if (existsSync(helperSrc)) {
      await cp(helperSrc, join(stagedParent, helper), { force: true })
    }
  }
}

function runInstallCommand(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs = 180_000): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    let output = ''
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: process.platform === 'win32' && (cmd.endsWith('.cmd') || cmd.endsWith('.bat')),
    })
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      rejectPromise(new Error(`Dependency installation timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const onChunk = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-16_384)
    }
    child.stdout?.on('data', onChunk)
    child.stderr?.on('data', onChunk)
    child.once('error', (err) => {
      clearTimeout(timer)
      rejectPromise(err)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code === 0) {
        resolvePromise()
      } else {
        const tail = output.trim().split(/\r?\n/).slice(-6).join(' | ')
        rejectPromise(new Error(`Command "${cmd} ${args.join(' ')}" exited with code ${code}${tail ? `: ${tail}` : ''}`))
      }
    })
  })
}

export interface InstallPluginDependenciesOptions {
  sourceDir: string
  targetDir: string
  /** Optional environment overrides (e.g. scoped PATH in tests). */
  extraEnv?: Record<string, string>
  /** Optional runtime executable override when running inside a compiled standalone Bun CLI. */
  execPath?: string
  /** Optional overrides forwarded to the lazy managed Bun bootstrapper when no package manager is on PATH. */
  managedBunOpts?: EnsureManagedBunOptions
}

export async function installPluginDependencies(
  opts: InstallPluginDependenciesOptions,
): Promise<PluginDependencyStatus> {
  const { sourceDir, targetDir } = opts
  if (resolve(sourceDir) !== resolve(targetDir)) {
    await syncBuiltinPluginToStage(sourceDir, targetDir)
  } else {
    await mkdir(dirname(targetDir), { recursive: true })
  }

  const env = buildScriptEnv(targetDir, opts.extraEnv)
  const npmDeps = await readDeclaredNpmDeps(targetDir)

  if (npmDeps.length > 0) {
    const isBunStandalone = Boolean(
      (globalThis as { __OPENALICE_BUN_STANDALONE__?: boolean }).__OPENALICE_BUN_STANDALONE__,
    )
    if (isBunStandalone) {
      env['BUN_BE_BUN'] = '1'
    }
    const runtimeExecPath = opts.execPath ?? process.execPath
    const bunBin = (isBunStandalone || process.versions['bun'])
      ? runtimeExecPath
      : findBin('bun', env['PATH'])
    const npmBin = findBin('npm', env['PATH'])
    const pnpmBin = findBin('pnpm', env['PATH'])

    if (bunBin) {
      await runInstallCommand(bunBin, ['install', '--production'], targetDir, env)
    } else if (npmBin) {
      await runInstallCommand(npmBin, ['install', '--omit=dev', '--no-audit', '--no-fund'], targetDir, env)
    } else if (pnpmBin) {
      await runInstallCommand(pnpmBin, ['install', '--prod'], targetDir, env)
    } else if (isManagedBunDisabled(env)) {
      throw new Error(
        `Cannot install dependencies (${npmDeps.join(', ')}): neither bun, npm, nor pnpm was found on PATH.`,
      )
    } else {
      const managedBunBin = await ensureManagedBunBinary(opts.managedBunOpts)
      await runInstallCommand(managedBunBin, ['install', '--production'], targetDir, env)
    }
  } else if (existsSync(join(targetDir, 'pyproject.toml'))) {
    const uvBin = findBin('uv', env['PATH'])
    const pyBin = findBin('python3', env['PATH']) ?? findBin('python', env['PATH'])
    if (uvBin) {
      await runInstallCommand(uvBin, ['sync'], targetDir, env)
    } else if (pyBin) {
      await runInstallCommand(pyBin, ['-m', 'venv', '.venv'], targetDir, env)
      const pipBin = process.platform === 'win32'
        ? join(targetDir, '.venv', 'Scripts', 'pip.exe')
        : join(targetDir, '.venv', 'bin', 'pip')
      await runInstallCommand(pipBin, ['install', '.'], targetDir, env)
    } else {
      throw new Error('Cannot install Python plugin dependencies: neither `uv` nor `python3` was found on PATH.')
    }
  }

  return checkPluginDependencies(sourceDir, targetDir)
}
