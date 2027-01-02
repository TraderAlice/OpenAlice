/**
 * HeadlessTaskRegistry — the management plane for headless (automation) runs.
 *
 * A global, disk-backed log of every headless dispatch so the operator can see
 * "what are the workers doing" (status, which agent, how long) across ALL
 * workspaces — not per-workspace like SessionRegistry, because the panel is one
 * cross-workspace view. Versioned JSON, atomic tmp→rename (same posture as
 * SessionRegistry).
 *
 * v1 liveness is EPHEMERAL: a headless task is an in-process child, so it dies
 * when Alice restarts. `reconcile()` on boot marks any leftover `running` record
 * `interrupted` (its process is gone) — so the panel never shows a zombie
 * "running" from a previous Alice life. (Durable/detached runs are a later
 * upgrade; see project_workspace_automation_design.)
 */
import { dispatchCommunicationSchema, type DispatchCommunication } from './dispatch-communication.js'
import type { OwnerChatMessage } from '@traderalice/connector-protocol'

import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { ModelReasoningEffort } from '../ai-providers/model-semantics.js'
import type { HeadlessLaunchErrorCode } from './headless-task.js'
import { progressChanged, type HeadlessTurnProgress } from './headless-progress.js'
import type { Logger } from './logger.js'

export type HeadlessTaskStatus = 'running' | 'done' | 'failed' | 'interrupted'

const TASK_ID_BYTES = 6

function randomTaskId(): string {
  return `run-${randomBytes(TASK_ID_BYTES).toString('base64url')}`
}

export interface HeadlessTaskOutputSummary {
  readonly hasAssistantReply: boolean
  readonly assistantPreview?: string
  readonly blockCount: number
  readonly toolCalls: number
  readonly toolFailures: number
}

/** The business object that caused an execution. This is intentionally
 * independent from `wsId`: an exact signed Session may execute in Workspace B
 * while answering a scheduled Issue whose source of truth remains Workspace A. */
export type HeadlessTaskTriggerMetadata = {
  readonly kind: 'connector-cron-issue'
  readonly connectorId: string
}

export type HeadlessTaskTrigger = {
  /** Exact failed occurrence retried; independent of conversation parentTaskId. */
  readonly retryOfTaskId?: string
  readonly kind: 'issue'
  readonly workspaceId: string
  readonly issueId: string
  /** Optional execution profile stamped by the dispatcher. Consumers must
   * ignore control syntax unless the matching profile is present. */
  readonly metadata?: HeadlessTaskTriggerMetadata
}

/** Business object that requested a headless follow-up. Product provenance
 * only: adapter-native session ids never cross into this record. */
export type HeadlessInquirySubject =
  | { readonly kind: 'inbox'; readonly entryId: string }
  | {
      readonly kind: 'issue'
      readonly workspaceId: string
      readonly issueId: string
      readonly relation: 'creator' | 'owner' | 'run'
      readonly runId?: string
      /** Present when this inquiry is the automatic reply to an Issue comment. */
      readonly commentId?: string
    }

/** Reverse-index scope used to load every inquiry attached to one object. */
export type HeadlessInquiryScope =
  | { readonly kind: 'inbox'; readonly entryId: string }
  | { readonly kind: 'issue'; readonly workspaceId: string; readonly issueId: string }

export interface HeadlessTaskInquiry {
  readonly subject: HeadlessInquirySubject
  /** Original user-facing question, before reconstruction instructions wrap it. */
  readonly question: string
  readonly resolution: {
    readonly mode: 'exact' | 'reconstructed'
    readonly reason?: string
  }
}

export interface HeadlessTaskRecord {
  /** Absent on historical tasks; never infer delivery from their subject. */
  readonly communication?: DispatchCommunication
  terminalDelivery?: { message: OwnerChatMessage; state: 'pending' | 'accepted' | 'uncertain' | 'closed'; error?: string }
  readonly taskId: string
  /**
   * OpenAlice-owned identity of the resumable runtime conversation. Unlike
   * taskId (one execution), resumeId stays stable across every headless turn
   * that continues the same native agent session.
   */
  readonly resumeId: string
  /** The immediately preceding execution in this resumed conversation. */
  readonly parentTaskId?: string
  readonly wsId: string
  /**
   * The workspace ISSUE that triggered this run, when it was fired by the
   * ScheduleScanner from a scheduled `.alice/issues/<id>.md` (the issue id ==
   * the filename stem). Absent on MANUAL/external dispatches (the workspace
   * "run task" route) and on runs that predate the field — those have no owning
   * issue. This is the run↔issue link the issue detail's Activity feed joins on.
   */
  readonly trigger?: HeadlessTaskTrigger
  /** Durable reverse link for Inbox/Issue follow-up UI. */
  readonly inquiry?: HeadlessTaskInquiry
  readonly agent: string
  /** Explicit one-run selections requested by the dispatching Issue. */
  readonly model?: string
  readonly effort?: ModelReasoningEffort
  /** The task prompt (the run's instruction) — shown collapsible in the panel. */
  readonly prompt: string
  status: HeadlessTaskStatus
  readonly startedAt: number
  finishedAt?: number
  durationMs?: number
  /** Absent on historical records; false means no agent process was created. */
  processStarted?: boolean
  /** Stable startup failure reason. Present only when processStarted is false. */
  launchErrorCode?: HeadlessLaunchErrorCode
  exitCode?: number | null
  signal?: string | null
  interruptionReason?: string
  killed?: boolean
  error?: string
  /** Watchdog policy recorded at dispatch time. A positive number is the armed
   * budget, `null` explicitly records a new unlimited scheduled-Issue run, and
   * absence is reserved for historical records or non-Issue dispatches. */
  timeoutMs?: number | null
  /**
   * The agent CLI's OWN session id, captured from the run's stdout (adapter's
   * `extractHeadlessSessionId`). This is what makes a headless run REOPENABLE:
   * spawn an interactive session with `resume: { sessionId }` and the user
   * lands inside the run's full conversation. Absent on runs that died before
   * announcing (spawn failure) or predate the field.
   */
  agentSessionId?: string
  /** Compact list-view projection; full normalized blocks stay in the log API. */
  output?: HeadlessTaskOutputSummary
  /** Live compact timeline. Present only while the child is running. */
  progress?: HeadlessTurnProgress
}

/** Task-log file paths — shared by the writer (service) and reader (route). */
export function headlessLogPaths(
  logsDir: string,
  taskId: string,
): { stdout: string; stderr: string; structured: string } {
  return {
    stdout: join(logsDir, `${taskId}.stdout.log`),
    stderr: join(logsDir, `${taskId}.stderr.log`),
    structured: join(logsDir, `${taskId}.structured.json`),
  }
}

/** Companion append-only journal path next to the snapshot file. */
export function headlessTaskJournalPath(snapshotPath: string): string {
  return snapshotPath.endsWith('.json')
    ? `${snapshotPath.slice(0, -'.json'.length)}.journal.jsonl`
    : `${snapshotPath}.journal.jsonl`
}

export interface HeadlessTaskRegistryOptions {
  /** Minimum journal size before folding back into the base snapshot (default: 1 MiB). */
  readonly compactMinBytes?: number
}

const DEFAULT_COMPACT_MIN_BYTES = 1024 * 1024

type JournalEntry =
  | { readonly op: 'create'; readonly task: HeadlessTaskRecord }
  | { readonly op: 'patch'; readonly taskId: string; readonly patch: Partial<HeadlessTaskRecord> }

function stripEphemeralProgress(task: HeadlessTaskRecord): HeadlessTaskRecord {
  if (!('progress' in task) || task.progress === undefined) return task
  const { progress: _ephemeral, ...durable } = task
  return durable
}

export class HeadlessTaskRegistry {
  private tasks: HeadlessTaskRecord[] = [] // newest-last in memory
  private readonly journalPath: string
  private readonly compactMinBytes: number
  private snapshotBytes = 0
  private journalBytes = 0
  private dirEnsured = false
  /** Mutations may finish concurrently; serialize journal appends & compactions. */
  private writeChain: Promise<void> = Promise.resolve()

  private constructor(
    private readonly path: string,
    private readonly logger: Logger,
    opts?: HeadlessTaskRegistryOptions,
  ) {
    this.journalPath = headlessTaskJournalPath(path)
    this.compactMinBytes = Math.max(1, opts?.compactMinBytes ?? DEFAULT_COMPACT_MIN_BYTES)
  }

  static async load(
    path: string,
    logger: Logger,
    opts?: HeadlessTaskRegistryOptions,
  ): Promise<HeadlessTaskRegistry> {
    const reg = new HeadlessTaskRegistry(path, logger, opts)
    await reg.read()
    await reg.reconcile()
    return reg
  }

  private normalizeTask(task: HeadlessTaskRecord): HeadlessTaskRecord {
    if (!task.communication) return task
    const checked = dispatchCommunicationSchema.safeParse(task.communication)
    if (checked.success && checked.data.target.workspaceId === task.wsId
      && checked.data.target.resumeId === task.resumeId && checked.data.target.agent === task.agent) {
      return { ...task, communication: checked.data }
    }
    this.logger.warn('headless.communication_invalid', { taskId: task.taskId })
    const { communication: _invalid, terminalDelivery: _delivery, ...historical } = task
    return historical
  }

  private async read(): Promise<void> {
    const byId = new Map<string, HeadlessTaskRecord>()
    const ordered: HeadlessTaskRecord[] = []

    try {
      const raw = await readFile(this.path, 'utf8')
      this.snapshotBytes = Buffer.byteLength(raw, 'utf8')
      const parsed = JSON.parse(raw) as { tasks?: HeadlessTaskRecord[] }
      for (const rawTask of Array.isArray(parsed.tasks) ? parsed.tasks : []) {
        const task = this.normalizeTask(rawTask)
        byId.set(task.taskId, task)
        ordered.push(task)
      }
    } catch {
      this.snapshotBytes = 0 // missing or corrupt → start clean
    }

    try {
      const rawJournal = await readFile(this.journalPath, 'utf8')
      this.journalBytes = Buffer.byteLength(rawJournal, 'utf8')
      const lines = rawJournal.split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]?.trim()
        if (!line) continue
        let entry: unknown
        try {
          entry = JSON.parse(line)
        } catch {
          this.logger.warn('headless_registry.journal_line_corrupt', { lineNumber: i + 1 })
          continue
        }
        if (!entry || typeof entry !== 'object') {
          this.logger.warn('headless_registry.journal_line_corrupt', { lineNumber: i + 1 })
          continue
        }
        const rec = entry as Partial<JournalEntry>
        if (rec.op === 'create' && rec.task && typeof rec.task === 'object' && typeof rec.task.taskId === 'string') {
          const normalized = this.normalizeTask(rec.task)
          const existing = byId.get(normalized.taskId)
          if (existing) {
            Object.assign(existing, normalized)
          } else {
            byId.set(normalized.taskId, normalized)
            ordered.push(normalized)
          }
        } else if (rec.op === 'patch' && typeof rec.taskId === 'string' && rec.patch && typeof rec.patch === 'object') {
          const existing = byId.get(rec.taskId)
          if (existing) {
            Object.assign(existing, rec.patch)
            if (existing.status !== 'running') delete existing.progress
          }
        } else {
          this.logger.warn('headless_registry.journal_line_corrupt', { lineNumber: i + 1 })
        }
      }
    } catch {
      this.journalBytes = 0 // no companion journal yet
    }

    this.tasks = ordered
  }

  /** Boot fixup: a leftover `running` task is a zombie from a dead Alice (v1 in-process). */
  private async reconcile(): Promise<void> {
    const patches: JournalEntry[] = []
    for (const t of this.tasks) {
      if (t.status === 'running') {
        t.status = 'interrupted'
        t.finishedAt = t.finishedAt ?? t.startedAt
        delete t.progress
        patches.push({
          op: 'patch',
          taskId: t.taskId,
          patch: { status: 'interrupted', finishedAt: t.finishedAt },
        })
      }
    }
    if (patches.length > 0) await this.persistEntries(patches)
  }

  async create(input: {
    communication?: DispatchCommunication
    wsId: string
    agent: string
    model?: string
    effort?: ModelReasoningEffort
    prompt: string
    startedAt: number
    /** Product identity allocated by ResumeRegistry; reused across continued turns. */
    resumeId: string
    /** Previous execution in the same resume chain, when continuing. */
    parentTaskId?: string
    /** Set only when an Issue fired this run; omitted for manual/external runs. */
    trigger?: HeadlessTaskTrigger
    /** Business follow-up metadata; omitted for automation/manual runs. */
    inquiry?: HeadlessTaskInquiry
    /** Watchdog budget when this dispatch armed one. */
    timeoutMs?: number
  }): Promise<HeadlessTaskRecord> {
    let taskId = randomTaskId()
    while (this.tasks.some((task) => task.taskId === taskId)) taskId = randomTaskId()
    const rec: HeadlessTaskRecord = {
      taskId,
      ...(input.communication ? { communication: dispatchCommunicationSchema.parse(input.communication) } : {}),
      resumeId: input.resumeId,
      ...(input.parentTaskId ? { parentTaskId: input.parentTaskId } : {}),
      wsId: input.wsId,
      agent: input.agent,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      prompt: input.prompt,
      status: 'running',
      startedAt: input.startedAt,
      // Keep the field absent (not `undefined`) on manual runs so the JSON stays clean.
      ...(input.trigger ? { trigger: input.trigger } : {}),
      ...(input.inquiry ? { inquiry: input.inquiry } : {}),
      ...(input.timeoutMs !== undefined
        ? { timeoutMs: input.timeoutMs }
        : input.trigger?.kind === 'issue'
          ? { timeoutMs: null }
          : {}),
    }
    this.tasks.push(rec)
    await this.persistEntries([{ op: 'create', task: { ...rec } }])
    return rec
  }

  async complete(
    taskId: string,
    patch: Partial<
      Pick<
        HeadlessTaskRecord,
        | 'status'
        | 'finishedAt'
        | 'durationMs'
        | 'processStarted'
        | 'launchErrorCode'
        | 'exitCode'
        | 'signal'
        | 'interruptionReason'
        | 'killed'
        | 'error'
        | 'output'
      >
    >,
  ): Promise<void> {
    const rec = this.tasks.find((t) => t.taskId === taskId)
    if (!rec) return
    Object.assign(rec, patch)
    if (rec.status !== 'running') delete rec.progress
    await this.persistEntries([{ op: 'patch', taskId, patch: { ...patch } }])
  }

  async setTerminalDelivery(taskId: string, delivery: NonNullable<HeadlessTaskRecord['terminalDelivery']>): Promise<void> {
    const rec = this.get(taskId)
    if (!rec) return
    rec.terminalDelivery = delivery
    await this.persistEntries([{ op: 'patch', taskId, patch: { terminalDelivery: delivery } }])
  }

  /** Compact live timeline for comment/inquiry consumers. Ephemeral in-memory
   * only: cleared on completion and boot reconcile, so persisting it on every
   * 1s debounce tick only amplifies disk writes without changing recovery. */
  async setProgress(taskId: string, progress: HeadlessTurnProgress): Promise<void> {
    const rec = this.tasks.find((t) => t.taskId === taskId)
    if (!rec || !progressChanged(rec.progress, progress)) return
    rec.progress = progress
  }

  /** Record the agent's own session id, captured from stdout while running. */
  async setAgentSessionId(taskId: string, agentSessionId: string): Promise<void> {
    const rec = this.tasks.find((t) => t.taskId === taskId)
    if (!rec || rec.agentSessionId === agentSessionId) return
    rec.agentSessionId = agentSessionId
    await this.persistEntries([{ op: 'patch', taskId, patch: { agentSessionId } }])
  }

  get(taskId: string): HeadlessTaskRecord | null {
    return this.tasks.find((t) => t.taskId === taskId) ?? null
  }

  /** Latest execution for one OpenAlice-owned resumable conversation. */
  latestForResumeId(resumeId: string): HeadlessTaskRecord | null {
    for (let index = this.tasks.length - 1; index >= 0; index -= 1) {
      const task = this.tasks[index]
      if (task?.resumeId === resumeId) return task
    }
    return null
  }

  /** Records newest-first, optionally filtered. */
  list(
    opts: {
      wsId?: string
      resumeId?: string
      issue?: { workspaceId: string; issueId: string }
      status?: HeadlessTaskStatus
      inquiry?: HeadlessInquiryScope
      /** Return records older than this task in the filtered newest-first view. */
      cursor?: string
      limit?: number
    } = {},
  ): HeadlessTaskRecord[] {
    let out = this.tasks.filter(
      (t) =>
        (!opts.wsId || t.wsId === opts.wsId) &&
        (!opts.resumeId || t.resumeId === opts.resumeId) &&
        (!opts.issue || (
          t.trigger?.kind === 'issue' &&
          t.trigger.workspaceId === opts.issue.workspaceId &&
          t.trigger.issueId === opts.issue.issueId
        )) &&
        (!opts.inquiry || inquirySubjectMatches(t.inquiry?.subject, opts.inquiry)) &&
        (!opts.status || t.status === opts.status),
    )
    out = out.slice().reverse() // newest-first
    if (opts.cursor) {
      const cursorIndex = out.findIndex((task) => task.taskId === opts.cursor)
      // A cursor can still be unknown after data restoration or a client typo.
      // Returning an empty page is safer than silently restarting at page one.
      out = cursorIndex === -1 ? [] : out.slice(cursorIndex + 1)
    }
    return opts.limit && opts.limit > 0 ? out.slice(0, opts.limit) : out
  }

  /** Count filtered records without materializing them over the HTTP boundary. */
  count(opts: { wsId?: string; resumeId?: string; issue?: { workspaceId: string; issueId: string }; status?: HeadlessTaskStatus; inquiry?: HeadlessInquiryScope } = {}): number {
    return this.tasks.reduce(
      (count, task) => count + (
        (!opts.wsId || task.wsId === opts.wsId) &&
        (!opts.resumeId || task.resumeId === opts.resumeId) &&
        (!opts.issue || (
          task.trigger?.kind === 'issue' &&
          task.trigger.workspaceId === opts.issue.workspaceId &&
          task.trigger.issueId === opts.issue.issueId
        )) &&
        (!opts.inquiry || inquirySubjectMatches(task.inquiry?.subject, opts.inquiry)) &&
        (!opts.status || task.status === opts.status)
          ? 1
          : 0
      ),
      0,
    )
  }

  runningCount(): number {
    return this.tasks.reduce((n, t) => (t.status === 'running' ? n + 1 : n), 0)
  }

  private async persistEntries(entries: readonly JournalEntry[]): Promise<void> {
    const next = this.writeChain.then(() => this.appendAndMaybeCompact(entries))
    this.writeChain = next.catch(() => undefined)
    await next
  }

  private async appendAndMaybeCompact(entries: readonly JournalEntry[]): Promise<void> {
    try {
      if (!this.dirEnsured) {
        await mkdir(dirname(this.journalPath), { recursive: true })
        this.dirEnsured = true
      }
      const chunk = entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n'
      await appendFile(this.journalPath, chunk, 'utf8')
      this.journalBytes += Buffer.byteLength(chunk, 'utf8')
      if (this.journalBytes >= Math.max(this.compactMinBytes, this.snapshotBytes)) {
        await this.compactNow()
      }
    } catch (err) {
      this.logger.warn('headless_registry.flush_failed', { err })
    }
  }

  private async compactNow(): Promise<void> {
    const tmp = `${this.path}.tmp`
    const payload = JSON.stringify(
      { version: 3, tasks: this.tasks.map(stripEphemeralProgress) },
      null,
      2,
    )
    await writeFile(tmp, payload, 'utf8')
    await rename(tmp, this.path)
    this.snapshotBytes = Buffer.byteLength(payload, 'utf8')
    await unlink(this.journalPath).catch(() => undefined)
    this.journalBytes = 0
  }
}

function inquirySubjectMatches(
  actual: HeadlessInquirySubject | undefined,
  expected: HeadlessInquiryScope,
): boolean {
  if (!actual || actual.kind !== expected.kind) return false
  if (actual.kind === 'inbox' && expected.kind === 'inbox') {
    return actual.entryId === expected.entryId
  }
  if (actual.kind === 'issue' && expected.kind === 'issue') {
    return actual.workspaceId === expected.workspaceId && actual.issueId === expected.issueId
  }
  return false
}
