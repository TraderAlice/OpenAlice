import { describe, expect, it } from 'vitest';

import type { SpawnContext } from '../cli-adapter.js';
import { BUILTIN_ACP_ADAPTERS } from './index.js';
import { ompAdapter } from './omp.js';
import { shellAdapter } from './shell.js';

const PROMPT = 'what should I watch in semis today?';

function ctx(extra: Partial<SpawnContext> = {}): SpawnContext {
  return {
    cwd: '/tmp/ws',
    env: { OPENALICE_MCP_URL: 'http://127.0.0.1:47331/mcp', AQ_WS_ID: 'ws-abc' },
    ...extra,
  };
}

const byId = Object.fromEntries(BUILTIN_ACP_ADAPTERS.map((a) => [a.id, a]));

describe('interactive seed — composeCommand initialPrompt', () => {
  it('omp: trailing `-- <prompt>`', () => {
    const argv = ompAdapter.composeCommand(['omp'], ctx({ initialPrompt: PROMPT }));
    expect(argv.slice(-3)).toEqual(['--auto-approve', '--', PROMPT]);
    expect(argv).not.toContain('-p');
  });

  it('claude (PTY): trailing `-- <prompt>`', () => {
    const argv = byId['claude']!.composeCommand(['claude'], ctx({ initialPrompt: PROMPT }));
    expect(argv).toEqual(['claude', '--', PROMPT]);
  });

  it('codex (PTY): trailing `-- <prompt>`', () => {
    const argv = byId['codex']!.composeCommand(['codex'], ctx({ initialPrompt: PROMPT }));
    expect(argv).toEqual(['codex', '--', PROMPT]);
  });

  it('opencode (PTY): `--prompt <prompt>`', () => {
    const argv = byId['opencode']!.composeCommand(['opencode'], ctx({ initialPrompt: PROMPT }));
    expect(argv).toEqual(['opencode', '--prompt', PROMPT]);
  });

  it('cursor (PTY): `agent -- <prompt>`', () => {
    const argv = byId['cursor']!.composeCommand([], ctx({ initialPrompt: PROMPT }));
    expect(argv).toEqual(['agent', '--', PROMPT]);
  });

  it('agy (PTY): `agy --prompt-interactive <prompt>`', () => {
    const argv = byId['agy']!.composeCommand([], ctx({ initialPrompt: PROMPT }));
    expect(argv).toEqual(['agy', '--prompt-interactive', PROMPT]);
  });

  it('all agent adapters drop initialPrompt when resuming by sessionId', () => {
    const RESUME = { sessionId: 'sess-1234abcd' } as const;
    for (const adapter of [ompAdapter, ...BUILTIN_ACP_ADAPTERS]) {
      const argv = adapter.composeCommand([], ctx({ resume: RESUME, initialPrompt: PROMPT }));
      expect(argv, adapter.id).not.toContain(PROMPT);
    }
  });

  it('shell ignores initialPrompt entirely', () => {
    const argv = shellAdapter.composeCommand([], ctx({ initialPrompt: PROMPT }));
    expect(argv).not.toContain(PROMPT);
  });
});
