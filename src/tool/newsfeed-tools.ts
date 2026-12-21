/**
 * Workspace-scoped `alice newsfeed` tools — first-class CLI/MCP surface for
 * verifying, registering, forking, restoring, listing, reloading, and pulling
 * Workspace-hosted TS/Python Newsfeed hot-scraper scripts.
 *
 * `workspaceId` is injected by OpenAlice from the caller's Workspace identity
 * (`WorkspaceToolContext`), so Agents never forge or guess workspace IDs.
 */

import { tool } from 'ai'
import { z } from 'zod'
import type { WorkspaceToolContext, WorkspaceToolFactory } from '../core/workspace-tool-center.js'
import {
  MAX_NEWSFEED_POLL_MS,
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_NEWSFEED_POLL_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_NEWSFEED_MODES,
  SCRIPT_RUNTIME_KINDS,
  type ScriptNewsfeedMode,
  type ScriptRuntimeKind,
} from '../domain/news/newsfeed/index.js'

const RUNTIME_ENUM = z.enum(SCRIPT_RUNTIME_KINDS as [ScriptRuntimeKind, ...ScriptRuntimeKind[]])
const MODE_ENUM = z.enum(SCRIPT_NEWSFEED_MODES)

function requireManager(ctx: WorkspaceToolContext) {
  if (!ctx.scriptNewsfeedManager) {
    throw new Error('Script newsfeed manager is unavailable in this runtime')
  }
  return ctx.scriptNewsfeedManager
}

export const newsfeedVerifyFactory: WorkspaceToolFactory = {
  name: 'newsfeed_verify',
  build(ctx) {
    return tool({
      description: [
        'Run the deterministic contract verifier against a Newsfeed scraper script in THIS Workspace.',
        'Executes the script in an isolated subprocess (cwd = this Workspace) using Stdio JSON/NDJSON v1',
        'and validates getConfig (optional), poll or stream items (Unix-ms or ISO-8601 publishedAt,',
        'non-empty title, HTTP(S) URLs, structured categories/symbols/importance/sentiment), and optional searchNews.',
      ].join(' '),
      inputSchema: z.object({
        entry: z.string().min(1).describe('Path to the .ts/.js/.py script relative to this Workspace root (e.g. "newsfeeds/cls.ts")'),
        symbol: z.string().optional().describe('Optional sample symbol for Watchlist / searchNews validation (e.g. "AAPL", "600519")'),
        keyword: z.string().optional().describe('Optional keyword for searchNews validation'),
        limit: z.number().int().min(1).max(100).optional().describe('Max items requested during verification (default 20)'),
        runtime: RUNTIME_ENUM.optional().describe('Explicit runtime override (auto, node, bun, tsx, python, uv)'),
        timeoutMs: z.number().int().min(MIN_SCRIPT_TIMEOUT_MS).max(MAX_SCRIPT_TIMEOUT_MS).optional().describe('Execution timeout in ms'),
        allowEmpty: z.boolean().optional().describe('Pass verification even if 0 items are returned'),
        checkSearch: z.boolean().optional().describe('Also smoke-test searchNews method'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const report = await manager.verifyScript(ctx.workspaceId, {
            entry: input.entry,
            ...(input.symbol ? { symbol: input.symbol } : {}),
            ...(input.keyword ? { keyword: input.keyword } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
            ...(input.runtime ? { runtime: input.runtime } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            ...(input.allowEmpty ? { allowEmpty: true } : {}),
            ...(input.checkSearch ? { checkSearch: true } : {}),
          })
          return { ok: report.passed, workspaceId: ctx.workspaceId, report }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedRegisterFactory: WorkspaceToolFactory = {
  name: 'newsfeed_register',
  build(ctx) {
    return tool({
      description: [
        'Register (or update) a custom TS/Python Newsfeed hot-scraper script from THIS Workspace into',
        'the current AliceProject newsfeed scheduler. Run `alice newsfeed verify` first to validate the contract.',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().min(1).describe('Unique sourceId (lowercase alphanumeric, "-" or "_", e.g. "cninfo-filings")'),
        entry: z.string().min(1).describe('Path to the .ts/.js/.py script relative to this Workspace root'),
        displayName: z.string().optional().describe('Human-readable source name shown in Newsfeeds UI'),
        description: z.string().optional().describe('Short description of what this newsfeed scrapes'),
        mode: MODE_ENUM.optional().describe('Execution mode: "poll" (default self-paced one-shot) or "stream" (resident NDJSON daemon)'),
        pollIntervalMs: z.number().int().min(MIN_NEWSFEED_POLL_MS).max(MAX_NEWSFEED_POLL_MS).optional().describe('Optional poll interval override in ms'),
        runtime: RUNTIME_ENUM.optional().describe('Runtime override (default: auto)'),
        timeoutMs: z.number().int().min(MIN_SCRIPT_TIMEOUT_MS).max(MAX_SCRIPT_TIMEOUT_MS).optional().describe('Per-call timeout in ms'),
        override: z.boolean().optional().describe('Allow overriding an official built-in source with the same id'),
        enabled: z.boolean().optional().describe('Whether the source is enabled immediately (default: true)'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const source = await manager.registerSource({
            id: input.id,
            workspaceId: ctx.workspaceId,
            entry: input.entry,
            ...(input.displayName ? { displayName: input.displayName } : {}),
            ...(input.description ? { description: input.description } : {}),
            ...(input.mode ? { mode: input.mode } : {}),
            ...(input.pollIntervalMs !== undefined ? { pollIntervalMs: input.pollIntervalMs } : {}),
            ...(input.runtime ? { runtime: input.runtime } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            ...(input.override !== undefined ? { override: input.override } : {}),
            ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          })
          return { ok: true as const, source }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedUnregisterFactory: WorkspaceToolFactory = {
  name: 'newsfeed_unregister',
  build(ctx) {
    return tool({
      description: 'Unregister a custom Newsfeed script source from the current AliceProject.',
      inputSchema: z.object({
        id: z.string().min(1).describe('Source ID to unregister'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.unregisterSource(input.id)
          return { ok: true as const, id: input.id, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedForkFactory: WorkspaceToolFactory = {
  name: 'newsfeed_fork',
  build(ctx) {
    return tool({
      description: [
        'Copy an official built-in Newsfeed script (`cls`, `jin10`, `eastmoney`, `yfinance`, `fomc`, `gelonghui`, `fmp`)',
        'into THIS Workspace (default `newsfeeds/<id>.ts`) and register it with `override: true` so you can customize',
        'or repair it in place.',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().min(1).describe('Official built-in newsfeed ID (`cls`, `jin10`, `eastmoney`, `yfinance`, `fomc`, `gelonghui`, or `fmp`)'),
        entry: z.string().optional().describe('Workspace-relative destination path (default: newsfeeds/<id>.ts)'),
        force: z.boolean().optional().describe('Overwrite existing file in Workspace if already present'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.forkBuiltin(input.id, ctx.workspaceId, {
            ...(input.entry ? { entry: input.entry } : {}),
            ...(input.force ? { force: true } : {}),
          })
          return { ok: true as const, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedRestoreFactory: WorkspaceToolFactory = {
  name: 'newsfeed_restore',
  build(ctx) {
    return tool({
      description: 'Remove a Workspace override for an official Newsfeed script (`cls`, `jin10`, `eastmoney`, `yfinance`, `fomc`, `gelonghui`, `fmp`) and restore the shipped official implementation.',
      inputSchema: z.object({
        id: z.string().min(1).describe('Official built-in newsfeed ID to restore'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.restoreBuiltin(input.id)
          return { ok: true as const, id: input.id, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedListFactory: WorkspaceToolFactory = {
  name: 'newsfeed_list',
  build(ctx) {
    return tool({
      description: 'List all official built-in Newsfeed scripts, custom Workspace scrapers, and RSS subscriptions with live health diagnostics.',
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const manager = requireManager(ctx)
          const catalog = manager.getUnifiedCatalog()
          return { ok: true as const, workspaceId: ctx.workspaceId, ...catalog }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedReloadFactory: WorkspaceToolFactory = {
  name: 'newsfeed_reload',
  build(ctx) {
    return tool({
      description: 'Reload `$OPENALICE_HOME/data/newsfeeds.json` from disk and reconcile background newsfeed workers.',
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.reload()
          return { ok: true as const, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedPullFactory: WorkspaceToolFactory = {
  name: 'newsfeed_pull',
  build(ctx) {
    return tool({
      description: 'Trigger an immediate fetch and archive ingestion for a specific Newsfeed source (or omit id to pull all active sources).',
      inputSchema: z.object({
        id: z.string().optional().describe('Optional source ID (e.g. "cls", "eastmoney", "rss:fed"). Omit to pull all active feeds.'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          if (input.id?.trim()) {
            const res = await manager.pullSource(input.id.trim())
            return { ok: true as const, ...res }
          }
          const res = await manager.pullAll()
          return { ok: true as const, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const newsfeedWorkspaceToolFactories: readonly WorkspaceToolFactory[] = [
  newsfeedVerifyFactory,
  newsfeedRegisterFactory,
  newsfeedUnregisterFactory,
  newsfeedForkFactory,
  newsfeedRestoreFactory,
  newsfeedListFactory,
  newsfeedReloadFactory,
  newsfeedPullFactory,
]
