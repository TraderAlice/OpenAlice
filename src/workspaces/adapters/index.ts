import type { CustomAcpAgentPreference } from '../../core/preferences.js';
import { AdapterRegistry, type CliAdapter } from '../cli-adapter.js';
import {
  BUILTIN_ACP_CATALOG,
  createAcpCatalogAdapter,
  createCustomAcpAdapter,
} from './acp-catalog.js';
import { ompAdapter } from './omp.js';
import { shellAdapter } from './shell.js';

export const BUILTIN_ACP_ADAPTERS: readonly CliAdapter[] =
  BUILTIN_ACP_CATALOG.map((entry) => createAcpCatalogAdapter(entry));

/**
 * Single registration point for OpenAlice's simplified harness runtimes:
 *   1. `omp` — sole first-class managed coding agent (default);
 *   2. Declarative `ACP` external CLI presets (`claude`, `codex`, `opencode`, `cursor`, `agy`);
 *   3. `shell` — plain utility terminal.
 */
export const BUILTIN_ADAPTERS: readonly CliAdapter[] = [
  ompAdapter,
  ...BUILTIN_ACP_ADAPTERS,
  shellAdapter,
];

const RESERVED_BUILTIN_IDS = new Set(BUILTIN_ADAPTERS.map((a) => a.id));

export function syncCustomAcpAdapters(
  registry: AdapterRegistry,
  customAcpAgents: readonly CustomAcpAgentPreference[] = [],
): void {
  for (const existing of registry.list()) {
    if (!RESERVED_BUILTIN_IDS.has(existing.id)) {
      registry.unregister(existing.id);
    }
  }
  for (const custom of customAcpAgents) {
    if (RESERVED_BUILTIN_IDS.has(custom.id) || registry.get(custom.id)) continue;
    registry.register(createCustomAcpAdapter(custom));
  }
}

export function createBuiltinAdapterRegistry(
  customAcpAgents: readonly CustomAcpAgentPreference[] = [],
): AdapterRegistry {
  const registry = new AdapterRegistry();
  for (const adapter of BUILTIN_ADAPTERS) {
    registry.register(adapter, { default: adapter.id === ompAdapter.id });
  }
  syncCustomAcpAdapters(registry, customAcpAgents);
  return registry;
}
