#!/usr/bin/env bun

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { HotBundleStore, type ResolvedHotBundle } from '@traderalice/update-lifecycle/node'
import { INTERNAL_BOOTSTRAP_ROLE } from '../../../src/workspaces/bootstrap-runtime.js'
import { isBunStandalone } from '../src/bun-standalone.mjs'
import { parseInternalRole } from '../src/internal-role.js'

const WORKSPACE_CLI_FLAG = '--workspace-cli'
const NATIVE_SHELL_VERSION = globalThis.__OPENALICE_BUILD_VERSION__

declare global {
  // Prevent the dynamically selected service module from also running its
  // legacy direct-entry wrapper inside the standalone executable.
  // eslint-disable-next-line no-var
  var __OPENALICE_INTERNAL_ROLE_DISPATCH__: boolean | undefined
}

function isCliHotBundleEnabled(): boolean {
  if (process.env['OPENALICE_DISABLE_HOT_BUNDLE'] === '1') return false
  return Boolean(NATIVE_SHELL_VERSION) && (
    isBunStandalone() || process.env['OPENALICE_ENABLE_HOT_BUNDLE'] === '1'
  )
}

function resolveCliBundlesRoot(): string {
  return (
    process.env['OPENALICE_BUNDLES_DIR']?.trim() ||
    join(
      process.env['HOME'] || process.env['USERPROFILE'] || homedir(),
      '.openalice-client',
      'bundles',
    )
  )
}

async function runAliceWithHotBundleWatchdog(): Promise<void> {
  if (!isCliHotBundleEnabled() || !NATIVE_SHELL_VERSION) {
    const { runAliceEntrypoint } = await import('../../../src/main.js')
    await runAliceEntrypoint()
    return
  }

  const store = new HotBundleStore(resolveCliBundlesRoot())
  const originalAppHome = process.env['OPENALICE_APP_HOME']
  let candidate: ResolvedHotBundle | null = await store
    .selectBootBundle({ shellVersion: NATIVE_SHELL_VERSION })
    .catch(() => null)

  while (candidate) {
    try {
      process.env['OPENALICE_APP_HOME'] = candidate.rootDir
      globalThis.__OPENALICE_BUILD_VERSION__ = candidate.version
      const mod = (await import(pathToFileURL(candidate.aliceEntry).href)) as {
        runAliceEntrypoint?: () => Promise<void>
      }
      if (typeof mod.runAliceEntrypoint !== 'function') {
        throw new Error('Hot bundle did not export runAliceEntrypoint()')
      }
      await mod.runAliceEntrypoint()
      await store.markBootHealthy(candidate.version)
      return
    } catch (error) {
      const errName = (error as { name?: string } | null)?.name
      if (errName === 'RuntimeAlreadyRunningError') {
        throw error
      }
      const reason = error instanceof Error ? error.message : String(error)
      process.stderr.write(
        `[hot-bundle] bundle ${candidate.version} failed during startup (${reason}); quarantining and rolling back\n`,
      )
      candidate = await store
        .rollbackFailedBoot({
          failedVersion: candidate.version,
          reason,
          shellVersion: NATIVE_SHELL_VERSION,
        })
        .catch(() => null)
    }
  }

  if (originalAppHome !== undefined) process.env['OPENALICE_APP_HOME'] = originalAppHome
  else delete process.env['OPENALICE_APP_HOME']
  globalThis.__OPENALICE_BUILD_VERSION__ = NATIVE_SHELL_VERSION
  const { runAliceEntrypoint } = await import('../../../src/main.js')
  await runAliceEntrypoint()
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  if (argv[0] === WORKSPACE_CLI_FLAG) {
    const binary = argv[1]
    if (!binary || !['alice', 'alice-workspace', 'alice-uta', 'traderhub'].includes(binary)) {
      throw new Error(`invalid private Workspace CLI name: ${binary ?? '(missing)'}`)
    }
    globalThis.__OPENALICE_INTERNAL_ROLE_DISPATCH__ = true
    process.env['OPENALICE_CLI_BIN'] = binary
    process.argv.splice(2, process.argv.length - 2, ...argv.slice(2))
    const hotWorkspaceCli = process.env['OPENALICE_APP_HOME']
      ? join(process.env['OPENALICE_APP_HOME'], 'src/workspaces/cli/bin/openalice-cli.cjs')
      : ''
    const loaded = (hotWorkspaceCli && existsSync(hotWorkspaceCli)
      ? await import(pathToFileURL(hotWorkspaceCli).href)
      : await import('../../../src/workspaces/cli/bin/openalice-cli.cjs')) as {
      main?: () => Promise<void>
      default?: { main?: () => Promise<void> }
    }
    const runWorkspaceCli = loaded.main ?? loaded.default?.main
    if (!runWorkspaceCli) throw new Error('Workspace CLI payload did not export main()')
    await runWorkspaceCli()
    return 0
  }
  const parsed = parseInternalRole(argv)
  if (parsed) {
    globalThis.__OPENALICE_INTERNAL_ROLE_DISPATCH__ = true
    process.argv.splice(2, process.argv.length - 2, ...parsed.argv)
    switch (parsed.role) {
      case 'guardian': {
        if (isCliHotBundleEnabled() && NATIVE_SHELL_VERSION) {
          const store = new HotBundleStore(resolveCliBundlesRoot())
          const active = await store
            .peekEffectiveBundle({ shellVersion: NATIVE_SHELL_VERSION })
            .catch(() => null)
          if (active) {
            process.env['OPENALICE_APP_HOME'] = active.rootDir
            globalThis.__OPENALICE_BUILD_VERSION__ = active.version
          }
        }
        await (await import('../../../scripts/guardian/prod.mjs')).startGuardianRuntime()
        return 0
      }
      case 'alice': {
        await runAliceWithHotBundleWatchdog()
        return 0
      }
      case 'connector': {
        const { startConnectorService } = await import('../../../services/connector/src/main.js')
        await startConnectorService()
        return 0
      }
    }
  }

  // Workspace template bootstrap is a private Alice subprocess role that
  // predates the general role flag. Keep it available from the same binary.
  if (argv[0] === INTERNAL_BOOTSTRAP_ROLE) {
    globalThis.__OPENALICE_INTERNAL_ROLE_DISPATCH__ = true
    await runAliceWithHotBundleWatchdog()
    return 0
  }

  if (isCliHotBundleEnabled() && NATIVE_SHELL_VERSION) {
    process.env['OPENALICE_SHELL_VERSION'] = NATIVE_SHELL_VERSION
    const store = new HotBundleStore(resolveCliBundlesRoot())
    const active = await store
      .peekEffectiveBundle({ shellVersion: NATIVE_SHELL_VERSION })
      .catch(() => null)
    if (active) {
      globalThis.__OPENALICE_BUILD_VERSION__ = active.version
    }
  }

  const { main: runCli } = await import('../src/main.js')
  return runCli(argv)
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`openalice: ${message}\n`)
    const exitCode = (error as { exitCode?: number } | null)?.exitCode
    process.exitCode = Number.isInteger(exitCode) ? exitCode! : 1
  },
)
