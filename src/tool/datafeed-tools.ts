/**
 * Workspace-scoped `alice datafeed` tools — first-class CLI/MCP surface for
 * verifying, registering, binding, listing, and reloading Workspace-hosted
 * TS/Python K-line scraper scripts.
 *
 * `workspaceId` is injected by OpenAlice from the caller's Workspace identity
 * (`WorkspaceToolContext`), so Agents never forge or guess workspace IDs.
 */

import { tool } from 'ai'
import { z } from 'zod'
import type { WorkspaceToolContext, WorkspaceToolFactory } from '../core/workspace-tool-center.js'
import {
  MAX_SCRIPT_TIMEOUT_MS,
  MIN_SCRIPT_TIMEOUT_MS,
  SCRIPT_RUNTIME_KINDS,
  type ScriptRuntimeKind,
} from '../domain/market-data/datafeed/index.js'

const ASSET_CLASSES = ['equity', 'crypto', 'currency', 'commodity'] as const
const RUNTIME_ENUM = z.enum(SCRIPT_RUNTIME_KINDS as [ScriptRuntimeKind, ...ScriptRuntimeKind[]])

function requireManager(ctx: WorkspaceToolContext) {
  if (!ctx.scriptDatafeedManager) {
    throw new Error('Custom script datafeed manager is unavailable in this runtime')
  }
  return ctx.scriptDatafeedManager
}

export const datafeedVerifyFactory: WorkspaceToolFactory = {
  name: 'datafeed_verify',
  build(ctx) {
    return tool({
      description: [
        'Run the deterministic contract verifier against a Datafeed scraper script in THIS Workspace.',
        'Executes the script in an isolated subprocess (cwd = this Workspace) using Stdio JSON v1',
        'and validates getConfig/resolveSymbol (optional) and getBars (required: Unix-ms timestamps,',
        'strictly ascending order, OHLC sanity bounds, non-negative volume).',
      ].join(' '),
      inputSchema: z.object({
        entry: z.string().min(1).describe('Path to the .ts/.js/.py script relative to this Workspace root (e.g. "datafeeds/eastmoney.ts")'),
        symbol: z.string().min(1).describe('Native symbol to test with getBars (e.g. "1.600519", "AAPL", "POLY-YES")'),
        resolution: z.string().optional().describe('TradingView resolution: 1, 5, 15, 30, 60, 240, 1D, 1W (or 1m/5m/1h/1d/1w). Default: 1D'),
        from: z.number().int().nonnegative().optional().describe('Optional lower bound Unix timestamp in seconds'),
        to: z.number().int().nonnegative().optional().describe('Optional upper bound Unix timestamp in seconds'),
        count: z.number().int().min(1).max(5000).optional().describe('Optional countBack bar count (default 30)'),
        runtime: RUNTIME_ENUM.optional().describe('Explicit runtime override (auto, node, bun, tsx, python, uv)'),
        timeoutMs: z.number().int().min(MIN_SCRIPT_TIMEOUT_MS).max(MAX_SCRIPT_TIMEOUT_MS).optional().describe('Execution timeout in ms'),
        allowEmpty: z.boolean().optional().describe('Pass verification even if getBars returns 0 bars with noData: true'),
        checkQuotes: z.boolean().optional().describe('Also smoke-test getQuotes'),
        checkDepth: z.boolean().optional().describe('Also smoke-test getDepth (L2 orderbook)'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const report = await manager.verifyScript(ctx.workspaceId, {
            entry: input.entry,
            symbol: input.symbol,
            ...(input.resolution ? { resolution: input.resolution } : {}),
            ...(input.from !== undefined ? { from: input.from } : {}),
            ...(input.to !== undefined ? { to: input.to } : {}),
            ...(input.count !== undefined ? { countBack: input.count } : {}),
            ...(input.runtime ? { runtime: input.runtime } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            ...(input.allowEmpty ? { allowEmpty: true } : {}),
            ...(input.checkQuotes ? { checkQuotes: true } : {}),
            ...(input.checkDepth ? { checkDepth: true } : {}),
          })
          return { ok: report.passed, workspaceId: ctx.workspaceId, report }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedRegisterFactory: WorkspaceToolFactory = {
  name: 'datafeed_register',
  build(ctx) {
    return tool({
      description: [
        'Explicitly register (or update) a custom TS/Python Datafeed script from THIS Workspace into',
        'the current AliceProject DatafeedRegistry. Run `alice datafeed verify` first to validate the contract.',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().min(1).describe('Unique sourceId (lowercase alphanumeric, "-" or "_", e.g. "eastmoney-a")'),
        entry: z.string().min(1).describe('Path to the .ts/.js/.py script relative to this Workspace root'),
        displayName: z.string().optional().describe('Human-readable source name shown in Market UI'),
        runtime: RUNTIME_ENUM.optional().describe('Runtime override (default: auto)'),
        timeoutMs: z.number().int().min(MIN_SCRIPT_TIMEOUT_MS).max(MAX_SCRIPT_TIMEOUT_MS).optional().describe('Per-call timeout in ms (default: 20000)'),
        override: z.boolean().optional().describe('When true, allows overriding a built-in vendor id'),
        disabled: z.boolean().optional().describe('Register as disabled without activating in DatafeedRegistry'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const source = await manager.registerSource({
            id: input.id,
            workspaceId: ctx.workspaceId,
            entry: input.entry,
            ...(input.displayName ? { displayName: input.displayName } : {}),
            ...(input.runtime ? { runtime: input.runtime } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            ...(input.override !== undefined ? { override: input.override } : {}),
            enabled: input.disabled ? false : true,
          })
          return { ok: true as const, source }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedUnregisterFactory: WorkspaceToolFactory = {
  name: 'datafeed_unregister',
  build(ctx) {
    return tool({
      description: 'Remove a registered custom Datafeed source by id from the current AliceProject.',
      inputSchema: z.object({
        id: z.string().min(1).describe('Registered custom sourceId to remove'),
        removeBindings: z.boolean().optional().describe('Also remove any asset bindings pointing to this sourceId'),
      }),
      execute: async ({ id, removeBindings }) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.unregisterSource(id, { removeBindings: Boolean(removeBindings) })
          return { ok: true as const, id, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedBindFactory: WorkspaceToolFactory = {
  name: 'datafeed_bind',
  build(ctx) {
    return tool({
      description: [
        'Bind an asset (assetClass + symbol) to a Datafeed sourceId + nativeSymbol so opening that',
        'asset page or querying bars automatically resolves to this source before built-in vendor defaults.',
      ].join(' '),
      inputSchema: z.object({
        assetClass: z.enum(ASSET_CLASSES).describe('Asset class: equity, crypto, currency, or commodity'),
        symbol: z.string().min(1).describe('Asset symbol as opened in Market UI (e.g. "600519.SH", "NVDA", "BTC/USDT")'),
        source: z.string().min(1).describe('Target Datafeed sourceId (e.g. "eastmoney-a")'),
        nativeSymbol: z.string().optional().describe('Native symbol understood by that source (defaults to symbol)'),
        displayName: z.string().optional().describe('Optional human-readable asset name shown in search & Market sidebar (e.g. "贵州茅台")'),
      }),
      execute: async ({ assetClass, symbol, source, nativeSymbol, displayName }) => {
        try {
          const manager = requireManager(ctx)
          const binding = await manager.bindAsset({
            assetClass,
            symbol,
            sourceId: source,
            ...(nativeSymbol ? { nativeSymbol } : {}),
            ...(displayName ? { displayName } : {}),
          })
          return {
            ok: true as const,
            binding,
            barId: `${binding.sourceId}|${binding.nativeSymbol}`,
          }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedUnbindFactory: WorkspaceToolFactory = {
  name: 'datafeed_unbind',
  build(ctx) {
    return tool({
      description: 'Remove an explicit asset-to-source binding so the asset reverts to built-in vendor defaults.',
      inputSchema: z.object({
        assetClass: z.enum(ASSET_CLASSES).describe('Asset class: equity, crypto, currency, or commodity'),
        symbol: z.string().min(1).describe('Asset symbol to unbind'),
      }),
      execute: async ({ assetClass, symbol }) => {
        try {
          const manager = requireManager(ctx)
          const removed = await manager.unbindAsset(assetClass, symbol)
          return { ok: true as const, assetClass, symbol, removed }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedListFactory: WorkspaceToolFactory = {
  name: 'datafeed_list',
  build(ctx) {
    return tool({
      description: 'List all registered custom Workspace Datafeed scripts (with owning Workspace, entry path, and health status) and asset bindings.',
      inputSchema: z.object({
        selfOnly: z.boolean().optional().describe('Only show sources owned by THIS Workspace'),
      }),
      execute: async ({ selfOnly }) => {
        try {
          const manager = requireManager(ctx)
          const inv = manager.getInventory()
          const sources = selfOnly
            ? inv.sources.filter((item) => item.source.workspaceId === ctx.workspaceId)
            : inv.sources
          return {
            ok: true as const,
            workspaceId: ctx.workspaceId,
            sources,
            bindings: inv.bindings,
          }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedReloadFactory: WorkspaceToolFactory = {
  name: 'datafeed_reload',
  build(ctx) {
    return tool({
      description: 'Reload custom Datafeed registrations and asset bindings from disk and refresh DatafeedRegistry.',
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const manager = requireManager(ctx)
          const summary = await manager.reload()
          return { ok: true as const, ...summary }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedForkFactory: WorkspaceToolFactory = {
  name: 'datafeed_fork',
  build(ctx) {
    return tool({
      description: [
        'Fork an official shipped K-line Datafeed script (yfinance, deribit, eastmoney, twse, or fmp) into THIS Workspace',
        'and register it with override=true so you can inspect, patch, and customize it in place.',
      ].join(' '),
      inputSchema: z.object({
        id: z.enum(['yfinance', 'deribit', 'eastmoney', 'twse', 'fmp']).describe('Official built-in datafeed id to fork'),
        entry: z.string().optional().describe('Workspace-relative destination path (default: datafeeds/<id>.ts)'),
        force: z.boolean().optional().describe('Overwrite destination file if it already exists'),
      }),
      execute: async ({ id, entry, force }) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.forkBuiltin(id, ctx.workspaceId, {
            ...(entry ? { entry } : {}),
            ...(force ? { force: true } : {}),
          })
          return { ok: true as const, workspaceId: ctx.workspaceId, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedRestoreFactory: WorkspaceToolFactory = {
  name: 'datafeed_restore',
  build(ctx) {
    return tool({
      description: 'Restore an official built-in Datafeed script (yfinance, deribit, eastmoney, twse, or fmp) by removing its Workspace override.',
      inputSchema: z.object({
        id: z.enum(['yfinance', 'deribit', 'eastmoney', 'twse', 'fmp']).describe('Official built-in datafeed id to restore'),
      }),
      execute: async ({ id }) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.restoreBuiltin(id)
          return { ok: true as const, id, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const datafeedToolFactories: WorkspaceToolFactory[] = [
  datafeedVerifyFactory,
  datafeedRegisterFactory,
  datafeedUnregisterFactory,
  datafeedForkFactory,
  datafeedRestoreFactory,
  datafeedBindFactory,
  datafeedUnbindFactory,
  datafeedListFactory,
  datafeedReloadFactory,
]
