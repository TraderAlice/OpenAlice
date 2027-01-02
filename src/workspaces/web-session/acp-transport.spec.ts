import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'

import { WebSessionHost } from '../web-session-host.js'
import { buildAcpMcpServers } from './acp-transport.js'

type Json = Record<string, unknown>

class FakeAcpPeer extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly pid = 9001
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  readonly received: Json[] = []

  constructor(private readonly supportsHttpMcp: boolean, private readonly supportsSetModel = true) {
    super()
    queueMicrotask(() => this.emit('spawn'))
    let buf = ''
    this.stdin.setEncoding('utf8')
    this.stdin.on('data', (chunk: string) => {
      buf += chunk
      let idx: number
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        const frame = JSON.parse(line) as Json
        this.received.push(frame)
        this.handle(frame)
      }
    })
  }

  private send(frame: Json) {
    this.stdout.write(`${JSON.stringify(frame)}\n`)
  }

  private handle(frame: Json) {
    const id = frame['id']
    const method = frame['method']
    if (method === 'initialize') {
      this.send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { http: this.supportsHttpMcp },
          },
        },
      })
      return
    }
    if (method === 'session/new') {
      this.send({ jsonrpc: '2.0', id, result: { sessionId: 'acp-new-1' } })
      return
    }
    if (method === 'session/load') {
      this.send({ jsonrpc: '2.0', id, result: {} })
      return
    }
    if (method === 'session/set_model') {
      if (this.supportsSetModel) {
        this.send({ jsonrpc: '2.0', id, result: {} })
      } else {
        this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
      }
      return
    }
  }

  kill(): boolean {
    this.exitCode = 0
    this.emit('exit', 0, null)
    return true
  }
}

const mockLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: () => mockLogger,
} as never

describe('AcpTransport in-memory MCP injection & model forwarding', () => {
  it('builds HTTP mcpServers when agent advertises mcpCapabilities.http === true', () => {
    const servers = buildAcpMcpServers({
      env: {
        OPENALICE_MCP_URL: 'http://127.0.0.1:47332/mcp',
        AQ_WS_ID: 'ws-alpha',
      },
      wsId: 'ws-alpha',
      supportsHttp: true,
    })
    expect(servers).toEqual([
      { type: 'http', name: 'openalice', url: 'http://127.0.0.1:47332/mcp', headers: [] },
      { type: 'http', name: 'openalice-workspace', url: 'http://127.0.0.1:47332/mcp/ws-alpha', headers: [] },
    ])
  })

  it('falls back to openalice-mcp-stdio.mjs stdio relay when mcpCapabilities.http is false', () => {
    const servers = buildAcpMcpServers({
      env: {
        OPENALICE_MCP_URL: 'http://127.0.0.1:47332/mcp',
        AQ_WS_ID: 'ws-alpha',
      },
      wsId: 'ws-alpha',
      supportsHttp: false,
    })
    expect(servers).toHaveLength(2)
    expect(servers[0]).toMatchObject({
      name: 'openalice',
      args: [expect.stringMatching(/openalice-mcp-stdio\.mjs$/), 'http://127.0.0.1:47332/mcp'],
      env: [],
    })
    expect(servers[1]).toMatchObject({
      name: 'openalice-workspace',
      args: [expect.stringMatching(/openalice-mcp-stdio\.mjs$/), 'http://127.0.0.1:47332/mcp/ws-alpha'],
      env: [],
    })
  })

  it('injects HTTP mcpServers into session/new and forwards model via session/set_model', async () => {
    const peer = new FakeAcpPeer(true)
    const host = new WebSessionHost(mockLogger, {}, () => peer as never)
    const snap = await host.start({
      recordId: 'rec-1',
      wsId: 'ws-alpha',
      resumeId: 'res-1',
      agent: 'claude',
      wire: 'acp',
      command: ['claude-acp'],
      cwd: '/tmp/ws',
      env: { OPENALICE_MCP_URL: 'http://127.0.0.1:47332/mcp', AQ_WS_ID: 'ws-alpha' },
      model: 'claude-sonnet-4-5',
    })
    expect(snap.nativeSessionId).toBe('acp-new-1')

    const sessionNew = peer.received.find((f) => f['method'] === 'session/new')
    expect(sessionNew?.['params']).toMatchObject({
      cwd: '/tmp/ws',
      mcpServers: [
        { type: 'http', name: 'openalice', url: 'http://127.0.0.1:47332/mcp', headers: [] },
        { type: 'http', name: 'openalice-workspace', url: 'http://127.0.0.1:47332/mcp/ws-alpha', headers: [] },
      ],
    })

    const setModel = peer.received.find((f) => f['method'] === 'session/set_model')
    expect(setModel?.['params']).toEqual({ sessionId: 'acp-new-1', modelId: 'claude-sonnet-4-5' })
    await host.stopAll()
  })

  it('injects stdio relay mcpServers into session/load when peer lacks HTTP MCP and tolerates unsupported session/set_model', async () => {
    const peer = new FakeAcpPeer(false, false)
    const host = new WebSessionHost(mockLogger, {}, () => peer as never)
    const snap = await host.start({
      recordId: 'rec-2',
      wsId: 'ws-beta',
      resumeId: 'res-2',
      agent: 'opencode',
      wire: 'acp',
      nativeSessionId: 'existing-sess-9',
      command: ['opencode', 'acp'],
      cwd: '/tmp/ws-beta',
      env: { OPENALICE_MCP_URL: 'http://127.0.0.1:47332/mcp', AQ_WS_ID: 'ws-beta' },
      model: 'openai/gpt-5.4',
    })
    expect(snap.nativeSessionId).toBe('existing-sess-9')
    const sessionLoad = peer.received.find((f) => f['method'] === 'session/load')
    const params = sessionLoad?.['params'] as { mcpServers: Array<{ name: string; args: string[] }> }
    expect(params.mcpServers.map((s) => s.name)).toEqual(['openalice', 'openalice-workspace'])
    expect(params.mcpServers[0]!.args[0]).toMatch(/openalice-mcp-stdio\.mjs$/)
    await host.stopAll()
  })
})
