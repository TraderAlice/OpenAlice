import { describe, expect, it } from 'vitest';

import { BUILTIN_ACP_ADAPTERS } from './adapters/index.js';
import { ompAdapter } from './adapters/omp.js';
import type { CliAdapter } from './cli-adapter.js';
import { mintAssignedSessionId, resolveWebLaunchResume } from './assigned-session-id.js';

const assigningAdapter: CliAdapter = {
  ...ompAdapter,
  id: 'assigning-fake',
  capabilities: {
    ...ompAdapter.capabilities,
    assignsSessionId: true,
  },
};

describe('assigned session ids', () => {
  it('mints only for runtimes that explicitly declare assignsSessionId', () => {
    const minted = mintAssignedSessionId(assigningAdapter);
    expect(minted).toMatch(/^[0-9a-f-]{36}$/);
    expect(mintAssignedSessionId(ompAdapter)).toBeNull();
    for (const acp of BUILTIN_ACP_ADAPTERS) {
      expect(mintAssignedSessionId(acp), acp.id).toBeNull();
    }
  });

  it('gives an assigning runtime the same minted UUID for fresh Web launch', () => {
    const fresh = resolveWebLaunchResume({ adapter: assigningAdapter });
    expect(fresh.assigned).toBe(true);
    expect(fresh.nativeSessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(fresh.resume).toEqual({ sessionId: fresh.nativeSessionId });
  });

  it('keeps an already-bound native id and does not mint another', () => {
    const bound = resolveWebLaunchResume({
      adapter: ompAdapter,
      nativeSessionId: 'already-bound',
    });
    expect(bound).toEqual({
      resume: { sessionId: 'already-bound' },
      nativeSessionId: 'already-bound',
      assigned: false,
    });
  });

  it('leaves fresh omp and ACP Web launches without a launcher-minted resume', () => {
    for (const adapter of [ompAdapter, ...BUILTIN_ACP_ADAPTERS]) {
      expect(resolveWebLaunchResume({ adapter })).toEqual({
        resume: undefined,
        nativeSessionId: undefined,
        assigned: false,
      });
    }
  });
});
