import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { FxService } from '../../../src/domain/trading/fx-service.js'
import { createScriptBrokerManager } from '../../../src/domain/trading/plugin/index.js'
import { UTAManager } from '../../../src/domain/trading/uta-manager.js'
import { createTradingRoutes } from '../../../src/webui/routes/routes-trading.js'

function listen(server: Server): Promise<number> {
  return new Promise((resolvePort, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('test server has no TCP port'))
        return
      }
      resolvePort(address.port)
    })
  })
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolveClose) => server.close(() => resolveClose()))
}

describe('In-process UTA & IBKR plugin startup resilience', () => {
  it('makes zero broker TCP connections at boot and isolates on-demand IBKR handshake failures without affecting healthy accounts', async () => {
    const home = await mkdtemp(join(tmpdir(), 'openalice-uta-handshake-'))
    let handshakeAttempts = 0
    const fakeTws = createServer((socket) => {
      handshakeAttempts += 1
      // Accept the TCP connection, consume the API greeting, then reproduce a
      // TWS/Gateway close before serverVersion/nextValidId arrives.
      socket.once('data', () => socket.destroy())
    })
    const fakeTwsPort = await listen(fakeTws)

    const scriptBrokerManager = createScriptBrokerManager({
      filePath: join(home, 'brokers.json'),
      builtinDir: resolve(process.cwd(), 'default/brokers'),
      stageRootDir: join(home, 'uta-brokers'),
      cacheRootDir: join(home, 'cache'),
      resolveWorkspace: () => null,
    })
    await scriptBrokerManager.reload()

    const utaManager = new UTAManager({
      scriptBrokerManager,
      lazyConnect: true,
    })

    try {
      await utaManager.initUTA({
        id: 'ibkr-handshake-down',
        label: 'IBKR handshake fixture',
        presetId: 'ibkr-tws',
        enabled: true,
        guards: [],
        presetConfig: { host: '127.0.0.1', port: fakeTwsPort, clientId: 19 },
        keyless: false,
        readOnly: true,
        asVendor: false,
        editable: true,
      })
      await utaManager.initUTA({
        id: 'simulator-healthy',
        label: 'Unaffected simulator fixture',
        presetId: 'mock-simulator',
        enabled: true,
        guards: [],
        presetConfig: { cash: 100_000 },
        keyless: false,
        readOnly: true,
        asVendor: false,
        editable: true,
      })

      // Stateless boot contract: zero TCP sockets dialed at startup!
      expect(handshakeAttempts).toBe(0)

      const app = new Hono()
      app.route('/api/trading', createTradingRoutes({
        utaManager,
        fxService: new FxService(),
        scriptBrokerManager,
      }))

      // On-demand query to the broken IBKR account dials fakeTws in the isolated plugin process and fails gracefully
      const ibkrRes = await app.request('/api/trading/uta/ibkr-handshake-down/account')
      expect(ibkrRes.status).toBeGreaterThanOrEqual(400)
      expect(handshakeAttempts).toBeGreaterThanOrEqual(1)

      // Meanwhile simulator-healthy remains 100% healthy and readable
      const simRes = await app.request('/api/trading/uta/simulator-healthy/account')
      expect(simRes.status).toBe(200)
      const simAcc = (await simRes.json()) as { totalCashValue: string }
      expect(simAcc.totalCashValue).toBe('100000')
    } finally {
      await utaManager.closeAll()
      await scriptBrokerManager.closeAll()
      await closeServer(fakeTws)
      await rm(home, { recursive: true, force: true })
    }
  }, 30_000)
})
