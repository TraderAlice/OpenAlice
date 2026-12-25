import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SpawnContext } from '../cli-adapter.js';
import {
  codexAdapter,
  resolveCodexLaunchPolicy,
  toCodexWebApprovalPolicy,
} from './codex.js';

function makeHome(config?: string): string {
  const home = mkdtempSync(join(tmpdir(), 'oa-codex-home-'));
  if (config !== undefined) {
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(home, '.codex', 'config.toml'), config);
  }
  return home;
}

function makeWorkspace(config?: string): string {
  const cwd = mkdtempSync(join(tmpdir(), 'oa-codex-ws-'));
  if (config !== undefined) {
    mkdirSync(join(cwd, '.codex'), { recursive: true });
    writeFileSync(join(cwd, '.codex', 'config.toml'), config);
  }
  return cwd;
}

const dirs: string[] = [];
const homeStack: Array<string | undefined> = [];

function track(dir: string): string {
  dirs.push(dir);
  return dir;
}

beforeEach(() => {
  homeStack.push(process.env['HOME']);
});

afterEach(() => {
  process.env['HOME'] = homeStack.pop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function ctx(cwd: string): SpawnContext {
  return { cwd, env: {} };
}

describe('resolveCodexLaunchPolicy', () => {
  it('defaults to danger-full-access / never when the user never set these keys', () => {
    const home = track(makeHome());
    const cwd = track(makeWorkspace());
    for (const surface of ['interactive', 'headless', 'web'] as const) {
      expect(resolveCodexLaunchPolicy(cwd, surface, home)).toEqual({
        sandbox: 'danger-full-access',
        approval: 'never',
      });
    }
  });

  it('honours the global config on interactive and web', () => {
    const home = track(makeHome('approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n'));
    const cwd = track(makeWorkspace());
    expect(resolveCodexLaunchPolicy(cwd, 'interactive', home)).toEqual({
      sandbox: 'workspace-write',
      approval: 'on-request',
    });
    expect(resolveCodexLaunchPolicy(cwd, 'web', home)).toEqual({
      sandbox: 'workspace-write',
      approval: 'on-request',
    });
  });

  it('honours the sandbox but forces approval never on headless (unattended)', () => {
    const home = track(makeHome('approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n'));
    const cwd = track(makeWorkspace());
    expect(resolveCodexLaunchPolicy(cwd, 'headless', home)).toEqual({
      sandbox: 'workspace-write',
      approval: 'never',
    });
  });

  it('workspace config wins over global config', () => {
    const home = track(makeHome('approval_policy = "never"\nsandbox_mode = "read-only"\n'));
    const cwd = track(makeWorkspace('approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n'));
    expect(resolveCodexLaunchPolicy(cwd, 'interactive', home)).toEqual({
      sandbox: 'workspace-write',
      approval: 'on-request',
    });
  });

  it('workspace config partially overrides: unset keys fall through to global', () => {
    const home = track(makeHome('approval_policy = "on-request"\nsandbox_mode = "read-only"\n'));
    const cwd = track(makeWorkspace('sandbox_mode = "workspace-write"\n'));
    expect(resolveCodexLaunchPolicy(cwd, 'interactive', home)).toEqual({
      sandbox: 'workspace-write',
      approval: 'on-request',
    });
  });

  it('ignores invalid values, commented keys, keys under a table, and keeps the valid half', () => {
    const home = track(makeHome(
      '# approval_policy = "on-request"\n'
      + 'sandbox_mode = "banana"\n'
      + 'approval_policy = "on-request"\n'
      + '[projects."/tmp/x"]\n'
      + 'sandbox_mode = "read-only"\n',
    ));
    const cwd = track(makeWorkspace());
    expect(resolveCodexLaunchPolicy(cwd, 'interactive', home)).toEqual({
      sandbox: 'danger-full-access',
      approval: 'on-request',
    });
  });

  it('accepts single-quoted values', () => {
    const home = track(makeHome("approval_policy = 'on-request'\nsandbox_mode = 'read-only'\n"));
    const cwd = track(makeWorkspace());
    expect(resolveCodexLaunchPolicy(cwd, 'interactive', home)).toEqual({
      sandbox: 'read-only',
      approval: 'on-request',
    });
  });
});

describe('toCodexWebApprovalPolicy', () => {
  it('maps on-failure to on-request (not a valid app-server wire value); others pass through', () => {
    expect(toCodexWebApprovalPolicy('on-failure')).toBe('on-request');
    expect(toCodexWebApprovalPolicy('on-request')).toBe('on-request');
    expect(toCodexWebApprovalPolicy('untrusted')).toBe('untrusted');
    expect(toCodexWebApprovalPolicy('never')).toBe('never');
  });
});

describe('codexAdapter compose commands honour the user policy', () => {
  it('interactive: workspace-write / on-request from the global config', () => {
    const home = track(makeHome('approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n'));
    const cwd = track(makeWorkspace());
    process.env['HOME'] = home;
    const argv = codexAdapter.composeCommand([], ctx(cwd));
    expect(argv[0]).toBe('codex');
    expect(argv).toEqual(expect.arrayContaining([
      '--sandbox', 'workspace-write', '--ask-for-approval', 'on-request',
    ]));
    expect(argv).not.toContain('danger-full-access');
  });

  it('interactive: defaults when no config is set', () => {
    const home = track(makeHome());
    const cwd = track(makeWorkspace());
    process.env['HOME'] = home;
    const argv = codexAdapter.composeCommand([], ctx(cwd));
    expect(argv).toEqual(expect.arrayContaining([
      '--sandbox', 'danger-full-access', '--ask-for-approval', 'never',
    ]));
  });

  it('headless: sandbox honoured, approval forced to never', () => {
    const home = track(makeHome('approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n'));
    const cwd = track(makeWorkspace());
    process.env['HOME'] = home;
    const argv = codexAdapter.composeHeadlessCommand!([], ctx(cwd), 'hello');
    expect(argv).toContain('exec');
    expect(argv).toEqual(expect.arrayContaining([
      '-c', 'sandbox_mode="workspace-write"',
      '-c', 'approval_policy="never"',
    ]));
  });
});
