import { newsActivityPayload } from './domain/news/activity.js'
import { publishCliEndpoint } from './server/cli-endpoint.js'
import { createMarketBarsTools } from './tool/market-bars.js'
import { createNetworkCheckTools } from './tool/network-check.js'
import { createCanvasTools, canvasWorkspaceToolFactories } from './tool/canvas-tools.js'
import {
  acquireOpenAliceRuntimeLocks,
  takeoverRequested,
  RuntimeAlreadyRunningError,
  type OpenAliceRuntimeLock,
} from '@traderalice/guardian-runtime'
// The in-process AI loop (AgentCenter, then GenerateRouter + AgentWork) is gone
// as of 0.40 — the model loop runs inside the native workspace CLIs; autonomous
// runs go through headless workspace dispatch (cron → workspace).
import { Hono } from 'hono'
import {
   loadConfig,
  readMarketDataConfig,
  writeConfigSection,
  readUTAsConfig,
  purgeEphemeralUTAs,
  type UTAConfig,
} from './core/config.js'
import { createEventLog } from './core/event-log.js'
import { printLegacyDataNotice } from './core/legacy-data-notice.js'
import { dataPath, defaultPath, userDataHome } from '@/core/paths.js'
import { resolveLauncherRoot } from '@/workspaces/config.js'
import type { Plugin, EngineContext } from './core/types.js'
import { McpPlugin } from './server/mcp.js'
import { LocalToolGatewayPlugin } from './server/local-tool-gateway.js'
import { WebPlugin } from './webui/index.js'
import { createWorkspaceServiceRef } from './webui/plugin.js'
import { createTradingRoutes } from './webui/routes/routes-trading.js'
import { createSimulatorRoutes } from './webui/routes/routes-simulator.js'
import { createUTAClient } from '@traderalice/uta-protocol'
import { UTAManagerSDK } from './services/uta-client/index.js'
import {
  UTAManager,
  createSnapshotService,
  createSnapshotScheduler,
  createScriptBrokerManager,
  type SnapshotScheduler,
} from './domain/trading/index.js'
import { FxService } from './domain/trading/fx-service.js'
import { buildKeylessDataUTAs } from './domain/trading/keyless-data-sources.js'
import {
  liteUnavailableReason,
  readonlyMutationReason,
  resolveTradingModePolicy,
  type TradingModePolicy,
} from './services/trading-mode.js'
import { createTradingTools } from './tool/trading.js'
import { SymbolIndex } from './domain/market-data/equity/index.js'
import { CommodityCatalog } from './domain/market-data/commodity/index.js'
import { createEquityTools } from './tool/equity.js'
import { createEtfTools } from './tool/etf.js'
import { withHubCalendars } from './domain/market-data/hub-data.js'
import { getSDKExecutor, buildRouteMap, SDKEquityClient, SDKCryptoClient, SDKCurrencyClient, SDKEtfClient, SDKIndexClient, SDKDerivativesClient, SDKCommodityClient, SDKEconomyClient } from './domain/market-data/client/typebb/index.js'
import type { EquityClientLike, CryptoClientLike, CurrencyClientLike, EtfClientLike, IndexClientLike, DerivativesClientLike, CommodityClientLike, EconomyClientLike } from './domain/market-data/client/types.js'
import { buildSDKCredentials } from './domain/market-data/credential-map.js'
import { createMarketSearchTools } from './tool/market.js'
import { createVendorTools } from './tool/market-vendors.js'
import { createQuantTools } from './tool/quant.js'
import { createSnapshotTools } from './tool/snapshot.js'
import { createSimulateTools } from './tool/simulate.js'
import { buildDefaultDatafeedRegistry, createBarService } from './domain/market-data/bars/index.js'
import { createScriptDatafeedManager, type ScriptDatafeedManager } from './domain/market-data/datafeed/index.js'
import { createReferenceData } from './domain/market-data/reference/service.js'
import { createSectorRotationTools } from './tool/sector-rotation.js'
import { createReferenceBoardTools } from './tool/reference-board.js'
import { createDerivativesTools } from './tool/derivatives.js'
import { createIndexTools } from './tool/indices.js'
import { createEconomyTools } from './tool/economy.js'
import { SessionStore } from './core/session.js'
import { createInboxStore } from './core/inbox-store.js'
import { startInboxConnectorBridge } from './services/connector-client/index.js'
import { startConnectorActionBridge } from './services/connector-client/action-bridge.js'
import { createWorkspaceConversationControl } from './workspaces/conversation-control.js'
import { runInternalBootstrapRole } from './workspaces/bootstrap-runtime.js'
import { startTelegramDeskInboundPoll, telegramDeskHasRunningWork } from './workspaces/issues/telegram-desk-chat.js'
import { ToolCenter } from './core/tool-center.js'
import { WorkspaceToolCenter } from './core/workspace-tool-center.js'
import { inboxPushFactory } from './tool/inbox-push.js'
import { inboxReadFactory } from './tool/inbox-read.js'
import { workspacePathFactory } from './tool/workspace-path.js'
import { workspaceSessionsFactory } from './tool/workspace-sessions.js'
import { workspaceListFactory } from './tool/workspace-list.js'
import { workspaceTemplateUpgradeFactory, aliceHarnessUpgradeFactory } from './tool/workspace-template-upgrade.js'
import { createEntityStore } from './core/entity-store.js'
import { entityUpsertFactory } from './tool/entity-upsert.js'
import { entitySearchFactory } from './tool/entity-search.js'
import { issueToolFactories } from './tool/issue-tools.js'
import { sessionSignatureFactory } from './tool/session-signature.js'
import { sessionRenameFactory } from './tool/session-rename.js'
import { sessionToolFactories } from './tool/session-tools.js'
import { headlessToolFactories } from './tool/headless-tools.js'
import { workspaceRuntimeToolFactories } from './tool/workspace-runtime-tools.js'
import { datafeedToolFactories } from './tool/datafeed-tools.js'
import { newsfeedWorkspaceToolFactories } from './tool/newsfeed-tools.js'
import { brokerWorkspaceToolFactories } from './tool/broker-tools.js'
import { provenanceShowFactory } from './tool/provenance-show.js'
import { conversationToolFactories } from './tool/conversation.js'
import { artifactConversationToolFactories } from './tool/conversation-artifacts.js'
import { orchestrationToolFactories } from './tool/orchestration-tools.js'
import { createToolCallLog } from './core/tool-call-log.js'
import {
  NewsCollectorStore,
  ProjectWatchlistStore,
  createScriptNewsfeedManager,
  type NewsRecord,
} from './domain/news/index.js'
import { createNewsArchiveTools } from './tool/news.js'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
let runtimeLock: OpenAliceRuntimeLock | null = null

async function releaseRuntimeLock(): Promise<void> {
  const current = runtimeLock
  runtimeLock = null
  await current?.release()
}

async function main() {
  // Before migrations create the new config dir: if this checkout carries a
  // pre-global-root data/ store, tell the user how to adopt it (covers bare
  // `pnpm start`; guardian children get OPENALICE_HOME so this stays quiet).
  printLegacyDataNotice('[alice]')

  const config = await loadConfig()

  const toolCallLog = await createToolCallLog()

  // ==================== Tool Center (created early — UTAManager needs it) ====================

  const toolCenter = new ToolCenter()

  // ==================== Workspace Tool Center (factories — instantiated per wsId at MCP request time) ====================

  const workspaceToolCenter = new WorkspaceToolCenter()
  workspaceToolCenter.register(inboxPushFactory)
  workspaceToolCenter.register(inboxReadFactory)
  workspaceToolCenter.register(workspacePathFactory)
  workspaceToolCenter.register(workspaceSessionsFactory)
  workspaceToolCenter.register(workspaceListFactory)
  workspaceToolCenter.register(workspaceTemplateUpgradeFactory)
  workspaceToolCenter.register(aliceHarnessUpgradeFactory)
  workspaceToolCenter.register(entityUpsertFactory)
  workspaceToolCenter.register(entitySearchFactory)
  for (const f of issueToolFactories) workspaceToolCenter.register(f)
  workspaceToolCenter.register(sessionSignatureFactory)
  workspaceToolCenter.register(sessionRenameFactory)
  workspaceToolCenter.register(provenanceShowFactory)
  for (const f of sessionToolFactories) workspaceToolCenter.register(f)
  for (const f of headlessToolFactories) workspaceToolCenter.register(f)
  for (const f of workspaceRuntimeToolFactories) workspaceToolCenter.register(f)
  for (const f of datafeedToolFactories) workspaceToolCenter.register(f)
  for (const f of newsfeedWorkspaceToolFactories) workspaceToolCenter.register(f)
  for (const f of brokerWorkspaceToolFactories) workspaceToolCenter.register(f)
  for (const f of conversationToolFactories) workspaceToolCenter.register(f)
  for (const f of artifactConversationToolFactories) workspaceToolCenter.register(f)
  for (const f of orchestrationToolFactories) workspaceToolCenter.register(f)
  for (const f of canvasWorkspaceToolFactories) workspaceToolCenter.register(f)

  // ==================== In-Process UTA & Broker Plugins (Zero Boot Network Calls) ====================

  const startedAt = new Date().toISOString()
  const workspaceServiceRef = createWorkspaceServiceRef()

  const scriptBrokerManager = createScriptBrokerManager({
    filePath: dataPath('brokers.json'),
    builtinDir: defaultPath('brokers'),
    stageRootDir: dataPath('uta-brokers'),
    cacheRootDir: dataPath('cache', 'uta-brokers'),
    resolveWorkspace: (id) => {
      const svc = workspaceServiceRef.current
      const meta = svc?.resolveRuntimeWorkspace?.(id) ?? svc?.registry.get(id)
      return meta ? { id: meta.id, dir: meta.dir, tag: meta.tag } : null
    },
  })
  await scriptBrokerManager.reload().catch((err: unknown) => {
    console.warn('[broker] Failed to initialize broker plugins:', err)
  })

  const initialTradingMode = await resolveTradingModePolicy(config)
  const currentTradingModePolicy = (): TradingModePolicy => {
    const envLockedMode = initialTradingMode.source === 'env' ? initialTradingMode.mode : null
    if (envLockedMode) return { ...initialTradingMode, mode: envLockedMode, source: 'env', envLocked: true }
    return {
      ...initialTradingMode,
      mode: config.trading.mode ?? initialTradingMode.mode,
      source: config.trading.mode ? 'config' : initialTradingMode.source,
      envLocked: false,
      hasUTAConfig: inProcessUtaManager.size > 0 || initialTradingMode.hasUTAConfig,
    }
  }

  const tradingEventLog = await createEventLog()
  const inProcessUtaManager = new UTAManager({
    eventLog: tradingEventLog,
    toolCenter,
    scriptBrokerManager,
    lazyConnect: true,
  })

  // ==================== News Collector Store ====================

  const newsStore = new NewsCollectorStore({
    maxInMemory: config.news.maxInMemory,
    retentionDays: config.news.retentionDays,
  })
  await newsStore.init()

  const watchlistStore = new ProjectWatchlistStore(dataPath('watchlist.json'))
  await watchlistStore.load()

  // ==================== Embedded Provider Clients ====================

  const { providers } = config.marketData

  let equityClient: EquityClientLike
  let cryptoClient: CryptoClientLike
  let currencyClient: CurrencyClientLike
  let commodityClient: CommodityClientLike
  let etfClient: EtfClientLike
  let indexClient: IndexClientLike
  let derivativesClient: DerivativesClientLike
  let economyClient: EconomyClientLike

  {
    const executor = getSDKExecutor()
    const routeMap = buildRouteMap()
    const credentials = buildSDKCredentials(config.marketData.providerKeys, config.marketData.hub)
    equityClient = new SDKEquityClient(executor, 'equity', providers.equity, credentials, routeMap)
    cryptoClient = new SDKCryptoClient(executor, 'crypto', providers.crypto, credentials, routeMap)
    currencyClient = new SDKCurrencyClient(executor, 'currency', providers.currency, credentials, routeMap)
    commodityClient = new SDKCommodityClient(executor, 'commodity', providers.commodity, credentials, routeMap)
    etfClient = new SDKEtfClient(executor, 'etf', providers.equity, credentials, routeMap)
    indexClient = new SDKIndexClient(executor, 'index', providers.equity, credentials, routeMap)
    derivativesClient = new SDKDerivativesClient(executor, 'derivatives', providers.equity, credentials, routeMap)
    economyClient = new SDKEconomyClient(executor, 'economy', 'federal_reserve', credentials, routeMap)
  }

  // ==================== Equity Symbol Index ====================

  const symbolIndex = new SymbolIndex()
  await symbolIndex.load(equityClient)

  const commodityCatalog = new CommodityCatalog()
  commodityCatalog.load()

  // Default equity vendor + user-opted incremental vendors (eastmoney, …),
  // de-duped, fanned out in searchBars; yfinance stays the always-on default.
  // Resolved PER search (not a boot snapshot) so a vendor the agent enables at
  // runtime via setMarketVendor — written to market-data.json, which the
  // resolver re-reads per request — is live on the next search, no restart.
  const getEquityVendors = async () => {
    const md = await readMarketDataConfig()
    return [...new Set([md.providers.equity, ...md.extraVendors])]
  }

  const fxService = new FxService(currencyClient, undefined, config.marketData.hub)
  inProcessUtaManager.setFxService(fxService)

  const snapshotService = createSnapshotService({ utaManager: inProcessUtaManager, eventLog: tradingEventLog })
  inProcessUtaManager.setSnapshotHooks({
    onPostPush: (id) => { snapshotService.takeSnapshot(id, 'post-push') },
    onPostReject: (id) => { snapshotService.takeSnapshot(id, 'post-reject') },
  })

  let stopped = false

  const readDesiredEnabledUTAs = async (): Promise<UTAConfig[]> => {
    const survivors = await purgeEphemeralUTAs(await readUTAsConfig())
    const userIds = new Set(survivors.map((u) => u.id))
    const dataUTAs: UTAConfig[] = buildKeylessDataUTAs(config.trading.keylessDataSources, userIds)
    return [...dataUTAs, ...survivors].filter((a) => a.enabled !== false)
  }

  const autoHealConfiguredBrokerPlugins = async (desiredSnapshot: UTAConfig[]): Promise<void> => {
    try {
      const { installed, failed } = await scriptBrokerManager.ensurePluginsInstalledForPresets(
        desiredSnapshot.map((u) => u.presetId),
      )
      if (stopped) return

      if (failed.length > 0) {
        const summary = failed.map((f) => `${f.pluginId}: ${f.error}`).join('; ')
        console.warn(`[broker] startup plugin auto-install failed (${summary})`)
        await tradingEventLog.append('plugin.auto_heal_failed', { failed }).catch(() => {})
      }

      if (installed.length === 0 || currentTradingModePolicy().mode === 'lite') {
        return
      }

      const installedSet = new Set(installed)
      const currentEnabled = await readDesiredEnabledUTAs()
      if (stopped) return

      const refreshedAccountIds: string[] = []
      for (const acc of currentEnabled) {
        if (stopped) return
        let pluginId: string
        try {
          pluginId = scriptBrokerManager.resolvePreset(acc.presetId).pluginId
        } catch {
          continue
        }
        if (!installedSet.has(pluginId)) continue
        try {
          await inProcessUtaManager.upsertUTAFromConfig(acc)
          refreshedAccountIds.push(acc.id)
        } catch (err) {
          console.warn(
            `[uta] failed to refresh "${acc.id}" after plugin auto-install: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
      }

      inProcessUtaManager.registerCcxtToolsIfNeeded()
      console.log(
        `[broker] auto-installed plugin dependencies (${installed.join(', ')}); refreshed ${refreshedAccountIds.length} UTA account(s)`,
      )
      await tradingEventLog
        .append('plugin.auto_heal', { installed, refreshedAccountIds })
        .catch(() => {})
    } catch (err) {
      if (!stopped) {
        console.warn(
          `[broker] unexpected error during startup plugin auto-heal: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }
  }

  const syncConfiguredUTAs = async (): Promise<void> => {
    const desired = await readDesiredEnabledUTAs()
    const desiredIds = new Set(desired.map((a) => a.id))
    for (const existing of inProcessUtaManager.listUTAs()) {
      if (!desiredIds.has(existing.id)) {
        await inProcessUtaManager.removeUTA(existing.id)
      }
    }
    for (const accCfg of desired) {
      if (!inProcessUtaManager.has(accCfg.id)) {
        try {
          await inProcessUtaManager.initUTA(accCfg)
        } catch (err) {
          console.warn(`[uta] failed to register "${accCfg.id}": ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
    inProcessUtaManager.registerCcxtToolsIfNeeded()

    if (
      currentTradingModePolicy().mode !== 'lite' &&
      process.env['VITEST'] !== 'true' &&
      process.env['OPENALICE_DISABLE_AUTO_PLUGIN_INSTALL'] !== '1' &&
      desired.length > 0
    ) {
      void autoHealConfiguredBrokerPlugins(desired)
    }
  }
  await syncConfiguredUTAs()

  let snapshotScheduler: SnapshotScheduler | null = null
  const refreshSnapshotScheduler = async (): Promise<void> => {
    snapshotScheduler?.stop()
    snapshotScheduler = null
    const enabled = config.snapshot.enabled && currentTradingModePolicy().mode !== 'lite'
    snapshotScheduler = createSnapshotScheduler({
      snapshotService,
      config: { enabled, every: config.snapshot.every },
    })
    await snapshotScheduler.start()
  }
  await refreshSnapshotScheduler()

  const reconfigureTradingRuntime = async (): Promise<void> => {
    await syncConfiguredUTAs()
    await refreshSnapshotScheduler()
  }

  const inProcessUtaApp = new Hono()
  const inProcessUtaCtx = {
    utaManager: inProcessUtaManager,
    fxService,
    snapshotService,
    scriptBrokerManager,
    startedAt,
    getPolicy: currentTradingModePolicy,
  }
  inProcessUtaApp.route('/api/trading', createTradingRoutes(inProcessUtaCtx))
  inProcessUtaApp.route('/api/simulator', createSimulatorRoutes(inProcessUtaCtx))

  const utaClient = createUTAClient({
    baseUrl: 'http://uta.in-process',
    fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(inProcessUtaApp.fetch(new Request(input, init)))) as typeof globalThis.fetch,
  })
  const utaManager = new UTAManagerSDK({
    client: utaClient,
    inProcessManager: inProcessUtaManager,
    unavailableReason: () => liteUnavailableReason(currentTradingModePolicy()),
    readonlyMutationReason: () => readonlyMutationReason(currentTradingModePolicy()),
  })

  const marketSearch = { symbolIndex, equityVendors: getEquityVendors, equityClient, cryptoClient, currencyClient, commodityCatalog }

  // TradingView-native Datafeed registry + unified official/Workspace script manager +
  // backwards-compatible BarService facade.
  let scriptDatafeedManager!: ScriptDatafeedManager
  const datafeedRegistry = buildDefaultDatafeedRegistry({
    utaManager,
    vendorProviders: config.marketData.providers,
    bindingSearch: (query) => scriptDatafeedManager?.searchBindings(query) ?? [],
  })
  scriptDatafeedManager = createScriptDatafeedManager({
    filePath: dataPath('datafeeds.json'),
    builtinDir: defaultPath('datafeeds'),
    datafeedRegistry,
    getExtraVendors: () => config.marketData.extraVendors,
    getFmpApiKey: () => config.marketData.providerKeys.fmp,
    resolveWorkspace: (id) => {
      const svc = workspaceServiceRef.current
      const meta = svc?.resolveRuntimeWorkspace?.(id) ?? svc?.registry.get(id)
      return meta ? { id: meta.id, dir: meta.dir, tag: meta.tag } : null
    },
  })
  // Register official scripts immediately at boot (Workspace scripts finish
  // resolving once WebPlugin initializes WorkspaceService and calls reload() again).
  await scriptDatafeedManager.reload().catch((err: unknown) => {
    console.warn('[datafeed] Failed to initialize script datafeeds:', err)
  })
  const barService = createBarService({
    utaManager,
    vendorProviders: config.marketData.providers,
    datafeedRegistry,
    resolveBinding: (assetClass, symbol) => {
      const resolved = scriptDatafeedManager.resolveBinding(assetClass, symbol)
      return resolved ? { sourceId: resolved.binding.sourceId, nativeSymbol: resolved.binding.nativeSymbol } : null
    },
  })

  // Hub-first calendars: tools, CLI and boards all inherit through the
  // client seam. No-op when the hub is disabled.
  equityClient = withHubCalendars(equityClient, config.marketData.hub)

  // Reference-data contract — board-shaped low-frequency data (movers, macro,
  // calendar, …). Alice's own standard; the future hosted-hub seam.
  const reference = createReferenceData({
    equityClient,
    economyClient,
    derivativesClient,
    indexClient,
    equityProvider: config.marketData.providers.equity,
    hub: config.marketData.hub,
  })

  // ==================== Tool Registration ====================

  // One unified set of trading tools — routes via `source` parameter at runtime.
  // The getter reads `config.agent.allowAiTrading` live (config is mutated in
  // place on Settings writes), so toggling AI trading takes effect without a
  // restart.
  toolCenter.register(
    createTradingTools(utaManager, () => config.agent.allowAiTrading),
    'trading',
  )

  toolCenter.register(createMarketSearchTools(marketSearch), 'market-search')
  toolCenter.register(createVendorTools(getSDKExecutor()), 'market-vendors')
  toolCenter.register(createReferenceBoardTools(reference), 'market-board')
  toolCenter.register(createEquityTools(equityClient), 'equity')
  let newsActivitySink: ((record: NewsRecord) => Promise<void>) | null = null
  const scriptNewsfeedManager = createScriptNewsfeedManager({
    filePath: dataPath('newsfeeds.json'),
    builtinDir: defaultPath('newsfeeds'),
    newsStore,
    getFmpApiKey: () => config.marketData.providerKeys.fmp,
    getWatchlist: () => watchlistStore.getEntries(),
    getNewsConfig: () => config.news,
    persistNewsConfig: async (next) => {
      await writeConfigSection('news', next)
      config.news = next
    },
    resolveWorkspace: (id) => {
      const svc = workspaceServiceRef.current
      const meta = svc?.resolveRuntimeWorkspace?.(id) ?? svc?.registry.get(id)
      return meta ? { id: meta.id, dir: meta.dir, tag: meta.tag } : null
    },
    onIngested: async (record) => {
      await newsActivitySink?.(record)
    },
  })
  await scriptNewsfeedManager.reload().catch((err: unknown) => {
    console.warn('[newsfeed] Failed to initialize script newsfeeds:', err)
  })

  if (etfClient) {
    toolCenter.register(createEtfTools(etfClient), 'etf')
  }
  toolCenter.register(createNewsArchiveTools(newsStore, scriptNewsfeedManager), 'rss')
  // v1 calculateIndicator (createAnalysisTools) is retired from the tool surface
  // — calculateQuant (v2, barId-keyed) supersedes it and the two descriptions
  // confused the model / bloated context. The code remains for now.
  toolCenter.register(createMarketBarsTools({ barService }), 'market-bars')
  toolCenter.register(createQuantTools({ barService }), 'quant')
  toolCenter.register(createSnapshotTools(barService), 'snapshot')
  toolCenter.register(createSimulateTools(barService), 'simulate')
  toolCenter.register(createSectorRotationTools(equityClient, config.marketData.hub), 'sector-rotation')
  if (derivativesClient) {
    toolCenter.register(createDerivativesTools(derivativesClient), 'derivatives')
  }
  if (indexClient) {
    toolCenter.register(createIndexTools(indexClient), 'indices')
  }
  toolCenter.register(createEconomyTools(economyClient, commodityClient), 'economy')
  toolCenter.register(
    createNetworkCheckTools({
      utaUrl: 'in-process',
      utaDisabled: () => currentTradingModePolicy().mode === 'lite',
      hub: config.marketData.hub,
    }),
    'network',
  )
  toolCenter.register(createCanvasTools(), 'canvas')

  console.log(`tool-center: ${toolCenter.list().length} tools registered`)

  // ==================== Inbox store ====================

  const inboxStore = createInboxStore()

  // ==================== Entity store (durable cross-workspace tracked-index) ====================

  const entityStore = createEntityStore()

  // ==================== Cron Listener ====================

  // workspaceServiceRef was initialized above so scriptDatafeedManager, cron
  // listener, and McpPlugin all share the same box WebPlugin fills on start.
  startInboxConnectorBridge(inboxStore, () => workspaceServiceRef.current)
  startConnectorActionBridge(inboxStore, () => workspaceServiceRef.current, {
    utaManager,
    tradingModePolicy: currentTradingModePolicy,
  })
  startTelegramDeskInboundPoll({
    listWorkspaces: () => workspaceServiceRef.current?.listActiveWorkspacesSync() ?? [],
    getWorkspace: (id) => workspaceServiceRef.current?.registry.get(id),
    provenanceStore: () => workspaceServiceRef.current?.provenanceStore,
    conversation: () => {
      const service = workspaceServiceRef.current
      return service ? createWorkspaceConversationControl(service) : undefined
    },
    deskGenerating: (desk) => {
      const service = workspaceServiceRef.current
      if (!service) return false
      return telegramDeskHasRunningWork(service.headlessTasks.list({ status: 'running' }), desk)
    },
  })

  // Snapshot scheduler lives in UTA after Step 6 — Alice no longer
  // drives the periodic equity-curve writes. The UTA service starts
  // its own scheduler at boot.

  // ==================== News Collector ====================
  // Managed dynamically by `scriptNewsfeedManager` (official scripts + Workspace scrapers + RSS).

  // ==================== Plugins ====================

  // Core plugins — always-on, not toggleable at runtime
  const corePlugins: Plugin[] = []

  // workspaceServiceRef is created earlier (Cron Listener section) so cron
  // dispatch shares the same box the WebPlugin fills on start.

  const envMcpEnabled = process.env['OPENALICE_MCP_ENABLED']
  const mcpEnabled = envMcpEnabled === '1'
    || ((envMcpEnabled === undefined || envMcpEnabled === '') && config.mcp.enabled === true)
  const localCliOnWeb = process.env['OPENALICE_LOCAL_CLI_ON_WEB'] === '1'
  const webTransport = process.env['OPENALICE_WEB_TRANSPORT'] === 'ipc' ? 'ipc' : 'http'
  const toolBaseUrl = process.env['OPENALICE_TOOL_BASE_URL']
    ?? (localCliOnWeb
      ? `http://127.0.0.1:${config.ports.web}/cli`
      : `http://127.0.0.1:${config.mcp.port}/cli`)
  const mcpBaseUrl = mcpEnabled ? `http://127.0.0.1:${config.mcp.port}/mcp` : undefined

  // MCP is optional. The workspace CLI gateway is the default local tool path;
  // when it cannot safely ride the loopback web listener, keep it on a
  // loopback-only side listener.
  if (mcpEnabled && config.mcp.port) {
    corePlugins.push(new McpPlugin(
      toolCenter,
      config.mcp.port,
      workspaceToolCenter,
      inboxStore,
      entityStore,
      () => workspaceServiceRef.current,
    ))
  } else if (!localCliOnWeb && config.mcp.port) {
    corePlugins.push(new LocalToolGatewayPlugin(config.mcp.port, {
      toolCenter,
      workspaceToolCenter,
      inboxStore,
      entityStore,
      getWorkspaceService: () => workspaceServiceRef.current,
      scriptDatafeedManager,
      scriptNewsfeedManager,
      scriptBrokerManager,
    }))
  }

  // Web UI is always active (no enabled flag)
  if (config.ports.web) {
    corePlugins.push(new WebPlugin(
      {
        port: config.ports.web,
        mcpPort: config.mcp.port,
        toolBaseUrl,
        ...(mcpBaseUrl ? { mcpBaseUrl } : {}),
        localCliOnWeb,
        listen: webTransport !== 'ipc',
        ...(process.env['OPENALICE_TOOL_SOCKET'] ? { cliSocketPath: process.env['OPENALICE_TOOL_SOCKET'] } : {}),
        // The packaged Workspace acceptance exercises the real scanner without
        // adding a minute to every host in the package matrix. This flag is
        // owned by the smoke launcher and never changes normal cadence.
        ...(process.env['OPENALICE_ELECTRON_SMOKE_WORKSPACE_ACCEPTANCE'] === '1'
          ? { scheduleScannerIntervalMs: 100 }
          : {}),
      },
      workspaceServiceRef,
    ))
  }

  // Optional in-process plugins — none today. External IM connections live in
  // the independently supervised Connector Service, never in Alice.
  const optionalPlugins = new Map<string, Plugin>()

  // ==================== Engine Context ====================

  const ctx: EngineContext = {
    config, inboxStore, entityStore, toolCallLog, toolCenter,
    workspaceToolCenter,
    bbEngine: getSDKExecutor(),
    marketSearch,
    equityClient,
    datafeedRegistry,
    scriptDatafeedManager,
    barService,
    reference,
    utaManager,
    inProcessUtaManager,
    fxService,
    snapshotService,
    scriptBrokerManager,
    reconfigureTradingRuntime,
    startedAt,
    tradingModePolicy: currentTradingModePolicy,
    newsProvider: newsStore,
    scriptNewsfeedManager,
    watchlistStore,
  }

  for (const plugin of [...corePlugins, ...optionalPlugins.values()]) {
    await plugin.start(ctx)
    console.log(`plugin started: ${plugin.name}`)
  }

  const removeCliEndpoint = await publishCliEndpoint(toolBaseUrl, process.env['OPENALICE_TOOL_SOCKET'])

  // Optional products actively install their own journal producer after the
  // shared Workspace service is ready. NanoAlice can omit News entirely; the
  // journal core never imports or starts the collector.
  const newsActivity = workspaceServiceRef.current?.activityJournal.registerFamily({
    family: 'news',
    types: ['news.ingested'] as const,
  })
  if (newsActivity) {
    newsActivitySink = async (record) => {
      await newsActivity.record('news.ingested', newsActivityPayload(record))
    }
  }
  scriptNewsfeedManager.start()
  {
    const cat = scriptNewsfeedManager.getUnifiedCatalog()
    const activeScripts = cat.sources.filter((s) => s.active).length
    const activeRss = cat.rssFeeds.filter((f) => f.active).length
    console.log(
      `newsfeed: started (enabled=${cat.enabled}, ${activeScripts}/${cat.sources.length} script scrapers active, ${activeRss}/${cat.rssFeeds.length} RSS feeds active)`,
    )
  }

  console.log('engine: started')

  // ==================== Shutdown ====================

  const shutdown = async () => {
    stopped = true
    snapshotScheduler?.stop()
    await removeCliEndpoint()
    await scriptNewsfeedManager.stop()
    await inProcessUtaManager.closeAll().catch(() => {})
    await scriptBrokerManager.closeAll().catch(() => {})
    await tradingEventLog.close().catch(() => {})
    for (const plugin of [...corePlugins, ...optionalPlugins.values()]) {
      await plugin.stop()
    }
    await newsStore.close()
    await toolCallLog.close()
    await releaseRuntimeLock()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  // ==================== Tick Loop ====================

  while (!stopped) {
    await sleep(config.engine.interval)
  }
}

export async function startAliceRuntime(): Promise<void> {
  const guardianPid = positiveInteger(process.env['OPENALICE_GUARDIAN_PID'])
  const guardianStartedAt = positiveInteger(process.env['OPENALICE_GUARDIAN_STARTED_AT'])
  runtimeLock = await acquireOpenAliceRuntimeLocks({
    userDataHome,
    launcherRoot: resolveLauncherRoot(),
    launcher: process.env['OPENALICE_LAUNCHER'] ?? 'standalone',
    takeover: takeoverRequested(),
    ...(guardianPid ? { guardianPid } : {}),
    ...(guardianStartedAt ? { guardianStartedAt } : {}),
    onOwnershipLost: (err) => {
      console.error('fatal: OpenAlice runtime ownership lost:', err)
      try { process.kill(process.pid, 'SIGTERM') } catch { process.exit(1) }
    },
  })
  try {
    await main()
  } catch (err) {
    await releaseRuntimeLock().catch((releaseErr) => {
      console.error('runtime lock release failed after startup error:', releaseErr)
    })
    throw err
  }
}

function positiveInteger(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : undefined
}

export async function runAliceEntrypoint(): Promise<void> {
  if (await runInternalBootstrapRole()) return
  await startAliceRuntime()
}

if (!(globalThis as { __OPENALICE_INTERNAL_ROLE_DISPATCH__?: boolean }).__OPENALICE_INTERNAL_ROLE_DISPATCH__) {
  runAliceEntrypoint().catch((err) => {
    console.error('fatal:', err)
    process.exit(err instanceof RuntimeAlreadyRunningError ? err.exitCode : 1)
  })
}
