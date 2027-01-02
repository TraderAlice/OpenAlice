/**
 * Declarative Agent Client Protocol (ACP) external CLI catalog — modeled after
 * Tern's `lib/acp/src/catalog.rs`.
 *
 * All external CLIs (`claude`, `codex`, `opencode`, `cursor`, `agy`, plus
 * user-defined Custom ACP commands) share this single unified adapter factory:
 *   - Web conversations run over `AcpTransport` (`wire: 'acp'`) with in-memory
 *     OpenAlice `mcpServers` handshake injection;
 *   - One-shot headless tasks run through `openalice-acp-runner.mjs headless`
 *     over the exact same ACP stdio protocol;
 *   - Interactive PTY sessions spawn the user's raw CLI cleanly with
 *     environment-variable-only API key projection and ZERO workspace dotfile
 *     mutations (`.claude/`, `.codex/`, `opencode.json` are never written).
 */

import { join } from 'node:path'

import type { WireShape } from '../../ai-providers/preset-catalog.js'
import { cliBinPath } from '../../core/paths.js'
import type { CustomAcpAgentPreference } from '../../core/preferences.js'
import type {
  AgentProviderCapabilities,
  CliAdapter,
  ResolvedSessionRuntimeBinding,
  SpawnContext,
} from '../cli-adapter.js'
import type { HeadlessOutputEvent } from '../headless-output.js'
import { resolveManagedNodeRunner } from '../managed-acp-bridges.js'
import { discoverNativeModels } from '../native-model-discovery.js'

export {
  AGY_FIRST_PARTY_MODEL_IDS,
  AGY_FIRST_PARTY_MODELS,
  CURSOR_FIRST_PARTY_MODEL_IDS,
  CURSOR_FIRST_PARTY_MODELS,
  type SuggestedRuntimeModel,
} from '../../ai-providers/first-party-cli-models.js'

export type AcpEnvCredentialFamily = 'anthropic' | 'openai' | 'google' | 'multi'

export type AcpLaunchSpec =
  | {
      readonly kind: 'native'
      readonly binary: string
      readonly detectBinary?: string
      readonly acpArgs: readonly string[]
      readonly ptyResumeStyle?: 'gnu' | 'codex' | 'agy' | 'none'
      readonly ptyPromptStyle?: 'double-dash' | 'opencode' | 'agy' | 'positional' | 'none'
    }
  | {
      readonly kind: 'npm-bridge'
      readonly cliBinary: string
      readonly packageName: string
      readonly pinnedVersion: string
      readonly cliEnvVar: string
      readonly ptyResumeStyle?: 'gnu' | 'codex' | 'none'
      readonly ptyPromptStyle?: 'double-dash' | 'positional' | 'none'
    }
  | {
      readonly kind: 'custom'
      readonly command: string
      readonly args: readonly string[]
    }

export interface AcpCatalogEntry {
  readonly id: string
  readonly displayName: string
  readonly namePrefix: string
  readonly envCredentialFamily?: AcpEnvCredentialFamily
  readonly aiProvider?: AgentProviderCapabilities
  readonly launch: AcpLaunchSpec
}

export const BUILTIN_ACP_CATALOG: readonly AcpCatalogEntry[] = [
  {
    id: 'claude',
    displayName: 'Claude Code',
    namePrefix: 'cc',
    envCredentialFamily: 'anthropic',
    aiProvider: {
      credentialSource: 'runtime-or-workspace',
      wirePreference: ['anthropic'],
      defaultWire: 'anthropic',
    },
    launch: {
      kind: 'npm-bridge',
      cliBinary: 'claude',
      packageName: '@agentclientprotocol/claude-agent-acp',
      pinnedVersion: '0.21.0',
      cliEnvVar: 'CLAUDE_CODE_EXECUTABLE',
      ptyResumeStyle: 'gnu',
      ptyPromptStyle: 'double-dash',
    },
  },
  {
    id: 'codex',
    displayName: 'Codex',
    namePrefix: 'cx',
    envCredentialFamily: 'openai',
    aiProvider: {
      credentialSource: 'runtime-or-workspace',
      wirePreference: ['openai-responses'],
    },
    launch: {
      kind: 'npm-bridge',
      cliBinary: 'codex',
      packageName: '@agentclientprotocol/codex-acp',
      pinnedVersion: '0.10.0',
      cliEnvVar: 'CODEX_EXECUTABLE',
      ptyResumeStyle: 'codex',
      ptyPromptStyle: 'double-dash',
    },
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    namePrefix: 'oc',
    envCredentialFamily: 'multi',
    aiProvider: {
      credentialSource: 'runtime-or-workspace',
      wirePreference: ['openai-chat', 'anthropic', 'google-generative-ai', 'openai-responses'],
      defaultWire: 'openai-chat',
      vendorPolicies: {
        minimax: {
          wirePreference: ['anthropic'],
          legacyRequestedWireFallbacks: { 'openai-chat': 'anthropic' },
        },
      },
      modelRegistration: {
        contextWindow: true,
        reasoning: true,
        effortVariants: true,
      },
    },
    launch: {
      kind: 'native',
      binary: 'opencode',
      acpArgs: ['acp'],
      ptyResumeStyle: 'gnu',
      ptyPromptStyle: 'opencode',
    },
  },
  {
    id: 'cursor',
    displayName: 'Cursor Agent',
    namePrefix: 'cu',
    aiProvider: {
      credentialSource: 'runtime-or-workspace',
      wirePreference: [],
      directVendors: ['cursor'],
    },
    launch: {
      kind: 'native',
      binary: 'agent',
      detectBinary: 'cursor-agent',
      acpArgs: ['acp'],
      ptyResumeStyle: 'gnu',
      ptyPromptStyle: 'double-dash',
    },
  },
  {
    id: 'agy',
    displayName: 'Antigravity',
    namePrefix: 'ag',
    envCredentialFamily: 'google',
    aiProvider: {
      credentialSource: 'runtime-or-workspace',
      wirePreference: ['google-generative-ai'],
      defaultWire: 'google-generative-ai',
    },
    launch: {
      kind: 'native',
      binary: 'agy',
      acpArgs: ['acp'],
      ptyResumeStyle: 'agy',
      ptyPromptStyle: 'agy',
    },
  },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonRecord(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * Pure environment-variable credential projection for external ACP CLIs.
 * Never writes `.claude/`, `.codex/`, `opencode.json`, or any workspace dotfile.
 */
export function projectAcpCredentialEnv(
  family: AcpEnvCredentialFamily | undefined,
  wireShape: WireShape | null | undefined,
  apiKey: string | null | undefined,
  baseUrl: string | null | undefined,
  authMode?: 'x-api-key' | 'bearer',
  directVendor?: boolean,
): Record<string, string> {
  const env: Record<string, string> = {}
  const cleanKey = apiKey?.trim()
  const cleanUrl = baseUrl?.trim()

  if (directVendor && cleanKey) {
    env['CURSOR_API_KEY'] = cleanKey
    return env
  }

  const effectiveFamily: 'anthropic' | 'openai' | 'google' | null =
    family === 'anthropic' || family === 'openai' || family === 'google'
      ? family
      : family === 'multi'
        ? wireShape === 'anthropic'
          ? 'anthropic'
          : wireShape === 'google-generative-ai'
            ? 'google'
            : 'openai'
        : null

  if (effectiveFamily === 'anthropic') {
    if (cleanKey) {
      if (authMode === 'bearer') env['ANTHROPIC_AUTH_TOKEN'] = cleanKey
      else env['ANTHROPIC_API_KEY'] = cleanKey
    }
    if (cleanUrl) env['ANTHROPIC_BASE_URL'] = cleanUrl
  } else if (effectiveFamily === 'openai') {
    if (cleanKey) env['OPENAI_API_KEY'] = cleanKey
    if (cleanUrl) env['OPENAI_BASE_URL'] = cleanUrl
  } else if (effectiveFamily === 'google') {
    if (cleanKey) env['GEMINI_API_KEY'] = cleanKey
    if (cleanUrl) env['GOOGLE_GEMINI_BASE_URL'] = cleanUrl
  }

  return env
}

function acpRunnerPath(): string {
  return join(cliBinPath(), 'openalice-acp-runner.mjs')
}

function acpTargetRunnerFlags(launch: AcpLaunchSpec): readonly string[] {
  if (launch.kind === 'npm-bridge') {
    return [
      '--pkg', launch.packageName,
      '--ver', launch.pinnedVersion,
      '--cli-env', launch.cliEnvVar,
      '--cli', launch.cliBinary,
    ]
  }
  if (launch.kind === 'native') {
    return [
      '--cmd', launch.binary,
      ...launch.acpArgs.flatMap((arg) => ['--arg', arg]),
    ]
  }
  return [
    '--cmd', launch.command,
    ...launch.args.flatMap((arg) => ['--arg', arg]),
  ]
}

function composePtyResumeArgs(
  style: 'gnu' | 'codex' | 'agy' | 'none' | undefined,
  resume: SpawnContext['resume'],
): readonly string[] {
  if (!resume || !style || style === 'none') return []
  if (style === 'codex') {
    return resume === 'last' ? ['resume', '--last'] : ['resume', resume.sessionId]
  }
  if (style === 'agy') {
    return resume === 'last' ? ['--continue'] : ['--conversation', resume.sessionId]
  }
  return resume === 'last' ? ['--continue'] : ['--resume', resume.sessionId]
}

function composePtyPromptArgs(
  style: 'double-dash' | 'opencode' | 'agy' | 'positional' | 'none' | undefined,
  prompt: string | undefined,
): readonly string[] {
  if (!prompt || !style || style === 'none') return []
  if (style === 'double-dash') return ['--', prompt]
  if (style === 'opencode') return ['--prompt', prompt]
  if (style === 'agy') return ['--prompt-interactive', prompt]
  return [prompt]
}

export function createAcpCatalogAdapter(entry: AcpCatalogEntry): CliAdapter {
  const launchBinary =
    entry.launch.kind === 'npm-bridge'
      ? entry.launch.cliBinary
      : entry.launch.kind === 'native'
        ? entry.launch.binary
        : entry.launch.command
  const detectBin =
    entry.launch.kind === 'native' && entry.launch.detectBinary
      ? entry.launch.detectBinary
      : launchBinary

  return {
    id: entry.id,
    displayName: entry.displayName,
    binary: detectBin,
    namePrefix: entry.namePrefix,
    discoverModels: entry.launch.kind === 'custom'
      ? undefined
      : (cwd) => discoverNativeModels(entry.id, detectBin, cwd),
    capabilities: {
      parallelPerCwd: true,
      resumeLast: entry.launch.kind !== 'custom',
      resumeById: true,
      transcriptDiscovery: 'none',
      headless: true,
      web: {
        wire: 'acp',
        permissionPrompts: true,
        freshSession: true,
      },
      ...(entry.aiProvider ? { aiProvider: entry.aiProvider } : {}),
    },

    sessionRuntime: {
      project(_ctx, runtime: ResolvedSessionRuntimeBinding) {
        const ai = runtime.ai
        const isDirectCursor = entry.id === 'cursor' && runtime.binding.credential.source === 'vault'
        const env = ai
          ? projectAcpCredentialEnv(
              entry.envCredentialFamily,
              ai.wireShape,
              ai.apiKey,
              ai.baseUrl,
              ai.authMode,
              isDirectCursor,
            )
          : {}
        const modelArgs = runtime.binding.model ? ['--model', runtime.binding.model] : []
        const runner = resolveManagedNodeRunner(_ctx.env)
        return {
          env: { ...runner.env, ...env },
          interactiveArgs: entry.launch.kind === 'custom' ? [] : modelArgs,
          headlessArgs: runtime.binding.model ? ['--model', runtime.binding.model] : [],
          webArgs: [],
        }
      },
    },

    composeCommand(_base: readonly string[], ctx: SpawnContext): readonly string[] {
      if (entry.launch.kind === 'custom') {
        return [entry.launch.command, ...entry.launch.args]
      }
      const interactiveArgs = ctx.sessionRuntime?.interactiveArgs ?? []
      const baseCmd = [launchBinary, ...interactiveArgs]
      if (ctx.resume !== undefined) {
        return [...baseCmd, ...composePtyResumeArgs(entry.launch.ptyResumeStyle, ctx.resume)]
      }
      return [...baseCmd, ...composePtyPromptArgs(entry.launch.ptyPromptStyle, ctx.initialPrompt)]
    },

    composeWebCommand(_base: readonly string[], ctx: SpawnContext): readonly string[] {
      if (ctx.resume === 'last') {
        throw new Error(`the Web surface requires a concrete ${entry.id} session id or a fresh Session`)
      }
      if (entry.launch.kind === 'native') {
        return [entry.launch.binary, ...entry.launch.acpArgs]
      }
      if (entry.launch.kind === 'custom') {
        return [entry.launch.command, ...entry.launch.args]
      }
      const runner = resolveManagedNodeRunner(ctx.env)
      return [
        runner.nodeExec,
        acpRunnerPath(),
        'bridge',
        ...acpTargetRunnerFlags(entry.launch),
        '--cwd',
        ctx.cwd,
      ]
    },

    composeHeadlessCommand(
      _base: readonly string[],
      ctx: SpawnContext,
      prompt: string,
    ): readonly string[] {
      const runner = resolveManagedNodeRunner(ctx.env)
      const resumeArgs =
        ctx.resume && typeof ctx.resume === 'object'
          ? ['--resume', ctx.resume.sessionId]
          : []
      return [
        runner.nodeExec,
        acpRunnerPath(),
        'headless',
        ...acpTargetRunnerFlags(entry.launch),
        '--cwd',
        ctx.cwd,
        ...(ctx.sessionRuntime?.headlessArgs ?? []),
        ...resumeArgs,
        '--prompt',
        prompt,
      ]
    },

    extractHeadlessSessionId(line: string): string | null {
      const evt = parseJsonRecord(line)
      return evt && evt['type'] === 'session' && typeof evt['id'] === 'string'
        ? evt['id']
        : null
    },

    extractHeadlessAssistantText(line: string): string | null {
      const evt = parseJsonRecord(line)
      if (!evt) return null
      if (evt['type'] === 'result' && typeof evt['result'] === 'string') {
        return evt['result'].trim() ? evt['result'] : null
      }
      if (evt['type'] !== 'message_end') return null
      const msg = isRecord(evt['message']) ? evt['message'] : null
      if (!msg || !Array.isArray(msg['content'])) return null
      const text = msg['content']
        .flatMap((part) => (isRecord(part) && part['type'] === 'text' && typeof part['text'] === 'string' ? [part['text']] : []))
        .join('\n')
      return text || null
    },

    extractHeadlessOutputEvents(line: string): readonly HeadlessOutputEvent[] {
      const evt = parseJsonRecord(line)
      if (!evt) return []
      if (evt['type'] === 'error' && typeof evt['message'] === 'string' && evt['message'].trim()) {
        return [{ type: 'error', message: evt['message'] }]
      }
      if (evt['type'] === 'result') {
        if (evt['is_error'] === true) {
          const msg = typeof evt['error'] === 'string' && evt['error'].trim()
            ? evt['error']
            : typeof evt['result'] === 'string' && evt['result'].trim()
              ? evt['result']
              : `${entry.displayName} ACP request failed`
          return [{ type: 'error', message: msg }]
        }
        return []
      }
      if (
        evt['type'] === 'tool_execution_start' &&
        typeof evt['toolCallId'] === 'string' &&
        typeof evt['toolName'] === 'string'
      ) {
        return [{
          type: 'tool-start',
          id: evt['toolCallId'],
          name: evt['toolName'],
          ...(evt['args'] !== undefined ? { input: evt['args'] } : {}),
        }]
      }
      if (evt['type'] === 'tool_execution_end' && typeof evt['toolCallId'] === 'string') {
        return [{
          type: 'tool-finish',
          id: evt['toolCallId'],
          ...(typeof evt['toolName'] === 'string' ? { name: evt['toolName'] } : {}),
          ...(evt['result'] !== undefined ? { output: evt['result'] } : {}),
          ...(evt['isError'] === true ? { isError: true } : {}),
        }]
      }
      if (evt['type'] === 'message_end' && isRecord(evt['message'])) {
        const message = evt['message']
        const out: HeadlessOutputEvent[] = []
        if (message['stopReason'] === 'error') {
          out.push({
            type: 'error',
            message: typeof message['errorMessage'] === 'string'
              ? message['errorMessage']
              : `${entry.displayName} ACP request failed`,
          })
        }
        if (Array.isArray(message['content'])) {
          const text = message['content']
            .flatMap((p) => (isRecord(p) && p['type'] === 'text' && typeof p['text'] === 'string' ? [p['text']] : []))
            .join('\n')
          if (text) out.push({ type: 'text', text })
        }
        return out
      }
      return []
    },

    composeEnv(ctx: SpawnContext): Record<string, string> {
      if (entry.launch.kind === 'npm-bridge' || ctx.sessionRuntime) {
        const runner = resolveManagedNodeRunner(ctx.env)
        return { ...runner.env }
      }
      return {}
    },
  }
}

export function createCustomAcpAdapter(pref: CustomAcpAgentPreference): CliAdapter {
  return createAcpCatalogAdapter({
    id: pref.id,
    displayName: pref.displayName,
    namePrefix: pref.id.slice(0, 2).toLowerCase() || 'ac',
    aiProvider: {
      credentialSource: 'runtime-or-workspace',
      wirePreference: ['openai-chat', 'anthropic', 'google-generative-ai', 'openai-responses'],
      defaultWire: 'openai-chat',
    },
    envCredentialFamily: 'multi',
    launch: {
      kind: 'custom',
      command: pref.command,
      args: pref.args,
    },
  })
}
