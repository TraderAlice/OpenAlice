import { describe, expect, it } from 'vitest';

import { BUILTIN_ACP_ADAPTERS } from './index.js';
import { ompAdapter } from './omp.js';

describe('extractHeadlessAssistantText (omp + ACP runner JSONL)', () => {
  it('omp: reads assistant message_end but ignores the echoed user message', () => {
    const user = JSON.stringify({
      type: 'message_end',
      message: { role: 'user', content: [{ type: 'text', text: 'Say hello' }] },
    });
    const assistant = JSON.stringify({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'pong' }],
      },
    });
    expect(ompAdapter.extractHeadlessAssistantText?.(user)).toBeNull();
    expect(ompAdapter.extractHeadlessAssistantText?.(assistant)).toBe('pong');
  });

  it('ACP catalog adapters: read openalice-acp-runner message_end and result frames', () => {
    const assistant = JSON.stringify({
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'ACP reply' }] },
    });
    const result = JSON.stringify({
      type: 'result',
      subtype: 'success',
      result: 'Final ACP reply',
    });
    for (const adapter of BUILTIN_ACP_ADAPTERS) {
      expect(adapter.extractHeadlessAssistantText?.(assistant), adapter.id).toBe('ACP reply');
      expect(adapter.extractHeadlessAssistantText?.(result), adapter.id).toBe('Final ACP reply');
    }
  });

  it('rejects malformed and unrelated output for every headless adapter', () => {
    for (const adapter of [ompAdapter, ...BUILTIN_ACP_ADAPTERS]) {
      expect(adapter.extractHeadlessAssistantText?.('plain text noise')).toBeNull();
      expect(adapter.extractHeadlessAssistantText?.('{"type":"system"}')).toBeNull();
    }
  });

  it('every headless runtime declares a structured assistant decoder', () => {
    for (const adapter of [ompAdapter, ...BUILTIN_ACP_ADAPTERS]) {
      expect(adapter.capabilities.headless).toBe(true);
      expect(typeof adapter.extractHeadlessAssistantText).toBe('function');
    }
  });
});
