import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { describe, expect, it, vi } from 'vitest'

import type { Logger } from './logger.js'
import { WebSessionHost, type StartWebSessionInput, type WebSessionSnapshot } from './web-session-host.js'

type Json = Record<string, unknown>

/** Minimal stdio child: parses JSONL commands from stdin, answers on stdout. */
class FakeProcess extends EventEmitter {
  readonly pid = 4242
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly received: Json[] = []

  constructor(private readonly onCommand: (command: Json, self: FakeProcess) => void) {
    super()
    this.stdin.setEncoding('utf8')
    let buffer = ''
    this.stdin.on('data', (chunk: string) => {
      buffer += chunk
      let nl = buffer.indexOf('\n')
      while (nl >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        if (line) {
          const parsed = JSON.parse(line) as Json
          this.received.push(parsed)
          this.onCommand(parsed, this)
        }
        nl = buffer.indexOf('\n')
      }
    })
    queueMicrotask(() => this.emit('spawn'))
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    queueMicrotask(() => this.emit('exit', 0, signal))
    return true
  }

  line(value: unknown): void {
    this.stdout.write(`${JSON.stringify(value)}\n`)
  }
}

const logger = {
  child: () => logger,
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  event: vi.fn(),
} as unknown as Logger

const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))

function input(overrides: Partial<StartWebSessionInput>): StartWebSessionInput {
  return {
    recordId: 'record-1',
    wsId: 'chat-ws',
    resumeId: 'resume-1',
    agent: 'pi',
    wire: 'pi-rpc',
    command: ['pi', '--mode', 'rpc'],
    cwd: '/tmp/workspace',
    env: {},
    ...overrides,
  }
}

function texts(snapshot: WebSessionSnapshot | null): string[] {
  return (snapshot?.messages ?? []).map((message) => {
    if (message.role === 'user' || message.role === 'assistant') {
      return typeof message.content === 'string'
        ? `${message.role}:${message.content}`
        : `${message.role}:${message.content.map((part) => (part.type === 'text' ? part.text : part.type === 'toolCall' ? `[${part.name}]` : part.type)).join('|')}`
    }
    if (message.role === 'toolResult') return `toolResult:${message.toolName}:${message.isError ? 'error' : 'ok'}`
    if (message.role === 'notice') return `notice:${message.text}`
    return 'unknown'
  })
}

// ── pi-rpc ─────────────────────────────────────────────────────────────────

function piRpcProcess(state: Json = {}, options: { rejectPrompt?: string; omitSettled?: boolean; modelError?: string } = {}): FakeProcess {
  let messages: unknown[] = []
  const rpcState = { sessionId: 'native-pi', isStreaming: false, isCompacting: false, ...state }
  return new FakeProcess((command, self) => {
    const id = command['id']
    const type = command['type']
    if (type === 'get_state') self.line({ type: 'response', id, command: type, success: true, data: { ...rpcState, messageCount: messages.length } })
    if (type === 'get_messages') self.line({ type: 'response', id, command: type, success: true, data: { messages } })
    if (type === 'prompt' && options.rejectPrompt) {
      self.line({ type: 'response', id, command: type, success: false, error: options.rejectPrompt })
      return
    }
    if (type === 'prompt') {
      const user = { role: 'user', content: command['message'] }
      const assistant = options.modelError
        ? { role: 'assistant', content: [], stopReason: 'error', errorMessage: options.modelError }
        : { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }
      messages = [...messages, user, assistant]
      self.line({ type: 'response', id, command: type, success: true })
      self.line({ type: 'agent_start' })
      self.line({ type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text: 'hel' }] } })
      self.line({ type: 'message_end', message: assistant })
      self.line({ type: 'agent_end', messages, willRetry: false })
      if (!options.omitSettled) self.line({ type: 'agent_settled' })
    }
    if (type === 'abort') self.line({ type: 'response', id, command: type, success: true })
  })
}

describe('WebSessionHost with the pi-rpc transport', () => {
  it('projects Pi messages into the neutral model without accumulating update frames', async () => {
    const host = new WebSessionHost(logger, {}, () => piRpcProcess() as never)
    const started = await host.start(input({ nativeSessionId: 'native-pi' }))
    expect(started.phase).toBe('idle')
    expect(started.wire).toBe('pi-rpc')
    expect(started.messages).toEqual([])

    await host.prompt('record-1', 'hi')
    await settle(80)
    const snapshot = host.get('record-1')
    expect(snapshot?.phase).toBe('idle')
    expect(snapshot?.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    ])
    expect(snapshot?.streamingMessage).toBeNull()
  })

  it('settles OMP without a Pi-specific agent_settled event', async () => {
    const host = new WebSessionHost(logger, {}, () => piRpcProcess({}, { omitSettled: true }) as never)
    await host.start(input({ agent: 'omp' }))
    await host.prompt('record-1', 'hi')
    await settle(80)
    expect(host.get('record-1')?.phase).toBe('idle')
    expect(host.get('record-1')?.streamingMessage).toBeNull()
    expect(texts(host.get('record-1'))).toEqual(['user:hi', 'assistant:hello'])
    await host.stopAll()
  })

  it('surfaces asynchronous model failures instead of an empty successful reply', async () => {
    const host = new WebSessionHost(logger, {}, () => piRpcProcess({}, { modelError: '401: invalid API key' }) as never)
    await host.start(input({}))
    await host.prompt('record-1', 'hi')
    await settle(80)
    expect(host.get('record-1')?.phase).toBe('idle')
    expect(host.get('record-1')?.error).toBe('401: invalid API key')
    await host.stopAll()
  })

  it('binds the runtime-minted session id for a fresh omp session', async () => {
    const onNativeSessionId = vi.fn()
    const host = new WebSessionHost(logger, { onNativeSessionId }, () => piRpcProcess({ sessionId: 'omp-777' }) as never)
    const started = await host.start(input({ agent: 'omp', command: ['omp', '--mode', 'rpc'] }))
    expect(started.nativeSessionId).toBe('omp-777')
    expect(onNativeSessionId).toHaveBeenCalledWith('record-1', 'omp-777')
  })

  it('rejects an unmanaged duplicate open and stops intentionally', async () => {
    let spawns = 0
    const onExit = vi.fn()
    const host = new WebSessionHost(logger, { onExit }, () => {
      spawns += 1
      return piRpcProcess() as never
    })
    await host.start(input({}))
    await expect(host.start(input({}))).rejects.toThrow('already owns')
    expect(spawns).toBe(1)
    expect(await host.stop('record-1', 'switch to TUI')).toBe(true)
    expect(host.has('record-1')).toBe(false)
    expect(onExit).toHaveBeenCalledWith('record-1', expect.objectContaining({ intentional: true }))
  })

  it('follows Pi compaction events until the agent settles', async () => {
    const rpc = piRpcProcess({ isCompacting: true })
    const host = new WebSessionHost(logger, {}, () => rpc as never)
    expect((await host.start(input({}))).phase).toBe('compacting')
    rpc.line({ type: 'compaction_end', reason: 'threshold', willRetry: false })
    await settle(10)
    expect(host.get('record-1')?.phase).toBe('working')
    rpc.line({ type: 'agent_settled' })
    await settle(10)
    expect(host.get('record-1')?.phase).toBe('idle')
  })

  it('returns to idle with the reason when Pi rejects a prompt before the turn starts', async () => {
    const rpc = piRpcProcess({}, { rejectPrompt: 'No API key found for the selected model.' })
    const host = new WebSessionHost(logger, {}, () => rpc as never)
    await host.start(input({}))
    await expect(host.prompt('record-1', 'hi')).rejects.toThrow('No API key found')
    const snapshot = host.get('record-1')!
    expect(snapshot.phase).toBe('idle')
    expect(snapshot.error).toBe('No API key found for the selected model.')
    expect(snapshot.messages).toEqual([])
  })

  it('marks the session failed when the process dies unexpectedly', async () => {
    const rpc = piRpcProcess()
    const onExit = vi.fn()
    const host = new WebSessionHost(logger, { onExit }, () => rpc as never)
    await host.start(input({}))
    rpc.emit('exit', 1, null)
    await settle(10)
    expect(host.has('record-1')).toBe(false)
    expect(onExit).toHaveBeenCalledWith('record-1', expect.objectContaining({ intentional: false, code: 1 }))
  })

  it('falls back to get_messages_page with adaptive page-size backoff when get_messages exceeds transport limit', async () => {
    const history = [
      { role: 'user', content: 'turn 1' },
      { role: 'assistant', content: [{ type: 'text', text: 'reply 1' }] },
      { role: 'user', content: 'turn 2' },
      { role: 'assistant', content: [{ type: 'text', text: 'reply 2' }] },
    ]
    const seenLimits: number[] = []
    const proc = new FakeProcess((command, self) => {
      const id = command['id']
      const type = command['type']
      if (type === 'get_state') {
        self.line({ type: 'response', id, command: type, success: true, data: { sessionId: 'omp-long', isStreaming: false, isCompacting: false } })
        return
      }
      if (type === 'get_messages') {
        self.line({ type: 'response', id, command: type, success: false, error: 'RPC response exceeded the transport limit' })
        return
      }
      if (type === 'get_messages_page') {
        const limit = typeof command['limit'] === 'number' ? command['limit'] : 64
        seenLimits.push(limit)
        if (limit > 2) {
          self.line({ type: 'response', id, command: type, success: false, error: 'RPC response exceeded the transport limit' })
          return
        }
        const offset = typeof command['cursor'] === 'string' ? Number(command['cursor']) : 0
        const slice = history.slice(offset, offset + limit)
        const nextOffset = offset + slice.length
        self.line({
          type: 'response',
          id,
          command: type,
          success: true,
          data: {
            messages: slice,
            totalMessages: history.length,
            ...(nextOffset < history.length ? { nextCursor: String(nextOffset) } : {}),
          },
        })
      }
    })

    const host = new WebSessionHost(logger, {}, () => proc as never)
    const started = await host.start(input({ agent: 'omp', command: ['omp', '--mode', 'rpc'] }))
    expect(started.phase).toBe('idle')
    expect(started.error).toBeNull()
    expect(texts(started)).toEqual(['user:turn 1', 'assistant:reply 1', 'user:turn 2', 'assistant:reply 2'])
    expect(seenLimits).toContain(64)
    expect(seenLimits).toContain(2)
    await host.stopAll()
  })

  it('uses get_messages_page immediately when OMP announces ready v2 and keeps session idle if a single frame exceeds limit', async () => {
    const proc = new FakeProcess((command, self) => {
      const id = command['id']
      const type = command['type']
      if (type === 'get_state') {
        self.line({ type: 'response', id, command: type, success: true, data: { sessionId: 'omp-giant', isStreaming: false, isCompacting: false } })
        return
      }
      if (type === 'get_messages') {
        throw new Error('get_messages should not be called when ready announced v2 paging')
      }
      if (type === 'get_messages_page') {
        self.line({ type: 'response', id, command: type, success: false, error: 'RPC response exceeded the transport limit' })
        return
      }
      if (type === 'prompt') {
        self.line({ type: 'response', id, command: type, success: true })
        self.line({ type: 'agent_start' })
        self.line({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'still alive' }] } })
        self.line({ type: 'agent_end', willRetry: false })
      }
    })
    proc.line({ type: 'ready', protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1_048_576 })

    const host = new WebSessionHost(logger, {}, () => proc as never)
    const started = await host.start(input({ agent: 'omp', command: ['omp', '--mode', 'rpc'] }))
    expect(started.phase).toBe('idle')
    expect(started.error).toBeNull()
    expect(texts(started)).toEqual([
      'notice:Older transcript history exceeded the RPC frame limit (RPC response exceeded the transport limit); live turns continue normally.',
    ])

    await host.prompt('record-1', 'triage pending')
    await settle(80)
    const after = host.get('record-1')
    expect(after?.phase).toBe('idle')
    expect(after?.error).toBeNull()
    expect(texts(after)).toContain('user:triage pending')
    expect(texts(after)).toContain('assistant:still alive')
    await host.stopAll()
  })
})

// ── acp ────────────────────────────────────────────────────────────────────

function acpProcess(options: { loadSession?: boolean; failAuth?: boolean } = {}): FakeProcess {
  return new FakeProcess((command, self) => {
    const id = command['id']
    const method = command['method']
    const params = (command['params'] ?? {}) as Json
    if (method === 'initialize') {
      self.line({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: options.loadSession ?? true }, authMethods: [] } })
      return
    }
    if (method === 'session/new') {
      if (options.failAuth) {
        self.line({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Authentication required' } })
        return
      }
      self.line({ jsonrpc: '2.0', id, result: { sessionId: 'ses_new' } })
      return
    }
    if (method === 'session/load') {
      self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params['sessionId'], update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'earlier ' } } } })
      self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params['sessionId'], update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'question' } } } })
      self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params['sessionId'], update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'earlier answer' } } } })
      self.line({ jsonrpc: '2.0', id, result: {} })
      return
    }
    if (method === 'session/prompt') {
      const sessionId = params['sessionId']
      self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'summarize the readme' } } } })
      self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'let me look' } } } })
      self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading ' } } } })
      self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'Read README.md', kind: 'read', status: 'pending', rawInput: { path: 'README.md' } } } })
      self.line({ jsonrpc: '2.0', id: 'srv-1', method: 'session/request_permission', params: {
        sessionId,
        toolCall: { toolCallId: 'call_1', title: 'Read README.md', kind: 'read', rawInput: { path: 'README.md' } },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      } })
      ;(self as FakeProcess & { promptId?: unknown }).promptId = id
      return
    }
    if ('result' in command && command['id'] === 'srv-1') {
      const outcome = ((command['result'] as Json)['outcome'] as Json)
      const promptId = (self as FakeProcess & { promptId?: unknown }).promptId
      if (outcome['outcome'] === 'selected' && outcome['optionId'] === 'allow-once') {
        self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses_new', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: '# OpenAlice' } }] } } })
        self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses_new', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the README.' } } } })
        self.line({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })
      } else {
        self.line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses_new', update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'failed' } } })
        self.line({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })
      }
      return
    }
    if (method === 'session/cancel') {
      const promptId = (self as FakeProcess & { promptId?: unknown }).promptId
      self.line({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } })
    }
  })
}

describe('WebSessionHost with the acp transport', () => {
  const acpInput = input({ agent: 'cursor', wire: 'acp', command: ['cursor-agent', 'acp'] })

  it('creates a session, streams a turn, and routes permission requests to the browser', async () => {
    const onNativeSessionId = vi.fn()
    const process = acpProcess()
    const host = new WebSessionHost(logger, { onNativeSessionId }, () => process as never)
    const started = await host.start(acpInput)
    expect(started.nativeSessionId).toBe('ses_new')
    expect(onNativeSessionId).toHaveBeenCalledWith('record-1', 'ses_new')
    expect(process.received[0]).toMatchObject({ method: 'initialize', params: { protocolVersion: 1 } })

    await host.prompt('record-1', 'summarize the readme')
    await settle()
    const waiting = host.get('record-1')!
    expect(waiting.phase).toBe('awaiting-input')
    expect(waiting.requests).toHaveLength(1)
    expect(waiting.requests[0]).toMatchObject({
      kind: 'permission',
      title: 'Read README.md',
      tool: { name: 'Read README.md', input: { path: 'README.md' } },
      options: [
        { id: 'allow-once', label: 'Allow once', tone: 'allow' },
        { id: 'reject-once', label: 'Reject', tone: 'deny' },
      ],
    })
    expect(waiting.streamingMessage).toMatchObject({ role: 'assistant' })

    await expect(host.respond('record-1', waiting.requests[0]!.id, 'nope')).rejects.toThrow(/not offered/)
    await host.respond('record-1', waiting.requests[0]!.id, 'allow-once')
    await settle()
    const done = host.get('record-1')!
    expect(done.phase).toBe('idle')
    expect(done.requests).toEqual([])
    expect(texts(done)).toEqual([
      'user:summarize the readme',
      'assistant:thinking|Reading |[Read README.md]',
      'toolResult:Read README.md:ok',
      'assistant:the README.',
    ])
    expect(process.received.find((c) => c['id'] === 'srv-1')).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } })
  })

  it('refuses unsupported restore without creating or rebinding a native session', async () => {
    const process = acpProcess({ loadSession: false })
    const bind = vi.fn()
    const host = new WebSessionHost(logger, { onNativeSessionId: bind }, () => process as never)
    await expect(host.start({ ...acpInput, nativeSessionId: 'ses_old' })).rejects.toThrow(/terminal/)
    expect(process.received.some((frame) => frame['method'] === 'session/new')).toBe(false)
    expect(bind).not.toHaveBeenCalled()
    expect(host.has('record-1')).toBe(false)
  })

  it('still creates fresh sessions when ACP cannot load history', async () => {
    const host = new WebSessionHost(logger, {}, () => acpProcess({ loadSession: false }) as never)
    expect((await host.start(acpInput)).nativeSessionId).toBe('ses_new')
    await host.stopAll()
  })

  it('reloads a known session and replays its history', async () => {
    const host = new WebSessionHost(logger, {}, () => acpProcess() as never)
    const started = await host.start({ ...acpInput, nativeSessionId: 'ses_old' })
    expect(started.nativeSessionId).toBe('ses_old')
    expect(texts(started)).toEqual(['user:earlier question', 'assistant:earlier answer'])
  })

  it('cancels outstanding permission requests when the turn is aborted', async () => {
    const process = acpProcess()
    const host = new WebSessionHost(logger, {}, () => process as never)
    await host.start(acpInput)
    await host.prompt('record-1', 'go')
    await settle()
    expect(host.get('record-1')?.requests).toHaveLength(1)
    await host.abort('record-1')
    await settle()
    const snapshot = host.get('record-1')!
    expect(snapshot.requests).toEqual([])
    expect(snapshot.phase).toBe('idle')
    expect(process.received.find((c) => c['id'] === 'srv-1')).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } })
  })

  it('explains authentication failures instead of a bare JSON-RPC error', async () => {
    const host = new WebSessionHost(logger, {}, () => acpProcess({ failAuth: true }) as never)
    await expect(host.start(acpInput)).rejects.toThrow(/cursor requires authentication/)
    expect(host.has('record-1')).toBe(false)
  })
})

it('preserves the child diagnostic when ACP exits during its handshake', async () => {
  const exit = vi.fn()
  const process = new FakeProcess((_command, self) => {
    self.stderr.write('Error: ACP startup failed\n')
    self.emit('exit', 1, null)
  })
  const host = new WebSessionHost(logger, { onExit: exit }, () => process as never)
  await expect(host.start(input({ agent: 'opencode', wire: 'acp', command: ['opencode', 'acp'] })))
    .rejects.toThrow('ACP startup failed')
  expect(exit).toHaveBeenCalledWith('record-1', { code: 1, signal: null, intentional: false, startupFailed: true })
  expect(host.has('record-1')).toBe(false)
})
