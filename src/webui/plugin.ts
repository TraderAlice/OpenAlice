import { prepareProjectWorkspaces } from '../workspaces/project-workspace-setup.js'
import { WorkspaceUpdateService } from '../workspaces/workspace-update-service.js'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { createAdaptorServer, serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { rm } from 'node:fs/promises'
import { uiBundlePath } from '@/core/paths.js'
import type { Plugin, EngineContext } from '../core/types.js'
import { SessionStore } from '../core/session.js'
import { readWebSubchannels } from '../core/config.js'
import { createMediaRoutes } from './routes/media.js'
import { createChannelsRoutes, type SSEClient } from './routes/channels.js'
import { createConfigRoutes, createMarketDataRoutes } from './routes/config.js'
import { createConnectorRoutes } from './routes/connectors.js'
import { createScheduleRoutes } from './routes/schedule.js'
import { createIssuesRoutes } from './routes/issues.js'
import { createDispatchRoutes } from './routes/dispatch.js'
import { createInquiryRoutes } from './routes/inquiries.js'
import { createTradingProxyRoutes } from './routes/trading-proxy.js'
import { createTradingConfigRoutes } from './routes/trading-config.js'
import { createTradingRoutes } from './routes/routes-trading.js'
import { createSimulatorRoutes } from './routes/routes-simulator.js'
import { createBrokerPluginRoutes } from './routes/broker.js'
import { createToolsRoutes } from './routes/tools.js'
import { createAgentStatusRoutes } from './routes/agent-status.js'
import { createAgentConversationRoutes } from './routes/agent-conversations.js'
import { createAgentRuntimeLogRoutes } from './routes/agent-runtime.js'
import { createOfficeRoutes } from './routes/office.js'
import { createNewsRoutes } from './routes/news.js'
import { createNewsfeedRoutes } from './routes/newsfeed.js'
import { createMarketRoutes } from './routes/market.js'
import { createBarsRoutes } from './routes/bars.js'
import { createDatafeedRoutes } from './routes/datafeed.js'
import { createReferenceRoutes } from './routes/reference.js'
import { createInboxRoutes } from './routes/inbox.js'
import { createEntityRoutes } from './routes/entities.js'
import { createWikilinkRoutes } from './routes/wikilink.js'
import { createVersionRoutes } from './routes/version.js'
import { createAliceProjectRoutes } from './routes/alice-project.js'
import { createHarnessSurfaceRoutes } from './routes/harness-surfaces.js'
import { createAuthRoutes } from './routes/auth.js'
import { createPreferencesRoutes } from './routes/preferences.js'
import { createUpdateRoutes } from './routes/updates.js'
import { createUiLayoutRoutes } from './routes/ui-layout.js'
import { initializeWindowsWorkspaceShellPreference } from '../core/windows-workspace-shell.js'
import { createAuthMiddleware } from './middleware/auth.js'
import { mountMarketDataCompat } from '../server/market-data-compat.js'
import { buildSDKCredentials } from '../domain/market-data/credential-map.js'
import { resolveUTAUrl } from '../services/uta-supervisor/url.js'
import { createWorkspaceService, type WorkspaceService } from '../workspaces/service.js'

/** Cross-plugin hand-off for WorkspaceService. WebPlugin creates it
 *  inside `start()`; McpPlugin needs it earlier for the `/mcp/:wsId`
 *  route lookup. A small ref-box lets the late creator publish without
 *  changing either plugin's constructor signature. */
export interface WorkspaceServiceRef {
  current: WorkspaceService | null
}

export function createWorkspaceServiceRef(): WorkspaceServiceRef {
  return { current: null }
}
import type { ScriptDatafeedManager } from '../domain/market-data/datafeed/index.js'
import { createWorkspaceRoutes } from './routes/workspaces.js'
import { createAgentRuntimeRoutes } from './routes/agent-runtimes.js'
import { createHeadlessRoutes } from './routes/headless.js'
import { attachWorkspacesWS, type AttachedWS } from './workspaces-ws.js'
import { attachWorkspacesIpc, type AttachedWorkspaceIpc } from './workspaces-ipc.js'
import { attachWebIpc, type AttachedWebIpc } from './web-ipc.js'
import { registerCliRoutes } from '../server/cli.js'
import { mountLocalToolGateway } from '../server/local-tool-gateway.js'
import type { Server as HttpServer } from 'node:http'
import { proxyHarnessSurface, attachHarnessSurfaceWS, type AttachedHarnessSurfaceWS } from './harness-surface-proxy.js'

export interface WebConfig {
  /** Effective web port (env-overridden if guardian injected, else from config file). */
  port: number
  /** Effective MCP/local-tool port retained for legacy logs and config. */
  mcpPort: number
  /** Base URL used by workspace `alice*` CLI shims. */
  toolBaseUrl: string
  /** Optional MCP protocol URL. Absent when the MCP server is disabled. */
  mcpBaseUrl?: string
  /** Mount unauthenticated /cli on this web listener. Safe only on loopback. */
  localCliOnWeb?: boolean
  /** Start the TCP HTTP listener. Electron app mode sets this false. */
  listen?: boolean
  /** Optional Unix socket / named pipe for workspace CLI shims in app mode. */
  cliSocketPath?: string
  /** Internal packaged-acceptance seam; normal runtime leaves this undefined. */
  scheduleScannerIntervalMs?: number
}

export class WebPlugin implements Plugin {
  name = 'webui'
  private server: ReturnType<typeof serve> | null = null
  /** SSE clients grouped by channel ID. Default channel: 'default'. */
  private sseByChannel = new Map<string, Map<string, SSEClient>>()
  private workspaceService: WorkspaceService | null = null
  private scriptDatafeedManager: ScriptDatafeedManager | null = null
  private workspaceUpdates: WorkspaceUpdateService | null = null
  private workspacesWs: AttachedWS | null = null
  private workspacesIpc: AttachedWorkspaceIpc | null = null
  private webIpc: AttachedWebIpc | null = null
  private cliSocketServer: HttpServer | null = null
  private surfaceGatewayServer: HttpServer | null = null
  private surfaceGatewayPort: number | null = null
  private surfaceWs: AttachedHarnessSurfaceWS | null = null
  private surfaceGatewayWs: AttachedHarnessSurfaceWS | null = null

  constructor(
    private config: WebConfig,
    /** Optional cross-plugin ref that gets populated when the workspace
     *  service finishes starting. McpPlugin reads through this to find
     *  workspaces for the `/mcp/:wsId` route. Omitted in legacy callers
     *  / tests; ignored when null. */
    private workspaceServiceRef?: WorkspaceServiceRef,
  ) {}

  async start(ctx: EngineContext) {
    // ==================== Auth bootstrap ====================
    // Generate the admin token on first run; subsequent boots no-op.
    // We do this BEFORE any route mounts so the public-mode safety
    // check below has a meaningful auth-file state to read.
    const { bootstrapToken, getTokenInfo } = await import('@/services/auth/index.js')
    await bootstrapToken({
      onFirstGeneration: (token) => {
        console.log('')
        console.log('═══════════════════════════════════════════════════════════════')
        console.log('  First-run admin token (save this — won\'t be shown again):')
        console.log('')
        console.log(`      ${token}`)
        console.log('')
        console.log('  To rotate: delete data/config/auth.json and restart.')
        console.log('═══════════════════════════════════════════════════════════════')
        console.log('')
      },
    })

    // ==================== Public-mode safety net ====================
    // Refuse to start if Alice is bound to a non-localhost interface
    // without an admin token configured. Prevents the "I set
    // OPENALICE_BIND_HOST=0.0.0.0 for testing and forgot auth" footgun.
    const bindHost = (process.env['OPENALICE_BIND_HOST'] ?? '127.0.0.1').trim()
    const bindIsPublic = bindHost !== '127.0.0.1' && bindHost !== '::1' && bindHost !== 'localhost'
    if (bindIsPublic) {
      const tokenInfo = await getTokenInfo()
      if (!tokenInfo.exists && process.env['OPENALICE_DISABLE_AUTH'] !== '1') {
        throw new Error(
          `Refusing to start: OPENALICE_BIND_HOST="${bindHost}" exposes Alice ` +
          `to non-localhost callers, but no admin token has been provisioned. ` +
          `Start once with OPENALICE_BIND_HOST=127.0.0.1 to generate the token, ` +
          `then re-set the bind. Set OPENALICE_DISABLE_AUTH=1 only when you ` +
          `understand the implication (no protection at the Alice boundary).`
        )
      }
    }

    // Load sub-channel definitions
    const subChannels = await readWebSubchannels()

    // Initialize sessions for the default channel and all sub-channels
    const sessions = new Map<string, SessionStore>()

    const defaultSession = new SessionStore('web/default')
    await defaultSession.restore()
    sessions.set('default', defaultSession)

    for (const ch of subChannels) {
      const session = new SessionStore(`web/${ch.id}`)
      await session.restore()
      sessions.set(ch.id, session)
    }

    // Initialize SSE map for known channels (entries are created lazily too)
    this.sseByChannel.set('default', new Map())
    for (const ch of subChannels) {
      this.sseByChannel.set(ch.id, new Map())
    }

    // Windows-only machine preference. This returns before filesystem access
    // on macOS/Linux, so their startup and shell selection remain untouched.
    await initializeWindowsWorkspaceShellPreference()

    const app = new Hono()

    app.onError((err: Error, c: Context) => {
      if (err instanceof SyntaxError) {
        return c.json({ error: 'Invalid JSON' }, 400)
      }
      console.error('web: unhandled error:', err)
      return c.json({ error: err.message }, 500)
    })

    // Harness web surfaces use opaque host routing. Resolve them before Alice
    // auth/static routes so no OpenAlice cookie or API surface crosses into a
    // Harness-owned process.
    app.use('*', async (c, next) => {
      const target = this.workspaceService?.harnessSurfaces.resolveHost(c.req.header('host'))
      if (!target) return next()
      return proxyHarnessSurface(c.req.raw, target)
    })

    app.use('/api/*', cors())

    if (this.config.localCliOnWeb) {
      if (bindIsPublic) {
        throw new Error('Refusing to mount unauthenticated /cli on a non-loopback web listener')
      }
      // Electron/dev can reuse the loopback web listener for workspace CLI
      // shims, eliminating the old default MCP/CLI side port. Docker/public-web
      // keeps this off and uses a separate loopback-only local tool gateway.
      mountLocalToolGateway(app, {
        toolCenter: ctx.toolCenter,
        workspaceToolCenter: ctx.workspaceToolCenter,
        inboxStore: ctx.inboxStore,
        entityStore: ctx.entityStore,
        getWorkspaceService: () => this.workspaceServiceRef?.current ?? this.workspaceService,
        ...(ctx.scriptDatafeedManager ? { scriptDatafeedManager: ctx.scriptDatafeedManager } : {}),
        ...(ctx.scriptNewsfeedManager ? { scriptNewsfeedManager: ctx.scriptNewsfeedManager } : {}),
        ...(ctx.scriptBrokerManager ? { scriptBrokerManager: ctx.scriptBrokerManager } : {}),
      })
    }

    // ==================== Auth gate ====================
    //
    // The gate sits between CORS and every normal route mount. When enabled,
    // local `/cli` is mounted above this gate only on a loopback listener; all
    // public web surfaces stay below the auth middleware.
    // Public surface (/api/auth/*, /api/version, /login, static assets, /mcp) is
    // allowlisted inside the middleware itself. Localhost requests
    // bypass when no trusted proxy is configured — preserving the
    // zero-friction dev UX. The auth middleware spec tests are the
    // testable contract.
    const trustedProxies = (process.env['OPENALICE_TRUSTED_PROXIES'] ?? '')
      .split(',').map((s) => s.trim()).filter(Boolean)
    const csrfTrustedOrigins = (process.env['OPENALICE_CSRF_TRUSTED_ORIGINS'] ?? '')
      .split(',').map((s) => s.trim()).filter(Boolean)
    const authDisabled = process.env['OPENALICE_DISABLE_AUTH'] === '1'
    app.route('/api/auth', createAuthRoutes({ trustedProxies }))
    app.use('*', createAuthMiddleware({
      trustedProxies,
      csrfTrustedOrigins,
      disabled: authDisabled,
    }))

    registerCliRoutes(app, {
      toolCenter: ctx.toolCenter,
      workspaceToolCenter: ctx.workspaceToolCenter,
      inboxStore: ctx.inboxStore,
      entityStore: ctx.entityStore,
      getWorkspaceService: () => this.workspaceServiceRef?.current ?? this.workspaceService,
      ...(ctx.scriptDatafeedManager ? { scriptDatafeedManager: ctx.scriptDatafeedManager } : {}),
      ...(ctx.scriptNewsfeedManager ? { scriptNewsfeedManager: ctx.scriptNewsfeedManager } : {}),
      ...(ctx.scriptBrokerManager ? { scriptBrokerManager: ctx.scriptBrokerManager } : {}),
    }, true)

    // ==================== Mount route modules ====================
    // /api/channels remains the compatibility boundary for legacy web
    // channels; Workspace Chat uses the Workspace APIs instead.
    app.route('/api/channels', createChannelsRoutes({ sessions, sseByChannel: this.sseByChannel }))
    app.route('/api/media', createMediaRoutes())
    app.route('/api/config', createConfigRoutes({ ctx }))
    app.route('/api/connectors', createConnectorRoutes({
      getWorkspaceService: () => this.workspaceService,
    }))
    app.route('/api/preferences', createPreferencesRoutes(undefined, undefined, () => {
      void this.workspaceUpdates?.refreshAndApplyPolicy().catch((error: unknown) => {
        console.warn('[workspace updates] Could not apply changed policy:', error)
      })
    }))
    app.route('/api/ui-layout', createUiLayoutRoutes())
    app.route('/api/market-data', createMarketDataRoutes(ctx))
    app.route('/api/broker', createBrokerPluginRoutes(ctx))
    app.route('/api/trading/config', createTradingConfigRoutes(ctx))
    if (ctx.inProcessUtaManager && ctx.fxService && ctx.snapshotService) {
      const utaCtx = {
        utaManager: ctx.inProcessUtaManager,
        fxService: ctx.fxService,
        snapshotService: ctx.snapshotService,
        scriptBrokerManager: ctx.scriptBrokerManager,
        startedAt: ctx.startedAt,
        getPolicy: ctx.tradingModePolicy,
      }
      app.route('/api/trading', createTradingRoutes(utaCtx))
      app.route('/api/simulator', createSimulatorRoutes(utaCtx))
    } else {
      const utaProxy = createTradingProxyRoutes({
        utaBaseUrl: resolveUTAUrl(),
        getPolicy: ctx.tradingModePolicy,
      })
      app.route('/api/trading', utaProxy)
      app.route('/api/simulator', createTradingProxyRoutes({
        utaBaseUrl: resolveUTAUrl(),
        getPolicy: ctx.tradingModePolicy,
      }))
    }
    app.route('/api/tools', createToolsRoutes(ctx.toolCenter))
    app.route('/api/agent-status', createAgentStatusRoutes(ctx))
    app.route('/api/news', createNewsRoutes(ctx))
    app.route('/api/newsfeed', createNewsfeedRoutes(ctx))
    app.route('/api/market', createMarketRoutes(ctx))
    app.route('/api/bars', createBarsRoutes(ctx))
    app.route('/api/datafeed', createDatafeedRoutes(ctx))
    app.route('/api/reference', createReferenceRoutes(ctx))
    app.route('/api/inbox', createInboxRoutes({ inboxStore: ctx.inboxStore, resolveWorkspace: id => this.workspaceService?.resolveRuntimeWorkspace(id) ?? this.workspaceService?.registry.get(id) }))
    app.route('/api/version', createVersionRoutes())
    app.route('/api/alice-project', createAliceProjectRoutes())

    // ==================== Workspaces (launcher-style PTY) ====================
    // Self-contained subsystem ported from auto-quant-launcher. Owns its own
    // state under ~/.openalice/workspaces/ and its own /api/workspaces/pty WS.
    this.workspaceService = await createWorkspaceService({
      webPort: this.config.port,
      mcpPort: this.config.mcpPort,
      toolBaseUrl: this.config.toolBaseUrl,
      ...(this.config.cliSocketPath ? { toolSocketPath: this.config.cliSocketPath } : {}),
      mcpBaseUrl: this.config.mcpBaseUrl,
      ...(this.config.scheduleScannerIntervalMs !== undefined
        ? { scheduleScannerIntervalMs: this.config.scheduleScannerIntervalMs }
        : {}),
      inboxStore: ctx.inboxStore,
    })
    this.workspaceUpdates = new WorkspaceUpdateService(this.workspaceService)
    const defaultWorkspaceService = this.workspaceService
    const workspaceUpdates = this.workspaceUpdates
    // Kick off Workspace auto-updates immediately on backend boot (non-blocking)
    // so existing Workspaces receive Skills/template/Harness updates without waiting
    // for a browser to hit `/api/updates/activate`.
    setImmediate(() => {
      if (this.workspaceUpdates === workspaceUpdates) workspaceUpdates.start()
    })
    let updatesActivated = false
    app.route('/api/updates', createUpdateRoutes(workspaceUpdates, () => {
      if (updatesActivated) return
      updatesActivated = true
      void prepareProjectWorkspaces(defaultWorkspaceService, {
        onProgress: (workspace, error) => {
          if (error) console.warn(`[workspace setup] ${workspace}: ${error}. Retry from Quick Start or restart the Runtime.`)
          else console.log(`[workspace setup] Preparing ${workspace}…`)
        },
      }).catch((error: unknown) => console.warn('[workspace setup] Could not prepare default Workspaces:', error))
        .finally(() => {
          if (this.workspaceUpdates === workspaceUpdates) {
            workspaceUpdates.start()
            void workspaceUpdates.refreshAndApplyPolicy({ background: true }).catch(() => undefined)
          }
        })
    }))
    this.workspacesIpc = attachWorkspacesIpc(this.workspaceService)
    if (this.workspaceServiceRef) this.workspaceServiceRef.current = this.workspaceService
    if (ctx.scriptDatafeedManager) {
      this.scriptDatafeedManager = ctx.scriptDatafeedManager
      await ctx.scriptDatafeedManager.reload().catch((err: unknown) => {
        console.warn('[datafeed] Failed to load custom script datafeeds:', err)
      })
      // Periodic low-frequency background health probe (30m interval, 15s boot delay,
      // skips quota-limited API-key feeds and recently verified feeds).
      ctx.scriptDatafeedManager.startHealthMonitor()
    }
    if (ctx.scriptNewsfeedManager) {
      await ctx.scriptNewsfeedManager.reload().catch((err: unknown) => {
        console.warn('[newsfeed] Failed to load custom script newsfeeds:', err)
      })
    }
    if (ctx.scriptBrokerManager) {
      await ctx.scriptBrokerManager.reload().catch((err: unknown) => {
        console.warn('[broker] Failed to load custom broker plugins:', err)
      })
    }
    app.route('/api/workspaces', createWorkspaceRoutes(this.workspaceService))
    app.route('/api/harness-surfaces', createHarnessSurfaceRoutes(this.workspaceService.harnessSurfaces, {
      getGatewayPort: () => this.surfaceGatewayPort,
    }))
    app.route('/api/agent-runtimes', createAgentRuntimeRoutes(this.workspaceService))
    app.route('/api/headless', createHeadlessRoutes(this.workspaceService))
    app.route('/api/agent-conversations', createAgentConversationRoutes(this.workspaceService.agentConversationLog))
    app.route('/api/agent-runtime', createAgentRuntimeLogRoutes(this.workspaceService))
    app.route('/api/office', createOfficeRoutes(this.workspaceService))
    app.route('/api/schedule', createScheduleRoutes(this.workspaceService))
    app.route('/api/issues', createIssuesRoutes(this.workspaceService))
    app.route('/api/dispatch', createDispatchRoutes(this.workspaceService))
    app.route('/api/inquiries', createInquiryRoutes({
      service: this.workspaceService,
      inboxStore: ctx.inboxStore,
    }))
    // Tracked entities — read surface for the Tracked tab. Mounted here (not
    // with the other /api/* routes above) because backlink scanning needs the
    // workspace registry, which only exists once workspaceService is created.
    app.route(
      '/api/entities',
      createEntityRoutes({
        entityStore: ctx.entityStore,
        registry: this.workspaceService.registry,
        listActiveWorkspaces: () => this.workspaceService!.listActiveWorkspaces(),
      }),
    )
    // Cross-namespace [[name]] resolver — entities (global store) + issues (per-
    // workspace scan) in one lookup so the UI can navigate or disambiguate a
    // clicked wikilink. Same dep shape rationale as /api/entities above.
    app.route(
      '/api/wikilink',
      createWikilinkRoutes({ entityStore: ctx.entityStore, service: this.workspaceService }),
    )

    // ==================== Embedded market-data compatibility HTTP ====================
    // Remaining provider routes share Alice's port and auth boundary. New
    // product contracts belong to TraderHub and BarService.
    mountMarketDataCompat(app, ctx.bbEngine, {
      basePath: '/api/market-data-v1',
      // Read config lazily so UI edits to marketData.providerKeys /
      // marketData.providers take effect on the next request — no remount
      // needed. Requires the config-write route to refresh ctx.config.
      defaultCredentials: () => buildSDKCredentials(ctx.config.marketData.providerKeys),
      defaultProviders: () => ctx.config.marketData.providers,
    })

    // ==================== Serve UI (Vite build output) ====================
    // UI bundle lives in `ui/dist/` (the UI package's own dist), not
    // `dist/ui/` — see ui/vite.config.ts for why (history: UI was added
    // after engine-only era and got an awkward `../dist/ui` outDir; now
    // that UI is first-class, the output lives in its own package).
    const uiRoot = uiBundlePath()
    app.use('/*', serveStatic({ root: uiRoot }))
    app.get('*', serveStatic({ root: uiRoot, path: 'index.html' }))

    this.webIpc = attachWebIpc(app)

    if (this.config.listen === false && this.workspaceService) {
      // Electron's main UI remains app:// + IPC. Harness Studios need native
      // streaming/SSE/WS, so expose only the opaque Surface Router on a
      // separate loopback listener; Alice APIs and UI assets are not mounted.
      const gateway = new Hono()
      gateway.all('*', (c) => {
        const target = this.workspaceService?.harnessSurfaces.resolveHost(c.req.header('host'))
        return target
          ? proxyHarnessSurface(c.req.raw, target)
          : c.text('Harness surface not found', 404)
      })
      const server = createAdaptorServer({ fetch: gateway.fetch }) as HttpServer
      await new Promise<void>((resolveListen, rejectListen) => {
        server.once('error', rejectListen)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', rejectListen)
          const address = server.address()
          this.surfaceGatewayPort = typeof address === 'object' && address ? address.port : null
          resolveListen()
        })
      })
      this.surfaceGatewayServer = server
      this.surfaceGatewayWs = attachHarnessSurfaceWS(server, this.workspaceService.harnessSurfaces)
      console.log(`Harness Surface Gateway listening on 127.0.0.1:${this.surfaceGatewayPort}`)
    }

    if (this.config.cliSocketPath) {
      if (process.platform !== 'win32') await rm(this.config.cliSocketPath, { force: true })
      const server = createAdaptorServer({ fetch: (request, env) => app.fetch(request, env) }) as HttpServer
      await new Promise<void>((resolveListen, rejectListen) => {
        const onError = (err: Error) => {
          server.off('listening', onListening)
          rejectListen(err)
        }
        const onListening = () => {
          server.off('error', onError)
          resolveListen()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(this.config.cliSocketPath)
      })
      this.cliSocketServer = server
      console.log(`local tool gateway listening on ${this.config.cliSocketPath}`)
    }

    if (this.config.listen === false) {
      console.log('web plugin listening over Electron IPC')
      return
    }

    // ==================== Start server ====================
    // Default hostname is 127.0.0.1 — public-internet exposure requires
    // explicit `OPENALICE_BIND_HOST=0.0.0.0` (gated by the safety check
    // above + the auth middleware on every route).
    const hostname = (process.env['OPENALICE_BIND_HOST'] ?? '127.0.0.1').trim()
    this.server = serve({ fetch: app.fetch, port: this.config.port, hostname }, (info: { port: number }) => {
      console.log(`web plugin listening on http://${hostname}:${info.port}`)
    })

    // Attach WS upgrade handler for /api/workspaces/pty onto the same http.Server.
    if (this.workspaceService) {
      this.surfaceWs = attachHarnessSurfaceWS(this.server as HttpServer, this.workspaceService.harnessSurfaces)
      this.workspacesWs = attachWorkspacesWS(this.server as HttpServer, this.workspaceService)
    }
  }

  async stop() {
    this.scriptDatafeedManager?.stopHealthMonitor()
    this.scriptDatafeedManager = null
    this.workspaceUpdates?.stop()
    this.workspaceUpdates = null
    this.sseByChannel.clear()
    this.webIpc?.dispose()
    this.webIpc = null
    this.cliSocketServer?.close()
    this.cliSocketServer = null
    this.surfaceGatewayWs?.dispose()
    this.surfaceGatewayWs = null
    this.surfaceGatewayServer?.close()
    this.surfaceGatewayServer = null
    this.surfaceGatewayPort = null
    this.surfaceWs?.dispose()
    this.surfaceWs = null
    this.workspacesIpc?.dispose()
    this.workspacesIpc = null
    this.workspacesWs?.dispose()
    this.workspacesWs = null
    if (this.workspaceService) {
      await this.workspaceService.dispose('plugin stop')
      this.workspaceService = null
      if (this.workspaceServiceRef) this.workspaceServiceRef.current = null
    }
    this.server?.close()
  }
}
