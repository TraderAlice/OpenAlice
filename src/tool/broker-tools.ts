/**
 * Workspace-scoped `alice broker` tools — first-class CLI/MCP surface for
 * listing, verifying, installing local dependencies, registering, unregistering,
 * forking, restoring, and reloading cross-language UTA Broker Plugins
 * (TypeScript/JavaScript, Python, or compiled native Rust/Go/C++ binaries).
 *
 * `workspaceId` is injected by OpenAlice from the caller's Workspace identity
 * (`WorkspaceToolContext`), so Agents never forge or guess workspace IDs.
 */

import { tool } from 'ai'
import { z } from 'zod'
import type { WorkspaceToolContext, WorkspaceToolFactory } from '../core/workspace-tool-center.js'
import {
  BROKER_PLUGIN_RUNTIMES,
  MAX_PLUGIN_TIMEOUT_MS,
  MIN_PLUGIN_TIMEOUT_MS,
  type BrokerPluginRuntimeKind,
} from '../domain/trading/plugin/index.js'

const RUNTIME_ENUM = z.enum(BROKER_PLUGIN_RUNTIMES as unknown as [BrokerPluginRuntimeKind, ...BrokerPluginRuntimeKind[]])

function requireManager(ctx: WorkspaceToolContext) {
  if (!ctx.scriptBrokerManager) {
    throw new Error('Script broker manager is unavailable in this runtime')
  }
  return ctx.scriptBrokerManager
}

export const brokerListFactory: WorkspaceToolFactory = {
  name: 'broker_list',
  build(ctx) {
    return tool({
      description: [
        'List all official built-in UTA Broker Plugins (`alpaca`, `ccxt`, `ibkr`, `leverup`, `longbridge`),',
        'custom or forked Workspace broker plugins, local dependency install status, and exposed account presets.',
      ].join(' '),
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const manager = requireManager(ctx)
          return {
            ok: true as const,
            workspaceId: ctx.workspaceId,
            plugins: manager.listCatalog(),
            presets: manager.listPresets(),
          }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerVerifyFactory: WorkspaceToolFactory = {
  name: 'broker_verify',
  build(ctx) {
    return tool({
      description: [
        'Verify a Broker Plugin contract via Stdio NDJSON v1 (`describe` handshake + local dependency check).',
        'Pass `entry` to test an unregistered `.ts`/`.js`/`.py`/executable binary inside THIS Workspace,',
        'or pass `id` alone to verify an already-registered / built-in plugin.',
      ].join(' '),
      inputSchema: z.object({
        entry: z.string().optional().describe('Workspace-relative path to plugin entry (e.g. "brokers/my-venue/index.ts", "brokers/venue.py", or "brokers/venue-bin")'),
        id: z.string().optional().describe('Plugin ID (required when verifying an existing plugin without --entry; optional hint with --entry)'),
        runtime: RUNTIME_ENUM.optional().describe('Runtime override (auto, node, bun, tsx, python, uv, binary)'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          if (!input.entry && !input.id) {
            return { ok: false as const, error: 'Pass --entry <workspace-relative-path> or --id <plugin-id> to verify a broker plugin.' }
          }
          const report = await manager.verifyPlugin({
            ...(input.id ? { pluginId: input.id } : {}),
            ...(input.entry ? { workspaceId: ctx.workspaceId, entry: input.entry } : {}),
            ...(input.runtime ? { runtime: input.runtime } : {}),
          })
          return { ok: report.ok, workspaceId: ctx.workspaceId, report }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerInstallFactory: WorkspaceToolFactory = {
  name: 'broker_install',
  build(ctx) {
    return tool({
      description: [
        'Install local runtime dependencies (`package.json` via bun/npm/pnpm or `pyproject.toml`/`requirements.txt` via uv/pip)',
        'for a Broker Plugin (e.g. `ccxt`, `longbridge`, `leverup`, or a custom Workspace plugin).',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().min(1).describe('Broker plugin ID whose local dependencies should be installed (e.g. "ccxt", "longbridge")'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const plugin = await manager.installPlugin(input.id.trim())
          return { ok: true as const, plugin }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerRegisterFactory: WorkspaceToolFactory = {
  name: 'broker_register',
  build(ctx) {
    return tool({
      description: [
        'Register (or update) a custom TypeScript/JavaScript, Python, or compiled native-binary UTA Broker Plugin',
        'from THIS Workspace into the current AliceProject. Run `alice broker verify` first to validate `describe`.',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().min(1).describe('Unique plugin ID (lowercase alphanumeric, "-" or "_", e.g. "tradestation" or "rust-fix-venue")'),
        entry: z.string().min(1).describe('Path to the script or executable relative to THIS Workspace root'),
        displayName: z.string().optional().describe('Human-readable plugin name shown in Settings → Broker → Plugins'),
        description: z.string().optional().describe('Short summary of supported venues and capabilities'),
        runtime: RUNTIME_ENUM.optional().describe('Runtime override (auto, node, bun, tsx, python, uv, binary)'),
        timeoutMs: z.number().int().min(MIN_PLUGIN_TIMEOUT_MS).max(MAX_PLUGIN_TIMEOUT_MS).optional().describe('Per-request RPC timeout in ms (default 30000)'),
        idleTimeoutMs: z.number().int().min(5_000).max(600_000).optional().describe('Ephemeral session idle TTL in ms before closing warm socket/process (default 60000)'),
        override: z.boolean().optional().describe('Allow overriding an official built-in broker plugin with the same id'),
        enabled: z.boolean().optional().describe('Whether the plugin is enabled immediately (default: true)'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.registerPlugin({
            id: input.id.trim(),
            workspaceId: ctx.workspaceId,
            entry: input.entry,
            ...(input.displayName ? { displayName: input.displayName } : {}),
            ...(input.description ? { description: input.description } : {}),
            ...(input.runtime ? { runtime: input.runtime } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            ...(input.idleTimeoutMs !== undefined ? { idleTimeoutMs: input.idleTimeoutMs } : {}),
            ...(input.override !== undefined ? { override: input.override } : {}),
            ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          })
          return { ok: true as const, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerUnregisterFactory: WorkspaceToolFactory = {
  name: 'broker_unregister',
  build(ctx) {
    return tool({
      description: 'Unregister a custom Broker Plugin from the current AliceProject.',
      inputSchema: z.object({
        id: z.string().min(1).describe('Custom broker plugin ID to unregister'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const removed = await manager.unregisterPlugin(input.id.trim())
          return { ok: true as const, id: input.id.trim(), removed }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerForkFactory: WorkspaceToolFactory = {
  name: 'broker_fork',
  build(ctx) {
    return tool({
      description: [
        'Copy an official built-in UTA Broker Plugin (`alpaca`, `ccxt`, `ibkr`, `leverup`, `longbridge`)',
        'together with `_sdk.ts`/`_shared.ts` into THIS Workspace (default `brokers/<id>/`) and register it',
        'with `override: true` so you can customize or hot-fix broker behavior in place.',
      ].join(' '),
      inputSchema: z.object({
        id: z.string().min(1).describe('Official built-in broker plugin ID (`alpaca`, `ccxt`, `ibkr`, `leverup`, or `longbridge`)'),
        targetDir: z.string().optional().describe('Workspace-relative destination folder (default: brokers/<id>)'),
        force: z.boolean().optional().describe('Overwrite existing folder in Workspace if already present'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const res = await manager.forkBuiltin({
            pluginId: input.id.trim(),
            workspaceId: ctx.workspaceId,
            ...(input.targetDir ? { targetDir: input.targetDir } : {}),
            ...(input.force ? { overwrite: true } : {}),
          })
          return { ok: true as const, ...res }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerRestoreFactory: WorkspaceToolFactory = {
  name: 'broker_restore',
  build(ctx) {
    return tool({
      description: 'Remove a Workspace override for an official Broker Plugin (`alpaca`, `ccxt`, `ibkr`, `leverup`, `longbridge`) and restore the shipped official implementation.',
      inputSchema: z.object({
        id: z.string().min(1).describe('Official built-in broker plugin ID to restore'),
      }),
      execute: async (input) => {
        try {
          const manager = requireManager(ctx)
          const plugin = await manager.restoreBuiltin(input.id.trim())
          return { ok: true as const, plugin }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerReloadFactory: WorkspaceToolFactory = {
  name: 'broker_reload',
  build(ctx) {
    return tool({
      description: 'Reload `$OPENALICE_HOME/data/brokers.json`, close warm plugin subprocesses, and re-discover all Broker Plugins and presets.',
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const manager = requireManager(ctx)
          await manager.reload()
          return {
            ok: true as const,
            plugins: manager.listCatalog(),
          }
        } catch (err) {
          return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
        }
      },
    })
  },
}

export const brokerWorkspaceToolFactories: readonly WorkspaceToolFactory[] = [
  brokerListFactory,
  brokerVerifyFactory,
  brokerInstallFactory,
  brokerRegisterFactory,
  brokerUnregisterFactory,
  brokerForkFactory,
  brokerRestoreFactory,
  brokerReloadFactory,
]
