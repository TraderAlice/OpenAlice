import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  DiscoveryStore,
  createUpdatePlan,
  projectUpdateUnit,
  type UpdateOperation,
  type UpdateOwner,
  type UpdatePlan,
  type UpdateProposal,
  type UpdateUnit,
} from '@traderalice/update-lifecycle'
import { FileUpdateJournal } from '@traderalice/update-lifecycle/node'
import { dataPath } from '../core/paths.js'
import { aliceHarnessSourceVersion } from './alice-harness-assets.js'
import { readHarnessSource } from './harness-source.js'
import { exec as gitExec } from './git-execution.js'
import type { WorkspaceService } from './service.js'

/**
 * Project update authority.
 *
 * Coordinates reviewed external Git source upgrades (`source:<workspaceId>`) and
 * zero-Git built-in Alice Harness skill synchronizations (`alice-harness:<workspaceId>`).
 */
export class ProjectUpdateCoordinator {
  private readonly discovery = new DiscoveryStore<UpdateUnit[]>({ successTtlMs: 60_000, errorTtlMs: 10_000 })

  constructor(
    private readonly service: Pick<WorkspaceService, 'registry' | 'templates' | 'aliceHarness' | 'sourceUpgrades'>,
    private readonly root = dataPath('update-operations'),
  ) {}

  async inventory(force = false): Promise<UpdateUnit[]> {
    const value = await this.discovery.check(() => this.collectInventory(), force)
    if (!value) throw new Error(this.discovery.getSnapshot().error ?? 'Inventory is unavailable')
    return value
  }

  async inventorySnapshot(force = false) {
    await this.discovery.check(() => this.collectInventory(), force)
    const { value, ...freshness } = this.discovery.getSnapshot()
    return { units: value ?? [], ...freshness }
  }

  private async collectInventory(selected?: ReadonlySet<string>): Promise<UpdateUnit[]> {
    const units: UpdateUnit[] = []
    const injection =
      !selected || [...selected].some((id) => id.startsWith('alice-harness:'))
        ? await aliceHarnessSourceVersion()
        : null
    for (const workspace of this.service.registry.list()) {
      if (selected && ![...selected].some((id) => id.slice(id.indexOf(':') + 1) === workspace.id)) continue
      const template = workspace.template ? this.service.templates?.get(workspace.template) : undefined
      if (template?.source && (!selected || selected.has(`source:${workspace.id}`))) {
        const receipt = await readHarnessSource(workspace.dir)
        const latest = receipt && (await this.service.sourceUpgrades.latest(template.name, receipt.version, true))
        units.push(
          projectUpdateUnit(
            `source:${workspace.id}`,
            'source',
            workspace.dir,
            receipt ? { version: receipt.version, commit: receipt.commit } : null,
            latest
              ? { version: latest.version, commit: latest.commit }
              : receipt
                ? { version: receipt.version, commit: receipt.commit }
                : { version: 'unknown' },
          ),
        )
      }
      if (this.service.aliceHarness && (!selected || selected.has(`alice-harness:${workspace.id}`))) {
        const injected = await this.service.aliceHarness.currentVersion(workspace)
        units.push(
          projectUpdateUnit(
            `alice-harness:${workspace.id}`,
            'alice-harness',
            workspace.dir,
            injected ? { version: injected } : null,
            { version: injection! },
          ),
        )
      }
    }
    return units
  }

  async plan(ids: string[]): Promise<UpdatePlan> {
    if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length) {
      throw new Error('Select distinct project update units')
    }
    const inventory = await this.collectInventory(new Set(ids))
    const proposals: UpdateProposal[] = []
    for (const id of ids) {
      const unit = inventory.find((u) => u.id === id)
      if (!unit) throw new Error('Unknown project update unit')
      const workspaceId = id.slice(id.indexOf(':') + 1)
      if (unit.owner === 'source') {
        const plan = await this.service.sourceUpgrades.plan(workspaceId, true, unit.desired!.version)
        proposals.push({
          unit: { ...unit, desired: { ...unit.desired!, revision: plan.planDigest } },
          fingerprint: plan.planDigest,
          stages: ['apply', 'verify'],
          reference: { workspaceId, targetVersion: plan.toVersion },
          blockers: [...plan.blockers],
        })
      } else {
        const targetVersion = unit.desired!.version
        const digest = `alice-harness:${workspaceId}:${targetVersion}`
        proposals.push({
          unit: { ...unit, desired: { ...unit.desired!, revision: digest } },
          fingerprint: digest,
          stages: ['apply'],
          reference: { workspaceId, targetVersion },
          blockers: [],
        })
      }
    }
    return createUpdatePlan('project', proposals)
  }

  private journal(id: string): FileUpdateJournal {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(id)) throw new Error('Invalid update operation identity')
    return new FileUpdateJournal(join(this.root, id), 'project')
  }

  async approve(plan: UpdatePlan, fingerprint: string, id = randomUUID()): Promise<UpdateOperation> {
    const refreshed = await this.plan(plan.proposals.map((p) => p.unit.id))
    if (refreshed.fingerprint !== fingerprint || plan.fingerprint !== fingerprint) {
      throw new Error('Project update review is stale')
    }
    return this.journal(id).approve(refreshed, fingerprint, id)
  }

  status(id: string): Promise<UpdateOperation | null> {
    return this.journal(id).read()
  }

  resume(id: string): Promise<UpdateOperation> {
    return this.journal(id).run(this.owner())
  }

  private owner(): UpdateOwner {
    const sourceReceipt = async (proposal: UpdateProposal) => {
      const workspace = this.service.registry.get(proposal.reference!.workspaceId!)
      if (!workspace) throw new Error('The approved Workspace is no longer available')
      const git = await gitExec(['rev-parse', '--absolute-git-dir'], workspace.dir)
      if (git.exitCode) throw new Error('Cannot locate Workspace transaction receipts')
      const journal = new FileUpdateJournal(join(String(git.stdout).trim(), 'openalice-updates'), proposal.unit.id)
      const child = await journal.read()
      if (child?.plan.proposals[0]?.fingerprint !== proposal.fingerprint) return null
      if (child.phase === 'succeeded') return child.completed[child.plan.steps[0]!.id]?.receipt ?? null
      const message = await gitExec(['log', '-1', '--pretty=%B'], workspace.dir)
      if (String(message.stdout).includes(`OpenAlice-Source-Upgrade: ${proposal.fingerprint}`)) {
        const head = await gitExec(['rev-parse', 'HEAD'], workspace.dir)
        return String(head.stdout).trim()
      }
      return null
    }

    return {
      reconcile: async (step, p) => {
        const workspaceId = p.reference!.workspaceId!
        if (p.unit.owner !== 'source') {
          const workspace = this.service.registry.get(workspaceId)
          if (!workspace) throw new Error('The approved Workspace is no longer available')
          const current = await this.service.aliceHarness.currentVersion(workspace)
          if (current === p.reference!.targetVersion) {
            return { status: 'complete', receipt: current }
          }
          return { status: 'ready' }
        }
        const completed = await sourceReceipt(p)
        if (completed) return { status: 'complete', receipt: completed }
        if (step.stage === 'verify') {
          return { status: 'unknown', reason: 'The Workspace owner has not proved completion of the approved files' }
        }
        const current = await this.service.sourceUpgrades.plan(workspaceId, true, p.reference!.targetVersion!)
        if (current.blocked) return { status: 'blocked', reason: current.blockers.join(', ') }
        if (current.planDigest !== p.fingerprint) {
          return {
            status: 'unknown',
            reason: 'Workspace files or delivered source changed; review the owner transaction before continuing',
          }
        }
        return { status: 'ready' }
      },
      execute: async (_step, p) => {
        const workspaceId = p.reference!.workspaceId!
        if (p.unit.owner !== 'source') {
          const res = await this.service.aliceHarness.syncWorkspace(workspaceId)
          return { status: 'complete', receipt: res.status === 'updated' ? res.toVersion : res.version }
        }
        const result = await this.service.sourceUpgrades.apply(workspaceId, true, {
          planDigest: p.fingerprint,
          targetVersion: p.reference!.targetVersion!,
        })
        return { status: 'complete', receipt: result.commit }
      },
    }
  }
}
