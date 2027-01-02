import { describe, expect, it } from 'vitest';

import { BUILTIN_ACP_ADAPTERS } from './index.js';
import { ompAdapter } from './omp.js';

describe('extractHeadlessSessionId (omp + ACP runner JSONL)', () => {
  it('omp: line 1 is {"type":"session","id":…}', () => {
    const line =
      '{"type":"session","version":3,"id":"01a00adc-0884-7000-b507-017949683107",' +
      '"timestamp":"2026-08-16T13:56:27.396Z","cwd":"/tmp/omp-alice-probe/ws"}';
    expect(ompAdapter.extractHeadlessSessionId?.(line)).toBe(
      '01a00adc-0884-7000-b507-017949683107',
    );
    expect(
      ompAdapter.extractHeadlessSessionId?.('{"type":"message_end","id":"not-a-session"}'),
    ).toBeNull();
  });

  it('ACP catalog adapters: openalice-acp-runner emits {"type":"session","id":…}', () => {
    const line = '{"type":"session","id":"acp-sess-1234"}';
    for (const adapter of BUILTIN_ACP_ADAPTERS) {
      expect(adapter.extractHeadlessSessionId?.(line), adapter.id).toBe('acp-sess-1234');
      expect(adapter.extractHeadlessSessionId?.('{"type":"message_end","id":"ignored"}'), adapter.id).toBeNull();
    }
  });

  it('non-JSON and irrelevant lines return null everywhere', () => {
    for (const adapter of [ompAdapter, ...BUILTIN_ACP_ADAPTERS]) {
      expect(adapter.extractHeadlessSessionId?.('plain text noise')).toBeNull();
      expect(adapter.extractHeadlessSessionId?.('{"type":"other"}')).toBeNull();
    }
  });

  it('every headless-capable adapter declares an extractor', () => {
    for (const adapter of [ompAdapter, ...BUILTIN_ACP_ADAPTERS]) {
      expect(adapter.capabilities.headless).toBe(true);
      expect(typeof adapter.extractHeadlessSessionId).toBe('function');
    }
  });
});
