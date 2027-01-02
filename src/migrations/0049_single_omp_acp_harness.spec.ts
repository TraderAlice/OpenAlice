import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { migrateSingleOmpAcpHarness } from './0049_single_omp_acp_harness/index.js'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('Migration 0049_single_omp_acp_harness', () => {
  it('idempotently migrates pi and grok to omp, preserves ACP CLI ids, and deletes obsolete template-upgrade folders', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mig-0049-'))
    dirs.push(root)
    const userDataHome = join(root, 'home')
    const launcherRoot = join(userDataHome, 'workspaces-root')
    const wsDir = join(launcherRoot, 'workspaces', 'chat-1')

    await mkdir(join(userDataHome, 'data'), { recursive: true })
    await mkdir(join(wsDir, '.alice', 'template-upgrade', 'transaction'), { recursive: true })
    await mkdir(join(wsDir, '.alice', 'alice-harness-upgrade'), { recursive: true })
    await mkdir(join(wsDir, '.alice', 'sessions'), { recursive: true })
    await mkdir(join(wsDir, '.alice', 'issues'), { recursive: true })
    await mkdir(join(launcherRoot, 'state', 'sessions'), { recursive: true })

    await writeFile(
      join(wsDir, '.alice', 'issues', 'daily-scan.md'),
      '---\nid: daily-scan\ntitle: Daily Scan\nagent: pi\n---\nRun scan.\n',
    )

    await writeFile(
      join(userDataHome, 'data', 'preferences.json'),
      JSON.stringify({
        quickChat: {
          lastCredentialByAgent: { pi: 'minimax-1', claude: 'ant-1', grok: 'xai-1' },
          recentChatWorkspaceId: 'chat-1',
          recentLaunch: { agent: 'pi', credentialSlug: 'minimax-1', model: null, reasoningEffort: null },
        },
        agentRuntimes: {
          quickAccessIds: ['pi', 'claude', 'grok', 'codex'],
          recentAgentIds: ['grok', 'pi', 'agy'],
        },
      }),
    )

    await writeFile(
      join(launcherRoot, 'workspaces.json'),
      JSON.stringify({
        workspaces: [{ id: 'chat-1', tag: 'chat', dir: wsDir }],
      }),
    )

    await writeFile(
      join(wsDir, '.alice', 'settings.json'),
      JSON.stringify({
        version: 3,
        runtime: {
          interactive: {
            defaultAgent: 'pi',
            agents: {
              pi: { accessMode: 'vault', credentialSlug: 'minimax-1' },
              claude: { accessMode: 'native' },
            },
            recent: { agent: 'grok', agents: { grok: { accessMode: 'native' } } },
          },
          headless: {
            defaultAgent: 'grok',
            agents: {},
            recent: { agent: 'pi', agents: {} },
          },
        },
      }),
    )

    await writeFile(
      join(launcherRoot, 'state', 'resume-identities.json'),
      JSON.stringify({
        identities: [
          { resumeId: 'res-pi', wsId: 'chat-1', agent: 'pi', agentSessionId: 'old-pi-sess' },
          { resumeId: 'res-claude', wsId: 'chat-1', agent: 'claude', agentSessionId: 'claude-sess-1' },
        ],
      }),
    )

    await writeFile(
      join(launcherRoot, 'state', 'sessions', 'chat-1.json'),
      JSON.stringify({
        version: 4,
        records: [
          { id: 's1', resumeId: 'res-pi', wsId: 'chat-1', agent: 'pi', agentSessionId: 'old-pi-sess' },
          { id: 's2', resumeId: 'res-claude', wsId: 'chat-1', agent: 'claude', agentSessionId: 'claude-sess-1' },
        ],
      }),
    )

    let aiProviderCfg: Record<string, unknown> = {
      workspaceDefaultAgent: 'pi',
      issueDefaultAgent: 'grok',
      workspaceCredentialDefaults: {
        pi: { credentialSlug: 'minimax-1' },
        codex: { credentialSlug: 'oa-1' },
      },
    }

    const run = () =>
      migrateSingleOmpAcpHarness({
        userDataHome,
        launcherRoot,
        readConfigJson: async () => structuredClone(aiProviderCfg) as never,
        writeConfigJson: async (_f, d) => {
          aiProviderCfg = d as Record<string, unknown>
        },
      })

    await run()

    const prefs = JSON.parse(await readFile(join(userDataHome, 'data', 'preferences.json'), 'utf8'))
    expect(prefs.quickChat.recentLaunch.agent).toBe('omp')
    expect(prefs.quickChat.lastCredentialByAgent).toEqual({ omp: 'minimax-1', claude: 'ant-1' })
    expect(prefs.agentRuntimes).toEqual({
      quickAccessIds: ['omp', 'claude', 'codex'],
      recentAgentIds: ['omp', 'agy'],
      customAcpAgents: [],
    })

    expect(aiProviderCfg).toEqual({
      workspaceDefaultAgent: 'omp',
      issueDefaultAgent: 'omp',
      workspaceCredentialDefaults: {
        omp: { credentialSlug: 'minimax-1' },
        codex: { credentialSlug: 'oa-1' },
      },
    })

    const wsSettings = JSON.parse(await readFile(join(wsDir, '.alice', 'settings.json'), 'utf8'))
    expect(wsSettings.runtime.interactive.defaultAgent).toBe('omp')
    expect(wsSettings.runtime.interactive.agents).toEqual({
      omp: { accessMode: 'vault', credentialSlug: 'minimax-1' },
      claude: { accessMode: 'native' },
    })
    expect(wsSettings.runtime.headless.defaultAgent).toBe('omp')
    expect(existsSync(join(wsDir, '.alice', 'template-upgrade'))).toBe(false)
    expect(existsSync(join(wsDir, '.alice', 'alice-harness-upgrade'))).toBe(false)

    const resumes = JSON.parse(await readFile(join(launcherRoot, 'state', 'resume-identities.json'), 'utf8'))
    expect(resumes.identities).toEqual([
      { resumeId: 'res-pi', wsId: 'chat-1', agent: 'omp' },
      { resumeId: 'res-claude', wsId: 'chat-1', agent: 'claude', agentSessionId: 'claude-sess-1' },
    ])

    const sessions = JSON.parse(await readFile(join(launcherRoot, 'state', 'sessions', 'chat-1.json'), 'utf8'))
    expect(sessions.records).toEqual([
      { id: 's1', resumeId: 'res-pi', wsId: 'chat-1', agent: 'omp' },
      { id: 's2', resumeId: 'res-claude', wsId: 'chat-1', agent: 'claude', agentSessionId: 'claude-sess-1' },
    ])

    const issueRaw = await readFile(join(wsDir, '.alice', 'issues', 'daily-scan.md'), 'utf8')
    expect(issueRaw).toContain('agent: omp\n')

    // Second run is a clean idempotent no-op
    await run()
    const prefsAfter = JSON.parse(await readFile(join(userDataHome, 'data', 'preferences.json'), 'utf8'))
    expect(prefsAfter).toEqual(prefs)
  })
})
