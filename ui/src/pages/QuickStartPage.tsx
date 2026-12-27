import { ProjectWorkspaceSetupNotice } from '../components/ProjectWorkspaceSetupNotice'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Binary, ChevronDown, MessageSquare, Microscope } from 'lucide-react'
import { PageContentLayout, PageTopBar } from '../components/PageTopBar'
import { Button } from '../components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu'
import { useBetaFeatures } from '../live/beta-features'
import { AutoPredictionLandingPage, AutoQuantLandingPage, ChatLandingPage } from './ChatLandingPage'

const HARNESS_CHOICES = [
  { id: 'chat', label: 'nav.generalChat', Icon: MessageSquare, Page: ChatLandingPage },
  { id: 'auto-quant', label: 'nav.item.autoQuant', Icon: Microscope, Page: AutoQuantLandingPage },
  { id: 'prediction', label: 'nav.item.autoPrediction', Icon: Binary, Page: AutoPredictionLandingPage },
] as const
type Harness = typeof HARNESS_CHOICES[number]['id']

/** A launch surface only: workspace readiness and Session creation stay in each Harness. */
export function QuickStartPage() {
  const { t } = useTranslation()
  const autoPredictionEnabled = useBetaFeatures((state) => state.autoPrediction)
  const [prepared, setPrepared] = useState(0)
  const [harness, setHarness] = useState<Harness>('chat')
  const [drafts, setDrafts] = useState<Record<Harness, string>>({ chat: '', 'auto-quant': '', prediction: '' })
  const choices = useMemo(
    () => HARNESS_CHOICES.filter((choice) => choice.id !== 'prediction' || autoPredictionEnabled),
    [autoPredictionEnabled],
  )
  const selected = choices.find((choice) => choice.id === harness) ?? choices[0]!
  const activeHarness = selected.id
  const { Page, Icon } = selected
  return (
    <PageContentLayout title={t('nav.quickStart')}>
      <PageTopBar title={t('nav.quickStart')} actions={(
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={`${t('quickStart.chooseHarness')}: ${t(selected.label)}`} />}>
            <Icon className="size-3.5" aria-hidden />
            <span>{t(selected.label)}</span>
            <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup value={activeHarness} onValueChange={value => {
              const choice = choices.find(item => item.id === value)
              if (choice) setHarness(choice.id)
            }}>
              {choices.map(choice => (
                <DropdownMenuRadioItem key={choice.id} value={choice.id} closeOnClick>
                  <choice.Icon className="size-3.5" aria-hidden />{t(choice.label)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )} />
      <ProjectWorkspaceSetupNotice onPrepared={() => setPrepared(value => value + 1)} />
      <Page key={`${activeHarness}:${prepared}`} spec={{ params: { initialPrompt: drafts[activeHarness] } }} showHeader={false}
        onPromptChange={prompt => setDrafts(previous => ({ ...previous, [activeHarness]: prompt }))} />
    </PageContentLayout>
  )
}
