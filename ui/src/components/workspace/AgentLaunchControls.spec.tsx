// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgentLaunchConfigState } from '../../hooks/useAgentLaunchConfig'
import { i18n } from '../../i18n'
import type { AgentInfo, SavedCredential } from './api'
import { AgentLaunchDetails, AgentLaunchSelectors } from './AgentLaunchControls'

vi.mock('../../hooks/useAgentRuntimes', () => ({
  useAgentRuntimes: () => ({
    agents: [],
    catalog: [],
    primary: [],
    others: [],
    installed: [],
    notInstalled: [],
    readiness: null,
    quickAccessIds: [],
    recentAgentIds: [],
    loading: false,
    refreshing: false,
    error: null,
    refresh: vi.fn(),
    saveQuickAccess: vi.fn(),
    recordSuccessfulUse: vi.fn(),
  }),
}))

const agents: AgentInfo[] = [
  {
    id: 'opencode',
    displayName: 'OpenCode',
    installed: true,
    capabilities: {
      parallelPerCwd: true,
      resumeLast: true,
      resumeById: true,
      transcriptDiscovery: 'fs-watch',
    },
  },
  {
    id: 'omp',
    displayName: 'Oh My Pi',
    installed: true,
    capabilities: {
      parallelPerCwd: true,
      resumeLast: true,
      resumeById: true,
      transcriptDiscovery: 'subprocess',
    },
  },
]

const credentials: SavedCredential[] = [
  {
    slug: 'primary',
    vendor: 'OpenAI',
    label: 'Primary',
    authType: 'api-key',
    wires: {},
    resolvedModel: 'gpt-5',
  },
  {
    slug: 'backup',
    vendor: 'OpenAI',
    label: 'Backup',
    authType: 'api-key',
    wires: {},
    resolvedModel: 'gpt-4.1',
  },
]

function launchConfig(overrides: Partial<AgentLaunchConfigState> = {}): AgentLaunchConfigState {
  return {
    agents,
    effectiveAgent: 'opencode',
    selectedAgent: agents[0]!,
    runtimeReadiness: null,
    selectedRuntimeReadiness: null,
    needsCredential: true,
    canSelectCredential: true,
    accessMode: 'vault',
    credentials,
    effectiveCredential: 'primary',
    credential: credentials[0]!,
    detectedCredential: null,
    workspaceConfigResolved: true,
    defaultModel: 'gpt-5',
    modelOptions: [],
    launchModel: undefined,
    effortOptions: ['low', 'medium', 'high'],
    selectedReasoningEffort: undefined,
    launchReasoningEffort: undefined,
    aiDetails: null,
    selectedRuntimeUsesGlobalConfig: false,
    credentialSelectionReady: true,
    noCredentials: false,
    needsProviderSetup: false,
    selectedMissing: false,
    anyInstalled: true,
    agentsKnown: true,
    launchCredentialSlug: 'primary',
    selectAgent: vi.fn(),
    selectCredential: vi.fn(),
    selectRuntimeDefault: vi.fn(),
    selectWorkspaceDefault: vi.fn(),
    selectModel: vi.fn(),
    selectReasoningEffort: vi.fn(),
    resetCredentialSelection: vi.fn(),
    ...overrides,
  }
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
})

afterEach(cleanup)

describe('AgentLaunchSelectors keyboard menus', () => {
  it('offers API account setup when the native runtime has no saved credentials', async () => {
    const user = userEvent.setup()
    const onConfigureProvider = vi.fn()
    const config = launchConfig({ credentials: [], credential: null, effectiveCredential: null, accessMode: 'native', needsCredential: false })
    render(<AgentLaunchSelectors config={config} onConfigureProvider={onConfigureProvider} />)
    await user.click(screen.getByRole('button', { name: i18n.t('chatLanding.selectCredential') }))
    await user.click(await screen.findByRole('menuitem', { name: new RegExp(i18n.t('chatLanding.addApiAccount')) }))
    expect(onConfigureProvider).toHaveBeenCalledOnce()
    expect(config.selectRuntimeDefault).not.toHaveBeenCalled()
  })

  it('keeps model and effort together above the phone breakpoint', () => {
    render(<AgentLaunchSelectors config={launchConfig()} onConfigureProvider={vi.fn()} />)

    const group = screen.getByTestId('agent-launch-inference-group')
    expect(group.className).toContain('contents')
    expect(group.className).toContain('sm:flex')
    expect(group.className).toContain('sm:shrink-0')
  })

  it('moves through the agent menu and returns focus on Escape', async () => {
    const user = userEvent.setup()
    render(<AgentLaunchSelectors config={launchConfig()} onConfigureProvider={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectAgent') })
    trigger.focus()
    await user.keyboard('{ArrowDown}')

    const openCode = screen.getByRole('menuitem', { name: /OpenCode/ })
    const omp = screen.getByRole('menuitem', { name: /^Oh My Pi/ })
    const others = screen.getByRole('menuitem', { name: i18n.t('chatLanding.otherRuntimes') })
    expect(document.activeElement).toBe(omp)

    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(openCode)
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(omp)
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(others)
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(omp)
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(openCode)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('selects an agent with Enter and restores focus to the trigger', async () => {
    const user = userEvent.setup()
    const selectAgent = vi.fn()
    render(
      <AgentLaunchSelectors
        config={launchConfig({ selectAgent })}
        onConfigureProvider={vi.fn()}
      />,
    )

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectAgent') })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    const omp = await screen.findByRole('menuitem', { name: /^Oh My Pi/ })
    omp.focus()
    await user.keyboard('{Enter}')

    expect(selectAgent).toHaveBeenCalledWith('omp')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('applies the same keyboard contract to credentials', async () => {
    const user = userEvent.setup()
    const selectCredential = vi.fn()
    render(
      <AgentLaunchSelectors
        config={launchConfig({ selectCredential })}
        onConfigureProvider={vi.fn()}
      />,
    )

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectCredential') })
    trigger.focus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByText(i18n.t('chatLanding.credentialMenuTitle', { runtime: 'OpenCode' }))).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Add API account/ }))

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /OpenCode account/ }))
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Add API account/ }))
    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Backup/ }))
    await user.keyboard('{Enter}')
    expect(selectCredential).toHaveBeenCalledWith('backup')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('keeps native runtime login as the default and makes a vault override explicit', async () => {
    const user = userEvent.setup()
    const selectCredential = vi.fn()
    const selectRuntimeDefault = vi.fn()
    render(
      <AgentLaunchSelectors
        config={launchConfig({
          needsCredential: false,
          accessMode: 'native',
          effectiveCredential: null,
          credential: null,
          launchCredentialSlug: undefined,
          selectCredential,
          selectRuntimeDefault,
        })}
        onConfigureProvider={vi.fn()}
      />,
    )

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectCredential') })
    expect(trigger.textContent).toContain(i18n.t('chatLanding.runtimeAccount', { runtime: 'OpenCode' }))
    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', { name: /Primary/ }))
    expect(selectCredential).toHaveBeenCalledWith('primary')

    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', {
      name: new RegExp(i18n.t('chatLanding.runtimeAccount', { runtime: 'OpenCode' })),
    }))
    expect(selectRuntimeDefault).toHaveBeenCalledOnce()
  })

  it('shows the provider as the saved access identity instead of exposing only its slug', async () => {
    const user = userEvent.setup()
    const deepseek = {
      ...credentials[0]!,
      slug: 'deepseek-1',
      vendor: 'deepseek',
      label: 'deepseek-1',
    }
    render(
      <AgentLaunchSelectors
        config={launchConfig({
          accessMode: 'vault',
          credentials: [deepseek],
          effectiveCredential: deepseek.slug,
          credential: deepseek,
          launchCredentialSlug: deepseek.slug,
        })}
        onConfigureProvider={vi.fn()}
        labeled
      />,
    )

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectCredential') })
    expect(trigger.textContent).toContain('DeepSeek API')
    expect(trigger.textContent).toContain('deepseek-1')
    expect(trigger.querySelector('[data-ai-provider-icon="deepseek"]')).not.toBeNull()

    await user.click(trigger)
    const savedCredential = screen.getByRole('menuitem', { name: /deepseek-1/ })
    expect(savedCredential.querySelector('[data-ai-provider-icon="deepseek"]')).not.toBeNull()
  })

  it('renders paused-session settings as two full-width rows', () => {
    render(
      <AgentLaunchSelectors
        config={launchConfig()}
        onConfigureProvider={vi.fn()}
        showRuntime={false}
        toolbar
        layout="settings"
      />,
    )

    const credentialTrigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectCredential') })
    const inferenceTrigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectModelAndEffort') })
    expect(credentialTrigger.className).toContain('w-full')
    expect(inferenceTrigger.className).toContain('w-full')
    expect(inferenceTrigger.textContent).toContain('GPT 5')
  })

  it('combines model and reasoning into a nested toolbar menu', async () => {
    const user = userEvent.setup()
    const selectModel = vi.fn()
    const selectReasoningEffort = vi.fn()
    render(
      <AgentLaunchSelectors
        config={launchConfig({
          defaultModel: 'gpt-5',
          modelOptions: [
            { id: 'gpt-5', label: 'GPT-5' },
            { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
          ],
          aiDetails: {
            model: 'gpt-5',
            contextWindow: null,
            reasoning: true,
            reasoningEffort: 'high',
            reasoningMode: 'adaptive',
            source: 'new-injection',
          },
          launchReasoningEffort: 'high',
          selectModel,
          selectReasoningEffort,
        })}
        onConfigureProvider={vi.fn()}
        showRuntime={false}
        toolbar
      />,
    )

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectModelAndEffort') })
    expect(trigger.textContent).toContain('GPT-5')
    expect(trigger.textContent).not.toContain('·')

    trigger.focus()
    await user.keyboard('{ArrowDown}')
    await user.click(screen.getByRole('menuitem', { name: /Model/ }))
    expect(document.body.textContent).not.toContain('·')
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /GPT-5.6/ }))
    expect(selectModel).toHaveBeenCalledWith('gpt-5.6-sol')
    expect(screen.getByRole('menuitem', { name: /Model/ })).toBeTruthy()

    await user.keyboard('{Escape}{Escape}')
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    await user.click(screen.getByRole('menuitem', { name: /Effort/ }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'low reasoning' }))
    expect(selectReasoningEffort).toHaveBeenCalledWith('low')
  })

  it('keeps free-typed custom models available behind the model submenu', async () => {
    const user = userEvent.setup()
    const selectModel = vi.fn()
    render(
      <AgentLaunchSelectors
        config={launchConfig({ selectModel })}
        onConfigureProvider={vi.fn()}
        showRuntime={false}
        toolbar
      />,
    )

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectModelAndEffort') })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    await user.click(screen.getByRole('menuitem', { name: /Model/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: i18n.t('chatLanding.customModel') }))

    const input = await screen.findByRole('combobox', { name: i18n.t('chatLanding.customModelId') })
    await user.clear(input)
    await user.type(input, 'private-model-1')
    await user.click(screen.getByRole('button', { name: i18n.t('common.save') }))
    expect(selectModel).toHaveBeenCalledWith('private-model-1')
  })

  it('filters models in the model submenu search bar and shows an empty state when no model matches', async () => {
    const user = userEvent.setup()
    const selectModel = vi.fn()
    render(
      <AgentLaunchSelectors
        config={launchConfig({
          modelOptions: [
            { id: 'gpt-5', label: 'GPT-5' },
            { id: 'gpt-5.6-sol', label: 'GPT-5.6 (Latest)' },
            { id: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash (deepseek)' },
          ],
          selectModel,
        })}
        onConfigureProvider={vi.fn()}
        showRuntime={false}
        toolbar
      />,
    )

    const trigger = screen.getByRole('button', { name: i18n.t('chatLanding.selectModelAndEffort') })
    trigger.focus()
    await user.keyboard('{ArrowDown}')
    await user.click(screen.getByRole('menuitem', { name: /Model/ }))

    const searchInput = await screen.findByRole('textbox', { name: i18n.t('chatLanding.searchModels') })
    fireEvent.change(searchInput, { target: { value: 'deepseek flash' } })

    expect(screen.queryByRole('menuitemradio', { name: /GPT-5.6/ })).toBeNull()
    const deepseekOption = screen.getByRole('menuitemradio', { name: /DeepSeek V4 Flash/ })
    expect(deepseekOption).toBeTruthy()
    fireEvent.click(deepseekOption)
    expect(selectModel).toHaveBeenCalledWith('deepseek-v4-flash')

    fireEvent.change(searchInput, { target: { value: 'nonexistent-xyz' } })
    expect(screen.getByText(i18n.t('chatLanding.noModelMatches', { query: 'nonexistent-xyz' }))).toBeTruthy()
  })

  it('ignores Enter in the inline model editor while IME composition is active', () => {
    const selectModel = vi.fn()
    render(
      <AgentLaunchSelectors
        config={launchConfig({ selectModel })}
        onConfigureProvider={vi.fn()}
        showRuntime={false}
      />,
    )

    const input = screen.getByRole('combobox', { name: i18n.t('chatLanding.selectModel') }) as HTMLInputElement
    input.focus()
    fireEvent.change(input, { target: { value: 'deepseek-r1' } })

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(document.activeElement).toBe(input)
    expect(selectModel).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(document.activeElement).toBe(input)
    expect(selectModel).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter', isComposing: false, keyCode: 13 })
    expect(document.activeElement).not.toBe(input)
    expect(selectModel).toHaveBeenCalledWith('deepseek-r1')
  })
})

describe('AgentLaunchDetails setup notices', () => {
  it('names the selected runtime instead of Claude Code', () => {
    const grok: AgentInfo = {
      id: 'grok',
      displayName: 'Grok Build',
      installed: true,
      capabilities: {
        parallelPerCwd: true,
        resumeLast: true,
        resumeById: true,
        transcriptDiscovery: 'subprocess',
      },
    }
    render(
      <AgentLaunchDetails
        config={launchConfig({
          effectiveAgent: 'grok',
          selectedAgent: grok,
          needsCredential: false,
          accessMode: 'native',
          credentials: [],
          effectiveCredential: null,
          credential: null,
          detectedCredential: {
            configured: false,
            slug: null,
            model: null,
            contextWindow: null,
            wireShape: null,
            interactiveSetupStatus: 'workspace-trust-required',
          },
          launchCredentialSlug: undefined,
        })}
        hasWorkspaceTarget
      />,
    )

    const notice = screen.getByRole('status')
    expect(notice.textContent).toContain('Grok Build will ask you to trust this workspace')
    expect(notice.textContent).not.toContain('Claude')
  })
})
