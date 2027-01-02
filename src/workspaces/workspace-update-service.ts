/**
 * Project-local Workspace Auto-Upgrade Service.
 *
 * Covers EVERY active Workspace in `registry.list()` across 2 fault-isolated layers:
 *   1. Built-in Alice Harness Skills (`alice-harness-sync.ts`) — zero-Git single-root
 *      `.agents/skills/<builtin>` sync on every Workspace; respects `.alice/alice-harness-config.json`.
 *   2. Source-backed external Git Harnesses (`auto-quant-v2`, `auto-prediction`) — exact-tag
 *      reviewed merge via `sourceUpgrades`.
 *
 * Transient blockers (`active_runtime`, `working_tree_changes`, `busy`) defer quietly
 * and retry on the next cycle instead of raising error states.
 */

import { readUpdatePreferences } from '../core/update-preferences.js'
import { syncWorkspaceAliceHarness, type AliceHarnessSyncResult } from './alice-harness-sync.js'
import { readHarnessSource } from './harness-source.js'
import { logger as launcherLogger } from './logger.js'
import { ProjectUpdateCoordinator } from './project-update-coordinator.js'
import type { WorkspaceService } from './service.js'
import { WorkspaceOperationGuard } from './workspace-operation-guard.js'
import type { WorkspaceMeta } from './workspace-registry.js'

const LOCAL_SWEEP_INTERVAL_MS = 15 * 60_000
const REMOTE_SOURCE_TTL_MS = 60 * 60_000

type Phase = 'checking' | 'available' | 'applying' | 'current' | 'updated' | 'blocked' | 'failed'
export type LayerStatus = 'current' | 'available' | 'updated' | 'deferred' | 'blocked' | 'failed'

export interface WorkspaceUpdateLayers {
  readonly skills?: LayerStatus
  readonly source?: LayerStatus
}

export interface WorkspaceUpdateState {
  readonly workspaceId: string
  readonly template: string
  readonly phase: Phase
  readonly checkedAt: string | null
  readonly fromVersion?: string
  readonly toVersion?: string
  readonly verified?: boolean
  readonly reason?: string
  readonly failureStage?: 'check' | 'review' | 'apply'
  readonly layers?: WorkspaceUpdateLayers
}

type UpdateServiceDeps = Pick<WorkspaceService, 'registry' | 'sourceUpgrades'> & Partial<
  Pick<WorkspaceService, 'templates' | 'aliceHarness' | 'operationGuard'>
> & {
  /** Test seam for overriding built-in Skills sync without spawning real FS in mock tests. */
  readonly syncAliceHarness?: (workspace: WorkspaceMeta) => Promise<AliceHarnessSyncResult>
}

export class WorkspaceUpdateService {
  private readonly states = new Map<string, WorkspaceUpdateState>()
  private readonly lastRemoteCheckAt = new Map<string, number>()
  private readonly fallbackGuard = new WorkspaceOperationGuard()
  private readonly log = launcherLogger.child({ scope: 'workspace-updates' })
  private timer: ReturnType<typeof setInterval> | null = null
  private tail: Promise<void> = Promise.resolve()
  private checkFlight: Promise<void> | null = null
  private policyFlight: Promise<void> | null = null
  private stopped = false

  readonly coordinator: ProjectUpdateCoordinator

  constructor(private readonly service: UpdateServiceDeps) {
    this.coordinator = new ProjectUpdateCoordinator(service as WorkspaceService)
  }

  list(): readonly WorkspaceUpdateState[] {
    return [...this.states.values()]
  }

  start(): void {
    if (this.timer) return
    this.stopped = false
    const cycle = () => {
      void this.refreshAndApplyPolicy({ background: true }).catch((error: unknown) => {
        console.warn('[workspace updates] Background policy failed:', error)
      })
    }
    cycle()
    this.timer = setInterval(cycle, LOCAL_SWEEP_INTERVAL_MS)
    this.timer.unref?.()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.tail.then(task)
    this.tail = run.catch(() => undefined)
    return run
  }

  /** Read-only discovery across all active Workspaces; never mutates files. */
  check(opts: { background?: boolean } = {}): Promise<void> {
    if (this.checkFlight) return this.checkFlight
    const run = this.enqueue(() => this.scan(opts.background === true)).finally(() => {
      if (this.checkFlight === run) this.checkFlight = null
    })
    this.checkFlight = run
    return run
  }

  /** Apply pending updates across all active Workspaces when `autoUpdateWorkspaces` is enabled. */
  applyPolicy(): Promise<void> {
    if (this.policyFlight) return this.policyFlight
    const run = this.enqueue(() => this.applyAll()).finally(() => {
      if (this.policyFlight === run) this.policyFlight = null
    })
    this.policyFlight = run
    return run
  }

  /** Automatic startup/timer and preference updates use this command. */
  async refreshAndApplyPolicy(opts: { background?: boolean } = {}): Promise<void> {
    await this.check(opts)
    if (!this.stopped) await this.applyPolicy()
  }

  private activeWorkspaces(): readonly WorkspaceMeta[] {
    return this.service.registry.list()
  }

  private async scan(background: boolean): Promise<void> {
    const workspaces = this.activeWorkspaces()
    const ids = new Set(workspaces.map((ws) => ws.id))
    for (const id of this.states.keys()) {
      if (!ids.has(id)) {
        this.states.delete(id)
        this.lastRemoteCheckAt.delete(id)
      }
    }

    const now = Date.now()
    for (const workspace of workspaces) {
      if (this.stopped) return
      const templateName = workspace.template ?? 'unknown'
      const templateMeta = workspace.template ? this.service.templates?.get(workspace.template) : undefined
      const prior = this.states.get(workspace.id)
      const base = { workspaceId: workspace.id, template: templateName }

      const isSourceBacked = Boolean(templateMeta?.source)
      if (
        background &&
        isSourceBacked &&
        prior &&
        prior.phase !== 'failed' &&
        (now - (this.lastRemoteCheckAt.get(workspace.id) ?? 0)) < REMOTE_SOURCE_TTL_MS
      ) {
        continue
      }

      this.states.set(workspace.id, { ...prior, ...base, phase: 'checking', checkedAt: prior?.checkedAt ?? null })

      try {
        if (isSourceBacked || templateName === 'auto-quant-v2' || templateName === 'auto-prediction') {
          let fromVersion: string | undefined
          let latest: { version: string; verified?: boolean } | null = null
          const receipt = await readHarnessSource(workspace.dir)
          if (!receipt) {
            if (templateMeta && !templateMeta.source) {
              fromVersion = workspace.spawnedFromVersion ?? templateMeta.version ?? '0.0.0'
              latest = null
            } else {
              throw new Error('Workspace has no Harness source receipt')
            }
          } else {
            fromVersion = receipt.version
            latest = await this.service.sourceUpgrades.latest(templateName, receipt.version, true)
            this.lastRemoteCheckAt.set(workspace.id, Date.now())
          }
          this.states.set(workspace.id, {
            ...base,
            checkedAt: new Date().toISOString(),
            fromVersion,
            ...(latest
              ? { phase: 'available', toVersion: latest.version, verified: latest.verified }
              : { phase: 'current' }),
            layers: { ...prior?.layers, source: latest ? 'available' : 'current' },
          })
        } else {
          // Non-source Workspace (e.g. Chat / Custom): tracked for Layer 1 zero-Git built-in Skills sync.
          this.states.set(workspace.id, {
            ...base,
            checkedAt: new Date().toISOString(),
            fromVersion: workspace.spawnedFromVersion ?? templateMeta?.version ?? 'custom',
            phase: 'current',
            layers: { ...prior?.layers },
          })
        }
      } catch (error) {
        this.states.set(workspace.id, {
          ...base,
          fromVersion: prior?.fromVersion,
          phase: 'failed',
          failureStage: 'check',
          checkedAt: new Date().toISOString(),
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  private async runSkillsSync(workspace: WorkspaceMeta): Promise<AliceHarnessSyncResult> {
    if (this.service.syncAliceHarness) {
      return this.service.syncAliceHarness(workspace)
    }
    const template = workspace.template ? this.service.templates?.get(workspace.template) : undefined
    return syncWorkspaceAliceHarness({
      workspace,
      template,
      operationGuard: this.service.operationGuard ?? this.fallbackGuard,
      logger: this.log,
    })
  }

  private async applyAll(): Promise<void> {
    const workspaces = this.activeWorkspaces()

    for (const workspace of workspaces) {
      if (this.stopped) return
      const preferences = await readUpdatePreferences()
      if (!preferences.autoUpdateWorkspaces) return

      const currentState = this.states.get(workspace.id)
      let layers: WorkspaceUpdateLayers = { ...currentState?.layers }

      // ---------- Layer 1: Built-in Alice Harness Skills (every Workspace, zero-Git) ----------
      try {
        const skillRes = await this.runSkillsSync(workspace)
        layers = { ...layers, skills: skillRes.status }
        if (currentState) {
          this.states.set(workspace.id, { ...currentState, layers })
        }
      } catch (error) {
        this.log.warn('workspace_updates.skills_sync_failed', {
          workspaceId: workspace.id,
          error: error instanceof Error ? error.message : String(error),
        })
        layers = { ...layers, skills: 'failed' }
        if (currentState) {
          this.states.set(workspace.id, { ...currentState, layers })
        }
      }

      if (this.stopped) return
      const state = this.states.get(workspace.id)
      if (!state || state.phase !== 'available' || !state.toVersion) continue

      // ---------- Layer 2: External Git Source Harness (auto-quant-v2 / auto-prediction) ----------
      let failureStage: 'review' | 'apply' = 'review'
      try {
        const plan = await this.service.sourceUpgrades.plan(workspace.id, true, state.toVersion)
        if (plan.blocked) {
          const transient = new Set(['active_runtime', 'working_tree_changes'])
          const allTransient = plan.blockers.length > 0 && plan.blockers.every((b) => transient.has(b))
          this.states.set(workspace.id, {
            ...state,
            phase: 'blocked',
            reason: plan.blockers.join(', '),
            layers: { ...layers, source: allTransient ? 'deferred' : 'blocked' },
          })
          continue
        }
        if (this.stopped) return
        const freshPolicy = await readUpdatePreferences()
        if (!freshPolicy.autoUpdateWorkspaces) return
        this.states.set(workspace.id, { ...state, phase: 'applying', layers })
        failureStage = 'apply'
        await this.service.sourceUpgrades.apply(workspace.id, true, {
          planDigest: plan.planDigest,
          targetVersion: state.toVersion,
        })
        this.states.set(workspace.id, {
          ...state,
          phase: 'updated',
          layers: { ...layers, source: 'updated' },
        })
      } catch (error) {
        this.states.set(workspace.id, {
          ...state,
          phase: 'failed',
          failureStage,
          reason: error instanceof Error ? error.message : String(error),
          layers: { ...layers, source: 'failed' },
        })
      }
    }
  }
}
