import type { ModelReasoningEffort } from './types'
import type { CanvasDocumentV2 } from '../pages/canvas/scene-graph'
import { fetchJson, headers } from './client'

export interface QuickChatLaunchPreference {
  agent: string
  /** Optional while older servers and test doubles coexist; absent means auto. */
  accessMode?: 'auto' | 'native' | 'vault'
  credentialSlug: string | null
  model: string | null
  reasoningEffort: ModelReasoningEffort | null
}

export interface QuickChatPreferences {
  lastCredentialByAgent: Record<string, string>
  recentChatWorkspaceId: string | null
  recentLaunch?: QuickChatLaunchPreference | null
}

export interface HarnessPreferences {
  readonly showHeadlessBornSessions: boolean
  readonly showIssueAttachedSessions: boolean
  readonly showUnverifiedHarnessReleases: boolean
}

export const DEFAULT_HARNESS_PREFERENCES: HarnessPreferences = {
  showHeadlessBornSessions: false,
  showIssueAttachedSessions: false,
  showUnverifiedHarnessReleases: false,
}

export interface CustomAcpAgentPreference {
  readonly id: string
  readonly displayName: string
  readonly command: string
  readonly args: readonly string[]
}

export interface AgentRuntimesPreferences {
  readonly quickAccessIds: readonly string[]
  readonly recentAgentIds: readonly string[]
  readonly customAcpAgents?: readonly CustomAcpAgentPreference[]
}

export const DEFAULT_AGENT_RUNTIMES_PREFERENCES: AgentRuntimesPreferences = {
  quickAccessIds: [],
  recentAgentIds: [],
  customAcpAgents: [],
}

export interface PersistedExperimentEntry {
  readonly value: boolean | string
  readonly appliedGeneration: number
  readonly userModified?: boolean
  readonly everEnabled?: boolean
  readonly updatedAt?: string
}

export interface ExperimentsPreferences {
  readonly schemaVersion: 1
  readonly entries: Record<string, PersistedExperimentEntry>
}

export interface PersistedCanvasViewport {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

export interface PersistedCanvasPage<TNode extends object = Record<string, unknown>> {
  readonly id: string
  readonly name: string
  readonly viewport: PersistedCanvasViewport
  readonly nodes: readonly TNode[]
}

export interface PersistedCanvasDocumentV1<TNode extends object = Record<string, unknown>> {
  readonly version: 1
  readonly activePageId: string
  readonly pages: readonly PersistedCanvasPage<TNode>[]
  readonly updatedAt?: string
}

export type CanvasDocumentRecord<TNode extends object = Record<string, unknown>> =
  | CanvasDocumentV2
  | PersistedCanvasDocumentV1<TNode>

export type PersistedCanvasDocument<TNode extends object = Record<string, unknown>> =
  CanvasDocumentRecord<TNode>

export type CanvasPreferencesResponse<TDoc extends CanvasDocumentRecord = CanvasDocumentV2> =
  | { readonly exists: false; readonly document: null }
  | { readonly exists: true; readonly document: TDoc }

export type WorkspaceShellStatus =
  | { supported: false }
  | {
      supported: true
      mode: 'auto' | 'custom'
      customPath: string | null
      resolvedPath: string | null
      source: 'custom' | 'managed' | 'environment' | 'git-for-windows' | 'none'
      valid: boolean
      message: string | null
    }

export const preferencesApi = {
  getQuickChat(): Promise<QuickChatPreferences> {
    return fetchJson('/api/preferences/quick-chat')
  },

  rememberQuickChatCredential(
    agent: string,
    credentialSlug: string | null,
  ): Promise<QuickChatPreferences> {
    return fetchJson('/api/preferences/quick-chat', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ agent, credentialSlug }),
    })
  },

  rememberRecentChatWorkspace(workspaceId: string | null): Promise<QuickChatPreferences> {
    return fetchJson('/api/preferences/quick-chat/recent-workspace', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ workspaceId }),
    })
  },

  rememberQuickChatLaunch(launch: QuickChatLaunchPreference): Promise<QuickChatPreferences> {
    return fetchJson('/api/preferences/quick-chat/recent-launch', {
      method: 'PUT',
      headers,
      body: JSON.stringify(launch),
    })
  },

  getWorkspaceShell(): Promise<WorkspaceShellStatus> {
    return fetchJson('/api/preferences/workspace-shell')
  },

  saveWorkspaceShell(input: {
    mode: 'auto' | 'custom'
    customPath?: string | null
  }): Promise<WorkspaceShellStatus> {
    return fetchJson('/api/preferences/workspace-shell', {
      method: 'PUT',
      headers,
      body: JSON.stringify(input),
    })
  },

  getHarness(): Promise<HarnessPreferences> {
    return fetchJson('/api/preferences/harness')
  },

  saveHarness(next: HarnessPreferences): Promise<HarnessPreferences> {
    return fetchJson('/api/preferences/harness', {
      method: 'PUT',
      headers,
      body: JSON.stringify(next),
    })
  },

  getAgentRuntimes(): Promise<AgentRuntimesPreferences> {
    return fetchJson('/api/preferences/agent-runtimes')
  },

  saveAgentRuntimes(next: {
    quickAccessIds: readonly string[]
    customAcpAgents?: readonly CustomAcpAgentPreference[]
  }): Promise<AgentRuntimesPreferences> {
    return fetchJson('/api/preferences/agent-runtimes', {
      method: 'PUT',
      headers,
      body: JSON.stringify(next),
    })
  },

  rememberAgentRuntimeUse(agentId: string): Promise<AgentRuntimesPreferences> {
    return fetchJson('/api/preferences/agent-runtimes/recent', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ agentId }),
    })
  },

  getExperiments(): Promise<ExperimentsPreferences> {
    return fetchJson('/api/preferences/experiments')
  },

  saveExperiments(entries: Record<string, PersistedExperimentEntry | null>): Promise<ExperimentsPreferences> {
    return fetchJson('/api/preferences/experiments', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ entries }),
    })
  },

  getCanvases<TDoc extends CanvasDocumentRecord = CanvasDocumentV2>(): Promise<CanvasPreferencesResponse<TDoc>> {
    return fetchJson('/api/preferences/canvases')
  },

  saveCanvases<TDoc extends CanvasDocumentRecord = CanvasDocumentV2>(
    document: TDoc,
  ): Promise<{ readonly exists: true; readonly document: CanvasDocumentV2 }> {
    return fetchJson('/api/preferences/canvases', {
      method: 'PUT',
      headers,
      body: JSON.stringify(document),
    })
  },
}
