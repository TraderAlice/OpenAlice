/**
 * Broker Factory — preset → plugin / MockBroker resolver.
 *
 * Delegates live broker creation to `ScriptBrokerManager` (cross-language
 * stdio NDJSON subprocess plugins in `default/brokers/` or Workspace plugins)
 * while `mock` runs in-process via `MockBroker`.
 */

import type { UTAConfig } from '@/core/config.js'
import { dataPath, defaultPath } from '@/core/paths.js'
import type { FxService } from '../fx-service.js'
import { createScriptBrokerManager, type ScriptBrokerManager } from '../plugin/index.js'
import type { IBroker } from './types.js'

export interface BrokerServices {
  fxService?: FxService
  scriptBrokerManager?: ScriptBrokerManager
}

let fallbackManager: ScriptBrokerManager | null = null
let fallbackInitPromise: Promise<ScriptBrokerManager> | null = null

async function getFallbackScriptBrokerManager(): Promise<ScriptBrokerManager> {
  if (fallbackManager) return fallbackManager
  if (!fallbackInitPromise) {
    const mgr = createScriptBrokerManager({
      filePath: dataPath('brokers.json'),
      builtinDir: defaultPath('brokers'),
      stageRootDir: dataPath('uta-brokers'),
      cacheRootDir: dataPath('cache', 'uta-brokers'),
      resolveWorkspace: () => null,
    })
    fallbackInitPromise = mgr.reload().then(() => {
      fallbackManager = mgr
      return mgr
    })
  }
  return fallbackInitPromise
}

export async function createBroker(config: UTAConfig, services?: BrokerServices): Promise<IBroker> {
  const manager = services?.scriptBrokerManager ?? await getFallbackScriptBrokerManager()
  return manager.createBroker(config, { fxService: services?.fxService })
}

export async function closeFallbackScriptBrokerManager(): Promise<void> {
  const mgr = fallbackManager ?? (fallbackInitPromise ? await fallbackInitPromise.catch(() => null) : null)
  fallbackManager = null
  fallbackInitPromise = null
  if (mgr) await mgr.closeAll()
}
