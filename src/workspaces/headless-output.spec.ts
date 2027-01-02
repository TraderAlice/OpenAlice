import { describe, expect, it } from 'vitest'

import { BUILTIN_ACP_ADAPTERS } from './adapters/index.js'
import { ompAdapter } from './adapters/omp.js'
import type { CliAdapter } from './cli-adapter.js'
import { parseHeadlessOutputText } from './headless-output.js'

function parse(
  adapter: CliAdapter,
  events: readonly Record<string, unknown>[],
  sourceTruncated = false,
) {
  return parseHeadlessOutputText({
    text: events.map((event) => JSON.stringify(event)).join('\n'),
    extractEvents: adapter.extractHeadlessOutputEvents?.bind(adapter),
    extractAssistantText: adapter.extractHeadlessAssistantText?.bind(adapter),
    sourceTruncated,
  })
}

describe('headless structured output (omp + unified ACP runner)', () => {
  it('normalizes omp execution events and failed tools', () => {
    const output = parse(ompAdapter, [
      { type: 'tool_execution_start', toolCallId: 'p1', toolName: 'bash', args: { command: 'false' } },
      { type: 'tool_execution_end', toolCallId: 'p1', toolName: 'bash', result: { content: 'failed' }, isError: true },
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'The command failed.' }] } },
    ])
    expect(output.assistantText).toBe('The command failed.')
    expect(output.metrics).toEqual({ textBlocks: 1, toolCalls: 1, toolFailures: 1 })
  })

  it('skips omp cumulative message_update frames before JSON parsing', () => {
    const cumulativeFrame = '{"type":"message_update", deliberately-not-valid-json'
    expect(ompAdapter.extractHeadlessOutputEvents?.(cumulativeFrame)).toEqual([])
    expect(ompAdapter.extractHeadlessAssistantText?.(cumulativeFrame)).toBeNull()
    expect(ompAdapter.keepHeadlessDiagnosticLine?.(cumulativeFrame)).toBe(false)
    expect(ompAdapter.keepHeadlessDiagnosticLine?.('{"type":"tool_execution_update"}')).toBe(false)
    expect(ompAdapter.keepHeadlessDiagnosticLine?.('{"type":"message_end"}')).toBe(true)
  })

  it('normalizes ACP runner tool_execution_start/end, message_end, and error frames across all ACP presets', () => {
    for (const adapter of BUILTIN_ACP_ADAPTERS) {
      const output = parse(adapter, [
        { type: 'session', id: 'acp-sess-1' },
        { type: 'tool_execution_start', toolCallId: 't1', toolName: 'alice_market', args: { symbol: 'NVDA' } },
        { type: 'tool_execution_end', toolCallId: 't1', toolName: 'alice_market', result: '$141.83', isError: false },
        { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'NVDA is trading at $141.83.' }] } },
      ])
      expect(output.assistantText).toBe('NVDA is trading at $141.83.')
      expect(output.blocks).toEqual([
        {
          type: 'tool',
          id: 't1',
          name: 'alice_market',
          status: 'completed',
          input: { symbol: 'NVDA' },
          output: '$141.83',
        },
        { type: 'text', text: 'NVDA is trading at $141.83.' },
      ])
      expect(output.metrics).toEqual({ textBlocks: 1, toolCalls: 1, toolFailures: 0 })
    }
  })

  it('keeps runtime-level failures as error blocks across omp and ACP presets', () => {
    const ompErr = parse(ompAdapter, [
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'error',
          errorMessage: 'omp provider unavailable',
          content: [],
        },
      },
    ])
    expect(ompErr.blocks).toContainEqual({ type: 'error', message: 'omp provider unavailable' })

    const claude = BUILTIN_ACP_ADAPTERS.find((a) => a.id === 'claude')!
    const acpErr = parse(claude, [{ type: 'error', message: 'ACP peer connection failed' }])
    expect(acpErr.blocks).toContainEqual({ type: 'error', message: 'ACP peer connection failed' })
  })

  it('marks unfinished tools failed after a finished/truncated run', () => {
    const output = parse(
      ompAdapter,
      [{ type: 'tool_execution_start', toolCallId: 'p1', toolName: 'bash', args: {} }],
      true,
    )
    expect(output.blocks).toContainEqual(expect.objectContaining({ id: 'p1', status: 'failed' }))
    expect(output.truncated).toBe(true)
  })
})
