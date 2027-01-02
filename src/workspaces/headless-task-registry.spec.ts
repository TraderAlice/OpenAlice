import { existsSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  HeadlessTaskRegistry,
  headlessLogPaths,
  headlessTaskJournalPath,
} from './headless-task-registry.js'
import type { Logger } from './logger.js'

const noopLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  child() {
    return noopLogger
  },
} as unknown as Logger

let dir: string
let path: string
let resumeSequence: number
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'htr-'))
  path = join(dir, 'tasks.json')
  resumeSequence = 0
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

type CreateInput = Parameters<HeadlessTaskRegistry['create']>[0]

function createTask(
  registry: HeadlessTaskRegistry,
  input: Omit<CreateInput, 'resumeId'> & { resumeId?: string },
) {
  return registry.create({
    ...input,
    resumeId: input.resumeId ?? `resume-test-${++resumeSequence}`,
  })
}

describe('HeadlessTaskRegistry', () => {
  it('create → running record, listed newest-first', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const a = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'do A', startedAt: 1 })
    const b = await createTask(reg, { wsId: 'w2', agent: 'pi', prompt: 'do B', startedAt: 2 })
    expect(a.status).toBe('running')
    expect(a.taskId).toMatch(/^run-[A-Za-z0-9_-]{8}$/)
    expect(a.resumeId).toBe('resume-test-1')
    expect(reg.list().map((t) => t.taskId)).toEqual([b.taskId, a.taskId]) // newest-first
    expect(reg.runningCount()).toBe(2)
  })

  it('complete updates status; get returns it; runningCount drops', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const a = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'x', startedAt: 1 })
    await reg.setProgress(a.taskId, {
      updatedAt: 1,
      assistantText: 'working',
      blocks: [{ type: 'text', text: 'working' }],
      metrics: { textBlocks: 1, toolCalls: 0, toolFailures: 0 },
    })
    await reg.complete(a.taskId, { status: 'done', exitCode: 0, durationMs: 5, finishedAt: 2 })
    expect(reg.get(a.taskId)?.status).toBe('done')
    expect(reg.get(a.taskId)?.exitCode).toBe(0)
    expect(reg.get(a.taskId)?.progress).toBeUndefined()
    expect(reg.runningCount()).toBe(0)
  })

  it('persists process startup evidence and typed launch failures', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const task = await createTask(reg, {
      wsId: 'w1',
      agent: 'pi',
      prompt: 'x',
      startedAt: 1,
    })
    await reg.complete(task.taskId, {
      status: 'failed',
      finishedAt: 2,
      processStarted: false,
      launchErrorCode: 'unsupported_windows_batch_shim',
      exitCode: -1,
      error: 'batch-only shim',
    })
    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.get(task.taskId)).toMatchObject({
      processStarted: false,
      launchErrorCode: 'unsupported_windows_batch_shim',
      error: 'batch-only shim',
    })
  })

  it('list filters by wsId / resumeId / status / limit', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const a = await createTask(reg, { wsId: 'w1', resumeId: 'resume-target', agent: 'codex', prompt: 'x', startedAt: 1 })
    await createTask(reg, { wsId: 'w2', resumeId: 'resume-other-ws', agent: 'pi', prompt: 'y', startedAt: 2 })
    for (let i = 0; i < 60; i++) {
      await createTask(reg, { wsId: 'w1', resumeId: 'resume-busy', agent: 'codex', prompt: `busy-${i}`, startedAt: 3 + i })
    }
    await reg.complete(a.taskId, { status: 'done' })
    expect(reg.list({ wsId: 'w2' }).length).toBe(1)
    expect(reg.list({ status: 'done' }).map((t) => t.taskId)).toEqual([a.taskId])
    expect(reg.list({ limit: 1 }).length).toBe(1)
    expect(reg.list({ wsId: 'w1', resumeId: 'resume-target', limit: 5 }).map((t) => t.taskId)).toEqual([a.taskId])
    expect(reg.count({ wsId: 'w1', resumeId: 'resume-target' })).toBe(1)
  })

  it('records a composite Issue trigger when an issue fired the run', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const fired = await createTask(reg, {
      wsId: 'w1',
      agent: 'codex',
      prompt: 'x',
      startedAt: 1,
      trigger: {
        kind: 'issue',
        workspaceId: 'home',
        issueId: 'daily-scan',
        retryOfTaskId: 'failed-occurrence',
        metadata: { kind: 'connector-cron-issue', connectorId: 'telegram' },
      },
    })
    const manual = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'y', startedAt: 2 })
    expect(fired.trigger).toEqual({
      kind: 'issue',
      workspaceId: 'home',
      issueId: 'daily-scan',
      retryOfTaskId: 'failed-occurrence',
      metadata: { kind: 'connector-cron-issue', connectorId: 'telegram' },
    })
    // Manual runs leave the field absent (not undefined-valued) so the JSON stays clean.
    expect('trigger' in manual).toBe(false)
    // Persists across reload.
    const reg2 = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reg2.get(fired.taskId)?.trigger).toEqual(fired.trigger)
  })

  it('persists an explicit unlimited watchdog separately from historical absence', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const unlimited = await createTask(reg, {
      wsId: 'w1',
      agent: 'codex',
      prompt: 'x',
      startedAt: 1,
      trigger: { kind: 'issue', workspaceId: 'home', issueId: 'daily-scan' },
    })
    const manual = await createTask(reg, {
      wsId: 'w1', agent: 'codex', prompt: 'y', startedAt: 2,
    })

    const reg2 = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reg2.get(unlimited.taskId)).toHaveProperty('timeoutMs', null)
    expect(reg2.get(manual.taskId)).not.toHaveProperty('timeoutMs')
  })

  it('persists requested one-run model and effort', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const task = await createTask(reg, {
      wsId: 'w1',
      agent: 'codex',
      model: 'gpt-5.6',
      effort: 'high',
      prompt: 'x',
      startedAt: 1,
    })
    const reg2 = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reg2.get(task.taskId)).toMatchObject({ model: 'gpt-5.6', effort: 'high' })
  })

  it('persists and reverse-filters business inquiry subjects', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const inbox = await createTask(reg, {
      wsId: 'w1', agent: 'pi', prompt: 'why?', startedAt: 1,
      inquiry: {
        subject: { kind: 'inbox', entryId: 'entry-1' },
        question: 'why?',
        resolution: { mode: 'exact' },
      },
    })
    const owner = await createTask(reg, {
      wsId: 'w1', agent: 'codex', prompt: 'status?', startedAt: 2,
      inquiry: {
        subject: { kind: 'issue', workspaceId: 'w1', issueId: 'issue-1', relation: 'owner' },
        question: 'status?',
        resolution: { mode: 'exact' },
      },
    })
    const run = await createTask(reg, {
      wsId: 'w1', agent: 'codex', prompt: 'what happened?', startedAt: 3,
      inquiry: {
        subject: { kind: 'issue', workspaceId: 'w1', issueId: 'issue-1', relation: 'run', runId: 'run-old' },
        question: 'what happened?',
        resolution: { mode: 'reconstructed', reason: 'missing-origin' },
      },
    })

    expect(reg.list({ inquiry: { kind: 'inbox', entryId: 'entry-1' } }).map((task) => task.taskId))
      .toEqual([inbox.taskId])
    expect(reg.list({ inquiry: { kind: 'issue', workspaceId: 'w1', issueId: 'issue-1' } }).map((task) => task.taskId))
      .toEqual([run.taskId, owner.taskId])
    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.get(owner.taskId)?.inquiry?.subject).toMatchObject({ relation: 'owner' })
  })

  it('list filters by issueId (the issue detail Activity feed join)', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const a = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'x', startedAt: 1, trigger: { kind: 'issue', workspaceId: 'home', issueId: 'iss-a' } })
    const b = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'y', startedAt: 2, trigger: { kind: 'issue', workspaceId: 'home', issueId: 'iss-a' } })
    await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'z', startedAt: 3, trigger: { kind: 'issue', workspaceId: 'home', issueId: 'iss-b' } })
    await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'm', startedAt: 4 }) // manual, no issueId
    // newest-first, only iss-a's runs.
    expect(reg.list({ issue: { workspaceId: 'home', issueId: 'iss-a' } }).map((t) => t.taskId)).toEqual([b.taskId, a.taskId])
  })

  it('stores the full task prompt (not truncated — collapsible in the UI)', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const a = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'x'.repeat(1000), startedAt: 1 })
    expect(a.prompt.length).toBe(1000)
  })

  it('persists completed records across reload', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const a = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'x', startedAt: 1 })
    await reg.complete(a.taskId, { status: 'done', finishedAt: 2 })
    const reg2 = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reg2.get(a.taskId)?.status).toBe('done')
  })

  it('serializes concurrent registry writes without losing records', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const created = await Promise.all(
      Array.from({ length: 24 }, (_, index) => createTask(reg, {
        wsId: `w${index % 3}`,
        agent: index % 2 ? 'pi' : 'codex',
        prompt: `task ${index}`,
        startedAt: index,
      })),
    )
    await Promise.all(created.map((task, index) => reg.complete(task.taskId, {
      status: 'done',
      output: { hasAssistantReply: true, assistantPreview: `reply ${index}`, blockCount: 2, toolCalls: 1, toolFailures: 0 },
    })))
    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.list()).toHaveLength(24)
    expect(reloaded.list().every((task) => task.status === 'done' && task.output?.toolCalls === 1)).toBe(true)
  })

  it('pages newest-first with a stable task cursor', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const oldest = await createTask(reg, { wsId: 'w1', agent: 'claude', prompt: 'oldest', startedAt: 1 })
    const middle = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'middle', startedAt: 2 })
    const newest = await createTask(reg, { wsId: 'w1', agent: 'pi', prompt: 'newest', startedAt: 3 })

    expect(reg.list({ limit: 2 }).map((task) => task.taskId)).toEqual([newest.taskId, middle.taskId])
    expect(reg.list({ cursor: middle.taskId, limit: 2 }).map((task) => task.taskId)).toEqual([oldest.taskId])
    expect(reg.list({ cursor: 'pruned-task', limit: 2 })).toEqual([])
    expect(reg.count({ wsId: 'w1' })).toBe(3)
    expect(reg.count({ status: 'running' })).toBe(3)
  })

  it('reconcile-on-boot flips a leftover running task → interrupted', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'x', startedAt: 1 }) // stays running
    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.runningCount()).toBe(0)
    expect(reloaded.list()[0]?.status).toBe('interrupted')
  })

  it('setAgentSessionId records the id mid-run and persists across reload', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const a = await createTask(reg, { wsId: 'w1', agent: 'claude', prompt: 'x', startedAt: 1 })
    await reg.setAgentSessionId(a.taskId, '414d6b8c-95b4-4e01-8ffc-4b6332da17d4')
    expect(reg.get(a.taskId)?.agentSessionId).toBe('414d6b8c-95b4-4e01-8ffc-4b6332da17d4')
    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.get(a.taskId)?.agentSessionId).toBe('414d6b8c-95b4-4e01-8ffc-4b6332da17d4')
  })

  it('keeps records and logs beyond the former 200-run retention cap', async () => {
    const logsDir = join(dir, 'logs')
    await mkdir(logsDir, { recursive: true })
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const first = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'old', startedAt: 1 })
    await reg.complete(first.taskId, { status: 'done' })
    const firstLogs = headlessLogPaths(logsDir, first.taskId)
    await writeFile(firstLogs.stdout, 'old stdout')
    await writeFile(firstLogs.stderr, 'old stderr')
    await writeFile(firstLogs.structured, '{}')
    // Cross the historical 200-record cap. Runs are durable product history.
    for (let i = 0; i < 200; i++) {
      const t = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: `t${i}`, startedAt: 2 + i })
      await reg.complete(t.taskId, { status: 'done' })
    }
    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.get(first.taskId)?.status).toBe('done')
    expect(reloaded.count()).toBe(201)
    expect(existsSync(firstLogs.stdout)).toBe(true)
    expect(existsSync(firstLogs.stderr)).toBe(true)
    expect(existsSync(firstLogs.structured)).toBe(true)
  }, 30_000)

  it('keeps one resumeId across executions and records direct lineage', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const first = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'first', startedAt: 1 })
    await reg.complete(first.taskId, { status: 'done' })
    const second = await createTask(reg, {
      wsId: 'w1', agent: 'codex', prompt: 'follow-up', startedAt: 2,
      resumeId: first.resumeId, parentTaskId: first.taskId,
    })
    expect(second.taskId).not.toBe(first.taskId)
    expect(second.resumeId).toBe(first.resumeId)
    expect(second.parentTaskId).toBe(first.taskId)
    expect(reg.latestForResumeId(first.resumeId)?.taskId).toBe(second.taskId)
  })

  it('setProgress updates in-memory progress without writing to disk', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const task = await createTask(reg, { wsId: 'w1', agent: 'pi', prompt: 'work', startedAt: 1 })
    const journalPath = headlessTaskJournalPath(path)
    const beforeSize = existsSync(journalPath) ? (await stat(journalPath)).size : 0
    const beforeSnap = existsSync(path) ? (await stat(path)).size : 0

    for (let i = 1; i <= 5; i++) {
      await reg.setProgress(task.taskId, {
        updatedAt: i * 1000,
        assistantText: `step ${i}`,
        blocks: [{ type: 'text', text: `step ${i}` }],
        metrics: { textBlocks: i, toolCalls: i - 1, toolFailures: 0 },
      })
    }

    expect(reg.get(task.taskId)?.progress?.assistantText).toBe('step 5')
    const afterSize = existsSync(journalPath) ? (await stat(journalPath)).size : 0
    const afterSnap = existsSync(path) ? (await stat(path)).size : 0
    expect(afterSize).toBe(beforeSize)
    expect(afterSnap).toBe(beforeSnap)
  })

  it('appends steady-state mutations to companion journal instead of rewriting a large snapshot', async () => {
    const seedTasks = Array.from({ length: 80 }, (_, index) => ({
      taskId: `run-seed${String(index).padStart(4, '0')}`,
      resumeId: `resume-seed-${index}`,
      wsId: 'w1',
      agent: 'pi',
      prompt: `prompt-${index}-${'x'.repeat(2048)}`,
      status: 'done',
      startedAt: index + 1,
      finishedAt: index + 2,
    }))
    await writeFile(path, JSON.stringify({ version: 3, tasks: seedTasks }, null, 2), 'utf8')
    const snapBefore = await stat(path)
    expect(snapBefore.size).toBeGreaterThan(150_000)

    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const created = await createTask(reg, { wsId: 'w1', agent: 'pi', prompt: 'small update', startedAt: 1000 })
    await reg.setAgentSessionId(created.taskId, 'sess-123')
    await reg.complete(created.taskId, {
      status: 'done',
      finishedAt: 1010,
      durationMs: 10,
      exitCode: 0,
      output: { hasAssistantReply: true, assistantPreview: 'ok', blockCount: 1, toolCalls: 0, toolFailures: 0 },
    })

    const snapAfter = await stat(path)
    const journalStat = await stat(headlessTaskJournalPath(path))
    expect(snapAfter.ino).toBe(snapBefore.ino)
    expect(snapAfter.mtimeMs).toBe(snapBefore.mtimeMs)
    expect(journalStat.size).toBeLessThan(4096)

    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.count()).toBe(81)
    expect(reloaded.get(created.taskId)).toMatchObject({
      agentSessionId: 'sess-123',
      status: 'done',
      exitCode: 0,
      output: { assistantPreview: 'ok' },
    })
  })

  it('ignores a truncated trailing journal line without losing prior records', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger)
    const task = await createTask(reg, { wsId: 'w1', agent: 'codex', prompt: 'keep me', startedAt: 1 })
    await reg.complete(task.taskId, { status: 'done', finishedAt: 2 })
    await appendFile(headlessTaskJournalPath(path), '{"op":"create","task":{"taskId":"run-broken', 'utf8')

    const warnings: string[] = []
    const warnLogger = {
      ...noopLogger,
      warn(msg: string) { warnings.push(msg) },
    } as unknown as Logger
    const reloaded = await HeadlessTaskRegistry.load(path, warnLogger)
    expect(reloaded.get(task.taskId)?.status).toBe('done')
    expect(reloaded.count()).toBe(1)
    expect(warnings).toContain('headless_registry.journal_line_corrupt')
  })

  it('compacts companion journal into snapshot once journal exceeds threshold', async () => {
    const reg = await HeadlessTaskRegistry.load(path, noopLogger, { compactMinBytes: 700 })
    const t1 = await createTask(reg, { wsId: 'w1', agent: 'pi', prompt: 'a'.repeat(300), startedAt: 1 })
    await reg.complete(t1.taskId, { status: 'done', finishedAt: 2 })
    expect(existsSync(path)).toBe(false)
    expect(existsSync(headlessTaskJournalPath(path))).toBe(true)

    const t2 = await createTask(reg, { wsId: 'w1', agent: 'pi', prompt: 'b'.repeat(300), startedAt: 3 })
    expect(existsSync(path)).toBe(true)
    expect(existsSync(headlessTaskJournalPath(path))).toBe(false)
    const rawSnapshot = JSON.parse(await readFile(path, 'utf8')) as { version: number; tasks: unknown[] }
    expect(rawSnapshot.version).toBe(3)
    expect(rawSnapshot.tasks).toHaveLength(2)

    await reg.complete(t2.taskId, { status: 'done', finishedAt: 4 })
    const reloaded = await HeadlessTaskRegistry.load(path, noopLogger)
    expect(reloaded.get(t1.taskId)?.status).toBe('done')
    expect(reloaded.get(t2.taskId)?.status).toBe('done')
  })
})
