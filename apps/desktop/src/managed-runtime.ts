import { existsSync, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export interface ManagedRuntimeEnvOptions {
  readonly appHome: string
  /** Optional shipped factory runtime root used to resolve OS-specific `vendor/` binaries when booting a platform-neutral hot bundle. */
  readonly factoryAppHome?: string
  readonly launcherMode: 'electron-dev' | 'electron-packaged'
  readonly platform?: NodeJS.Platform
  readonly arch?: NodeJS.Architecture
  readonly execPath?: string
}

function existingFile(path: string): string | null {
  try {
    return existsSync(path) && statSync(path).isFile() ? path : null
  } catch {
    return null
  }
}

function existingDir(path: string): string | null {
  try {
    return existsSync(path) && statSync(path).isDirectory() ? path : null
  } catch {
    return null
  }
}

/**
 * Describe only the managed capabilities that are actually present in the
 * application resource tree. The backend consumes these paths as one runtime
 * profile and prepends the toolchain entries to every Workspace process.
 */
export function resolveManagedRuntimeEnv(opts: ManagedRuntimeEnvOptions): Record<string, string> {
  const platform = opts.platform ?? process.platform
  const arch = opts.arch ?? process.arch
  const platformArch = `${platform}-${arch}`
  const out: Record<string, string> = {
    OPENALICE_RUNTIME_PROFILE: opts.launcherMode,
  }

  const nodeExec = existingFile(opts.execPath ?? process.execPath)
  if (nodeExec) {
    out.OPENALICE_MANAGED_NODE_PATH = nodeExec
    // Legacy alias read by existing workspace CLI shims (`alice-uta`, `alice-workspace`).
    out.OPENALICE_MANAGED_PI_NODE_PATH = nodeExec
  }

  const toolchainPaths: string[] = []
  const vendorRoots = opts.factoryAppHome && opts.factoryAppHome !== opts.appHome
    ? [opts.appHome, opts.factoryAppHome]
    : [opts.appHome]
  const executableSuffix = platform === 'win32' ? '.exe' : ''
  for (const root of vendorRoots) {
    const searchToolsBin = existingDir(join(
      root,
      'vendor',
      'tools',
      platformArch,
      'bin',
    ))
    if (
      searchToolsBin &&
      existingFile(join(searchToolsBin, `fd${executableSuffix}`)) &&
      existingFile(join(searchToolsBin, `rg${executableSuffix}`))
    ) {
      toolchainPaths.push(searchToolsBin)
      break
    }
  }

  if (platform === 'win32') {
    const gitDir = vendorRoots
      .map(root => existingDir(join(root, 'vendor', 'git', platformArch)))
      .find((dir): dir is string => dir !== null) ?? null
    if (gitDir) {
      out.OPENALICE_MANAGED_GIT_DIR = gitDir
      out.LOCAL_GIT_DIRECTORY = gitDir

      const gitBin =
        existingFile(join(gitDir, 'cmd', 'git.exe')) ??
        existingFile(join(gitDir, 'bin', 'git.exe')) ??
        existingFile(join(gitDir, 'mingw64', 'bin', 'git.exe')) ??
        existingFile(join(gitDir, 'clangarm64', 'bin', 'git.exe'))
      if (gitBin) out.OPENALICE_MANAGED_GIT_BIN = gitBin

      const shellPath =
        existingFile(join(gitDir, 'bin', 'bash.exe')) ??
        existingFile(join(gitDir, 'usr', 'bin', 'bash.exe'))
      if (shellPath) out.OPENALICE_MANAGED_SHELL_PATH = shellPath

      for (const rel of ['cmd', 'bin', 'usr/bin', 'mingw64/bin', 'clangarm64/bin']) {
        const dir = existingDir(join(gitDir, ...rel.split('/')))
        if (dir) toolchainPaths.push(dir)
      }
    }
  } else if (opts.launcherMode === 'electron-packaged') {
    const shellPath = existingFile('/bin/bash') ?? existingFile('/bin/sh')
    if (shellPath) out.OPENALICE_MANAGED_SHELL_PATH = shellPath
  }

  if (toolchainPaths.length > 0) {
    out.OPENALICE_MANAGED_TOOLCHAIN_PATH = toolchainPaths.join(delimiter)
  }

  return out
}
