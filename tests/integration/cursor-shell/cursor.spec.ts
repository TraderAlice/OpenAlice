import { describe, expect, it } from 'vitest';

import { BUILTIN_ACP_ADAPTERS } from '../../../src/workspaces/adapters/index.js';
import type { SpawnContext } from '../../../src/workspaces/cli-adapter.js';
import { parseHeadlessOutputText } from '../../../src/workspaces/headless-output.js';

const cursorAdapter = BUILTIN_ACP_ADAPTERS.find((a) => a.id === 'cursor')!;
const PROMPT = 'what should I watch in semis today?';
const SECRET = 'cursor-must-not-enter-argv';

function ctx(extra: Partial<SpawnContext> = {}): SpawnContext {
  return { cwd: '/tmp/ws', env: {}, ...extra };
}

describe('Cursor ACP catalog adapter', () => {
  it('launches raw `agent` in PTY mode and `agent acp` in Web mode', () => {
    expect(cursorAdapter.composeCommand([], ctx({ initialPrompt: PROMPT }))).toEqual([
      'agent',
      '--',
      PROMPT,
    ]);
    expect(cursorAdapter.composeCommand([], ctx({ resume: { sessionId: 'sess-1' }, initialPrompt: PROMPT }))).toEqual([
      'agent',
      '--resume',
      'sess-1',
    ]);
    expect(cursorAdapter.composeWebCommand!([], ctx())).toEqual(['agent', 'acp']);
  });

  it('projects CURSOR_API_KEY in env only without leaking to argv', () => {
    const projected = cursorAdapter.sessionRuntime!.project(
      { cwd: '/tmp/ws', env: {} },
      {
        binding: { version: 1, credential: { source: 'vault', credentialSlug: 'cursor-1' }, model: 'sonnet-4.5' },
        ai: { apiKey: SECRET, model: 'sonnet-4.5' },
      },
    );
    expect(projected.env).toEqual({ CURSOR_API_KEY: SECRET });
    const argv = cursorAdapter.composeCommand([], ctx({ sessionRuntime: projected }));
    expect(argv.join(' ')).not.toContain(SECRET);
    expect(argv).toContain('sonnet-4.5');
  });

  it('parses structured headless ACP runner JSONL output cleanly', () => {
    const output = parseHeadlessOutputText({
      text: [
        JSON.stringify({ type: 'session', id: 'cur-sess-1' }),
        JSON.stringify({ type: 'tool_execution_start', toolCallId: 'c1', toolName: 'read', args: { path: 'README.md' } }),
        JSON.stringify({ type: 'tool_execution_end', toolCallId: 'c1', toolName: 'read', result: '# Project', isError: false }),
        JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }),
      ].join('\n'),
      extractEvents: cursorAdapter.extractHeadlessOutputEvents?.bind(cursorAdapter),
      extractAssistantText: cursorAdapter.extractHeadlessAssistantText?.bind(cursorAdapter),
      sourceTruncated: false,
    });
    expect(output.assistantText).toBe('Done.');
    expect(output.metrics).toEqual({ textBlocks: 1, toolCalls: 1, toolFailures: 0 });
  });
});
