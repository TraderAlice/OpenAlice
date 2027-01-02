import { join } from 'node:path'
import {
  CURRENT_SHELL_API_VERSION,
  releaseChannelForVersion,
  type HotBundleChannel,
  type HotBundlePhase,
  type HotBundleStatus,
} from '@traderalice/update-lifecycle'
import {
  HotBundleStore,
  type DiscoverAndStageResult,
  type ResolvedHotBundle,
} from '@traderalice/update-lifecycle/node'

export interface FactoryDesktopRuntime {
  readonly appHome: string
  readonly aliceEntry: string
  readonly connectorEntry: string
  readonly uiRoot: string
  readonly shellPackageJson: string
}

export interface DesktopRuntimeTarget {
  readonly version: string
  readonly isHotBundle: boolean
  readonly appHome: string
  readonly factoryAppHome: string
  readonly aliceEntry: string
  readonly connectorEntry: string
  readonly uiRoot: string
  readonly shellPackageJson: string
}

export interface DesktopHotBundleControllerOptions {
  readonly userDataDir: string
  readonly shellVersion: string
  readonly shellApiVersion?: number
  readonly enabled: boolean
  readonly factoryRuntime: FactoryDesktopRuntime
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly trustedPublicKeys?: Readonly<Record<string, string>>
  readonly onDiagnostic?: (message: string) => void
}

const DEFAULT_HOT_BUNDLE_BASE_URL = 'https://download.openalice.ai'
const INITIAL_AUTO_CHECK_DELAY_MS = 45_000
const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1_000

export function isHotBundleRuntimeEnabled(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env['OPENALICE_DISABLE_HOT_BUNDLE'] === '1') return false
  return isPackaged || env['OPENALICE_ENABLE_HOT_BUNDLE'] === '1'
}

export function resolveDesktopBundlesRoot(
  userDataDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return env['OPENALICE_BUNDLES_DIR']?.trim() || join(userDataDir, 'bundles')
}

export class DesktopHotBundleController {
  readonly store: HotBundleStore
  readonly shellVersion: string
  readonly shellApiVersion: number
  readonly enabled: boolean
  readonly factoryRuntime: FactoryDesktopRuntime
  private readonly baseUrl: string
  private readonly fetchImpl?: typeof fetch
  private readonly trustedPublicKeys?: Readonly<Record<string, string>>
  private readonly onDiagnostic?: (message: string) => void

  private activeBundle: ResolvedHotBundle | null = null
  private transientPhase: HotBundlePhase | null = null
  private transientVersion: string | undefined
  private transientMessage: string | undefined
  private checkInFlight: Promise<HotBundleStatus> | null = null
  private applyInFlight: Promise<HotBundleStatus> | null = null
  private reloadHandler: (() => Promise<void>) | null = null
  private autoCheckTimers: Array<ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>> = []
  private readonly listeners = new Set<(status: HotBundleStatus) => void>()

  constructor(opts: DesktopHotBundleControllerOptions) {
    this.store = new HotBundleStore(resolveDesktopBundlesRoot(opts.userDataDir))
    this.shellVersion = opts.shellVersion
    this.shellApiVersion = opts.shellApiVersion ?? CURRENT_SHELL_API_VERSION
    this.enabled = opts.enabled
    this.factoryRuntime = opts.factoryRuntime
    this.baseUrl = (
      opts.baseUrl ??
      process.env['OPENALICE_HOT_BUNDLE_BASE_URL']?.trim() ??
      DEFAULT_HOT_BUNDLE_BASE_URL
    ).replace(/\/+$/, '')
    this.fetchImpl = opts.fetchImpl
    this.trustedPublicKeys = opts.trustedPublicKeys
    this.onDiagnostic = opts.onDiagnostic
  }

  onStatusChange(listener: (status: HotBundleStatus) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private async emitStatus(): Promise<HotBundleStatus> {
    const status = await this.getStatus()
    for (const listener of this.listeners) {
      try {
        listener(status)
      } catch {
        // Ignore destroyed window listeners.
      }
    }
    return status
  }

  currentTarget(): DesktopRuntimeTarget {
    if (!this.enabled || !this.activeBundle) {
      return {
        version: this.shellVersion,
        isHotBundle: false,
        appHome: this.factoryRuntime.appHome,
        factoryAppHome: this.factoryRuntime.appHome,
        aliceEntry: this.factoryRuntime.aliceEntry,
        connectorEntry: this.factoryRuntime.connectorEntry,
        uiRoot: this.factoryRuntime.uiRoot,
        shellPackageJson: this.factoryRuntime.shellPackageJson,
      }
    }
    return {
      version: this.activeBundle.version,
      isHotBundle: true,
      appHome: this.activeBundle.rootDir,
      factoryAppHome: this.factoryRuntime.appHome,
      aliceEntry: this.activeBundle.aliceEntry,
      connectorEntry: this.activeBundle.connectorEntry,
      uiRoot: this.activeBundle.uiRoot,
      shellPackageJson: this.factoryRuntime.shellPackageJson,
    }
  }

  async selectInitialTarget(): Promise<DesktopRuntimeTarget> {
    if (!this.enabled) {
      this.activeBundle = null
      return this.currentTarget()
    }
    this.activeBundle = await this.store.selectBootBundle({
      shellVersion: this.shellVersion,
      shellApiVersion: this.shellApiVersion,
      trustedPublicKeys: this.trustedPublicKeys,
    })
    if (this.activeBundle) {
      this.onDiagnostic?.(
        `selected hot bundle ${this.activeBundle.version} on shell ${this.shellVersion}`,
      )
    }
    return this.currentTarget()
  }

  /**
   * Execute `bootTarget` against the selected runtime, automatically rolling
   * back and quarantining on the same launch if a hot bundle fails readiness.
   */
  async bootWithWatchdog(
    bootTarget: (target: DesktopRuntimeTarget) => Promise<void>,
  ): Promise<DesktopRuntimeTarget> {
    while (true) {
      const target = this.currentTarget()
      try {
        await bootTarget(target)
        if (target.isHotBundle) {
          await this.store.markBootHealthy(target.version)
          this.onDiagnostic?.(`hot bundle ${target.version} passed boot readiness`)
        }
        return target
      } catch (error) {
        if (!target.isHotBundle) {
          throw error
        }
        const reason = error instanceof Error ? error.message : String(error)
        this.onDiagnostic?.(
          `hot bundle ${target.version} failed boot watchdog (${reason}); quarantining and rolling back`,
        )
        this.activeBundle = await this.store.rollbackFailedBoot({
          failedVersion: target.version,
          reason,
          shellVersion: this.shellVersion,
          shellApiVersion: this.shellApiVersion,
          trustedPublicKeys: this.trustedPublicKeys,
        })
      }
    }
  }

  async getStatus(): Promise<HotBundleStatus> {
    const runningVersion = this.currentTarget().version
    if (!this.enabled) {
      return {
        phase: 'idle',
        shellVersion: this.shellVersion,
        shellApiVersion: this.shellApiVersion,
        runningVersion,
        activeBundleVersion: null,
        stagedVersion: null,
      }
    }
    const persisted = await this.store.getStatus({
      shellVersion: this.shellVersion,
      runningVersion,
      shellApiVersion: this.shellApiVersion,
    })
    if (this.transientPhase) {
      return {
        ...persisted,
        phase: this.transientPhase,
        ...(this.transientVersion ? { availableVersion: this.transientVersion } : {}),
        ...(this.transientMessage ? { message: this.transientMessage } : {}),
      }
    }
    return persisted
  }

  setReloadHandler(handler: (() => Promise<void>) | null): void {
    this.reloadHandler = handler
  }

  async check(options?: {
    channel?: HotBundleChannel
    intent?: 'update' | 'switch-channel'
    onRequiresNativeUpdate?: (version: string) => void
  }): Promise<HotBundleStatus> {
    if (!this.enabled) return this.getStatus()
    if (this.checkInFlight) return this.checkInFlight

    this.checkInFlight = (async () => {
      const runningVersion = this.currentTarget().version
      const defaultChannel = releaseChannelForVersion(runningVersion) ?? 'stable'
      const requestedChannel = options?.channel ?? defaultChannel
      this.transientPhase = 'checking'
      this.transientVersion = undefined
      this.transientMessage = undefined
      await this.emitStatus()

      try {
        const result: DiscoverAndStageResult = await this.store.discoverAndStage({
          baseUrl: this.baseUrl,
          channel: requestedChannel,
          intent: options?.intent ?? 'update',
          fetchImpl: this.fetchImpl,
          trustedPublicKeys: this.trustedPublicKeys,
          host: {
            currentVersion: runningVersion,
            currentChannel: releaseChannelForVersion(runningVersion) ?? requestedChannel,
            shellVersion: this.shellVersion,
            shellApiVersion: this.shellApiVersion,
          },
          onDownloading: manifest => {
            this.transientPhase = 'downloading'
            this.transientVersion = manifest.version
            void this.emitStatus()
          },
        })

        this.transientPhase = null
        this.transientVersion = undefined
        this.transientMessage = undefined

        if (result.status === 'staged') {
          this.onDiagnostic?.(`staged hot bundle ${result.manifest.version} in background`)
        } else if (result.status === 'requires-native-update') {
          this.onDiagnostic?.(
            `hot bundle ${result.manifest.version} requires native shell update (${result.reason})`,
          )
          options?.onRequiresNativeUpdate?.(result.manifest.version)
        }
        return await this.emitStatus()
      } catch (error) {
        this.transientPhase = null
        this.transientVersion = undefined
        this.transientMessage = error instanceof Error ? error.message : String(error)
        this.onDiagnostic?.(`hot-bundle check error: ${this.transientMessage}`)
        const status = await this.emitStatus()
        this.transientMessage = undefined
        return status
      } finally {
        this.checkInFlight = null
      }
    })()

    return this.checkInFlight
  }

  /**
   * Apply a staged hot bundle in place (~1s): restart internal services with
   * watchdog rollback protection and reload the renderer without closing the window.
   */
  async apply(): Promise<HotBundleStatus> {
    if (!this.enabled) return this.getStatus()
    if (this.applyInFlight) return this.applyInFlight
    if (!this.reloadHandler) {
      throw new Error('Hot reload is unavailable while no local runtime is active.')
    }

    this.applyInFlight = (async () => {
      this.transientPhase = 'applying'
      await this.emitStatus()
      try {
        const staged = await this.store.activateStagedForHotReload({
          shellVersion: this.shellVersion,
          shellApiVersion: this.shellApiVersion,
          trustedPublicKeys: this.trustedPublicKeys,
        })
        this.activeBundle = staged
        this.onDiagnostic?.(`applying hot bundle ${staged.version} via live hot reload`)
        await this.reloadHandler!()
        this.transientPhase = null
        return await this.emitStatus()
      } catch (error) {
        this.transientPhase = 'error'
        this.transientMessage = error instanceof Error ? error.message : String(error)
        const status = await this.emitStatus()
        this.transientPhase = null
        this.transientMessage = undefined
        throw Object.assign(new Error(status.message ?? 'Hot reload failed'), { status })
      } finally {
        this.applyInFlight = null
      }
    })()

    return this.applyInFlight
  }

  startAutoCheckLoop(params: {
    getPreferences: () => Promise<{ autoCheck: boolean; channel?: HotBundleChannel }>
    onRequiresNativeUpdate?: (version: string) => void
  }): void {
    this.stopAutoCheckLoop()
    if (!this.enabled) return

    const tick = async () => {
      try {
        const prefs = await params.getPreferences()
        if (!prefs.autoCheck) return
        await this.check({
          channel: prefs.channel,
          onRequiresNativeUpdate: params.onRequiresNativeUpdate,
        })
      } catch {
        // Silent background polling never disrupts the trading workspace.
      }
    }

    const initialTimer = setTimeout(() => void tick(), INITIAL_AUTO_CHECK_DELAY_MS)
    initialTimer.unref?.()
    const intervalTimer = setInterval(() => void tick(), AUTO_CHECK_INTERVAL_MS)
    intervalTimer.unref?.()
    this.autoCheckTimers.push(initialTimer, intervalTimer)
  }

  stopAutoCheckLoop(): void {
    for (const timer of this.autoCheckTimers.splice(0)) {
      clearTimeout(timer as ReturnType<typeof setTimeout>)
      clearInterval(timer as ReturnType<typeof setInterval>)
    }
  }
}
