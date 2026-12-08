// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { DEFAULT_BETA_FEATURES, useBetaFeatures } from '../live/beta-features'
import { QuickStartPage } from './QuickStartPage'
import '../i18n'

vi.mock('./CommanderPage', () => ({
  CommanderPage: ({ headerActions, topNotice }: { headerActions?: ReactNode; topNotice?: ReactNode }) => (
    <div data-testid="commander-surface">
      <header>
        <h1>Commander</h1>
        {headerActions}
      </header>
      {topNotice}
      <span>Persistent Commander conversation</span>
    </div>
  ),
}))
vi.mock('./ChatLandingPage', () => {
  const page = (name: string) => ({ spec, onPromptChange, showHeader }: {
    spec: { params: { initialPrompt?: string } }; onPromptChange: (value: string) => void; showHeader: boolean
  }) => <div>
    <span>{name} shared landing</span>
    <span>{showHeader ? 'Duplicate header' : 'Shared Quick Start header'}</span>
    <textarea aria-label={`${name} draft`} value={spec.params.initialPrompt} onChange={event => onPromptChange(event.target.value)} />
  </div>
  return { ChatLandingPage: page('Chat'), AutoQuantLandingPage: page('Auto Quant'), AutoPredictionLandingPage: page('Auto Prediction') }
})
vi.mock('../components/ProjectWorkspaceSetupNotice', () => ({ ProjectWorkspaceSetupNotice: () => null }))
afterEach(() => {
  cleanup()
  useBetaFeatures.setState(DEFAULT_BETA_FEATURES)
})

it('defaults to Commander directly without creating a new thread and hides Auto Prediction while Beta is off', async () => {
  const user = userEvent.setup()
  render(<QuickStartPage />)
  expect(screen.getByTestId('commander-surface')).toBeTruthy()
  expect(screen.getByText('Persistent Commander conversation')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Choose Harness: Commander' }))
  expect(await screen.findByRole('menuitemradio', { name: 'Commander' })).toBeTruthy()
  expect(screen.getByRole('menuitemradio', { name: 'Chat' })).toBeTruthy()
  expect(screen.getByRole('menuitemradio', { name: 'Auto Quant' })).toBeTruthy()
  expect(screen.queryByRole('menuitemradio', { name: 'Auto Prediction' })).toBeNull()
})

it('switches from Commander to standalone Harness landings and keeps separate drafts', async () => {
  useBetaFeatures.setState({ ...DEFAULT_BETA_FEATURES, autoPrediction: true })
  const user = userEvent.setup()
  render(<QuickStartPage />)
  expect(screen.getByTestId('commander-surface')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Choose Harness: Commander' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Chat' }))
  expect(screen.getByRole('heading', { name: 'Quick Start' })).toBeTruthy()
  expect(screen.queryByText('Duplicate header')).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: 'Chat draft' }), { target: { value: 'Chat draft to keep' } })

  await user.click(screen.getByRole('button', { name: 'Choose Harness: Chat' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Auto Quant' }))
  expect(screen.getByText('Auto Quant shared landing')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'Auto Quant draft' }), { target: { value: 'Quant draft to keep' } })

  await user.click(screen.getByRole('button', { name: 'Choose Harness: Auto Quant' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Auto Prediction' }))
  expect(screen.getByText('Auto Prediction shared landing')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Choose Harness: Auto Prediction' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Commander' }))
  expect(screen.getByTestId('commander-surface')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Choose Harness: Commander' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Chat' }))
  expect((screen.getByRole('textbox', { name: 'Chat draft' }) as HTMLTextAreaElement).value).toBe('Chat draft to keep')

  await user.click(screen.getByRole('button', { name: 'Choose Harness: Chat' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Auto Quant' }))
  expect((screen.getByRole('textbox', { name: 'Auto Quant draft' }) as HTMLTextAreaElement).value).toBe('Quant draft to keep')
})
