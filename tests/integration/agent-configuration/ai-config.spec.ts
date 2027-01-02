/**
 * Integration verification for OpenAlice's simplified credential projection boundary:
 *   - `omp` receives full in-memory provider registration (`OPENALICE_PI_SESSION_PROVIDER` + `--extension`)
 *   - External ACP presets (`claude`, `codex`, `opencode`, `cursor`, `agy`) receive spawn-env-only
 *     API key & baseUrl projection with ZERO workspace dotfile writes (`.claude/`, `.codex/`,
 *     `opencode.json`, `.pi/` never written).
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BUILTIN_ACP_ADAPTERS } from '../../../src/workspaces/adapters/index.js';
import { ompAdapter } from '../../../src/workspaces/adapters/omp.js';
import { buildOmpProvider } from '../../../src/workspaces/adapters/omp-provider.js';
import { prepareAgentRuntimeWorkspace } from '../../../src/workspaces/cli-adapter.js';
import { credentialToWorkspaceAiCred } from '../../../src/workspaces/credential-injection.js';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'aicfg-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const byId = Object.fromEntries(BUILTIN_ACP_ADAPTERS.map((a) => [a.id, a]));

describe('In-memory omp + env-only ACP credential projection (zero workspace dotfile mutation)', () => {
  it('never writes .claude, .codex, opencode.json, or .pi files during prepareWorkspace or projection', async () => {
    for (const adapter of [ompAdapter, ...BUILTIN_ACP_ADAPTERS]) {
      await prepareAgentRuntimeWorkspace(adapter, {
        wsId: 'ws-clean',
        cwd: dir,
        launcherRepoRoot: '/repo',
      });
      expect(adapter.writeAiConfig).toBeUndefined();
      expect(adapter.readAiConfig).toBeUndefined();
    }
    expect(await readdir(dir)).toEqual([]);
  });

  it('projects full custom Vault wire/context/reasoning into omp in-memory provider JSON', () => {
    const cred = credentialToWorkspaceAiCred(
      {
        vendor: 'deepseek',
        apiKey: 'sk-ds-secret',
        wires: { 'openai-chat': 'https://api.deepseek.com/v1' },
      },
      ompAdapter,
      { model: 'deepseek-reasoner', reasoningEffort: 'high' },
    )!;
    expect(cred).toBeTruthy();
    const provider = buildOmpProvider(dir, {
      ...cred,
      contextWindow: 128_000,
      reasoning: true,
    });
    expect(provider).toMatchObject({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds-secret',
      api: 'openai-completions',
      models: [
        expect.objectContaining({
          id: 'deepseek-reasoner',
          contextWindow: 128_000,
          reasoning: true,
        }),
      ],
    });

    const proj = ompAdapter.sessionRuntime!.project(
      { cwd: dir, env: { AQ_LAUNCHER_REPO_ROOT: '/repo' } },
      {
        binding: {
          version: 1,
          credential: { source: 'vault', credentialSlug: 'ds', wireShape: 'openai-chat' },
          model: 'deepseek-reasoner',
          reasoningEffort: 'high',
        },
        ai: cred,
      },
    );
    expect(proj.env['OPENALICE_PI_SESSION_PROVIDER']).toContain('sk-ds-secret');
    expect(proj.interactiveArgs).toEqual([
      '--extension',
      expect.stringMatching(/pi-session-provider\.ts$/),
      '--model',
      'openalice-session/deepseek-reasoner',
      '--thinking',
      'high',
    ]);
    expect(existsSync(join(dir, '.pi'))).toBe(false);
  });

  it('projects spawn-env-only API keys for claude, codex, cursor, and agy', () => {
    const claudeProj = byId['claude']!.sessionRuntime!.project(
      { cwd: dir, env: {} },
      {
        binding: { version: 1, credential: { source: 'vault', credentialSlug: 'ant', wireShape: 'anthropic' }, model: 'claude-sonnet-4-5' },
        ai: { apiKey: 'sk-ant', baseUrl: 'https://api.anthropic.test', authMode: 'x-api-key', model: 'claude-sonnet-4-5' },
      },
    );
    expect(claudeProj.env).toEqual({
      ANTHROPIC_API_KEY: 'sk-ant',
      ANTHROPIC_BASE_URL: 'https://api.anthropic.test',
    });

    const codexProj = byId['codex']!.sessionRuntime!.project(
      { cwd: dir, env: {} },
      {
        binding: { version: 1, credential: { source: 'vault', credentialSlug: 'oa', wireShape: 'openai-responses' }, model: 'gpt-5.4' },
        ai: { apiKey: 'sk-oa', baseUrl: 'https://api.openai.test/v1', model: 'gpt-5.4' },
      },
    );
    expect(codexProj.env).toEqual({
      OPENAI_API_KEY: 'sk-oa',
      OPENAI_BASE_URL: 'https://api.openai.test/v1',
    });

    const cursorProj = byId['cursor']!.sessionRuntime!.project(
      { cwd: dir, env: {} },
      {
        binding: { version: 1, credential: { source: 'vault', credentialSlug: 'cur' } },
        ai: { apiKey: 'cur-key' },
      },
    );
    expect(cursorProj.env).toEqual({ CURSOR_API_KEY: 'cur-key' });

    const agyProj = byId['agy']!.sessionRuntime!.project(
      { cwd: dir, env: {} },
      {
        binding: { version: 1, credential: { source: 'vault', credentialSlug: 'gem', wireShape: 'google-generative-ai' } },
        ai: { apiKey: 'AIza-key', baseUrl: 'https://gemini.test/v1beta' },
      },
    );
    expect(agyProj.env).toEqual({
      GEMINI_API_KEY: 'AIza-key',
      GOOGLE_GEMINI_BASE_URL: 'https://gemini.test/v1beta',
    });
  });
});
