import { memo, useEffect, useState, type ReactNode } from 'react'
import { FolderKanban, StickyNote } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useTradingCanvasStore } from './store'
import type { CanvasSectionSceneNode, CanvasStickySceneNode } from './types'

const SECTION_ACCENT_STYLES: Record<
  CanvasSectionSceneNode['accent'],
  {
    surface: string
    badge: string
    dot: string
  }
> = {
  slate: {
    surface: 'border-border/85 bg-secondary/22',
    badge: 'border-border/80 bg-card/90 text-foreground',
    dot: 'bg-muted-foreground/60',
  },
  emerald: {
    surface: 'border-emerald-500/30 bg-emerald-500/[0.04]',
    badge: 'border-emerald-500/35 bg-card/92 text-foreground',
    dot: 'bg-emerald-500',
  },
  blue: {
    surface: 'border-blue-500/30 bg-blue-500/[0.04]',
    badge: 'border-blue-500/35 bg-card/92 text-foreground',
    dot: 'bg-blue-500',
  },
  violet: {
    surface: 'border-violet-500/30 bg-violet-500/[0.04]',
    badge: 'border-violet-500/35 bg-card/92 text-foreground',
    dot: 'bg-violet-500',
  },
  amber: {
    surface: 'border-amber-500/30 bg-amber-500/[0.04]',
    badge: 'border-amber-500/35 bg-card/92 text-foreground',
    dot: 'bg-amber-500',
  },
}

const NOTE_TONE_STYLES: Record<
  CanvasStickySceneNode['tone'],
  {
    border: string
    bar: string
    bg: string
    icon: string
  }
> = {
  amber: {
    border: 'border-amber-500/35',
    bar: 'bg-amber-500',
    bg: 'bg-card',
    icon: 'text-amber-500',
  },
  blue: {
    border: 'border-blue-500/35',
    bar: 'bg-blue-500',
    bg: 'bg-card',
    icon: 'text-blue-500',
  },
  emerald: {
    border: 'border-emerald-500/35',
    bar: 'bg-emerald-500',
    bg: 'bg-card',
    icon: 'text-emerald-500',
  },
  slate: {
    border: 'border-border/85',
    bar: 'bg-muted-foreground/60',
    bg: 'bg-card',
    icon: 'text-muted-foreground',
  },
}

export const CanvasSectionView = memo(function CanvasSectionView({
  node,
  selected,
}: {
  node: CanvasSectionSceneNode
  selected: boolean
}) {
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const [renaming, setRenaming] = useState(false)
  const [draftTitle, setDraftTitle] = useState(node.name)

  useEffect(() => {
    if (!renaming) setDraftTitle(node.name)
  }, [node.name, renaming])

  const commitRename = () => {
    setRenaming(false)
    const next = draftTitle.trim()
    if (next && next !== node.name) {
      updateNode(node.id, { name: next })
    } else {
      setDraftTitle(node.name)
    }
  }

  const style = SECTION_ACCENT_STYLES[node.accent] ?? SECTION_ACCENT_STYLES.slate

  return (
    <div
      data-testid={`canvas-section-${node.id}`}
      className={`relative h-full w-full rounded-2xl border-2 border-dashed transition-colors ${style.surface} ${
        selected ? 'ring-2 ring-primary' : ''
      }`}
    >
      {/* Figma-style top-left section title pill */}
      <div className="flex items-center px-3.5 pt-2.5">
        <div
          data-section-header="true"
          onDoubleClick={(e) => {
            e.stopPropagation()
            setDraftTitle(node.name)
            setRenaming(true)
          }}
          className={`inline-flex max-w-[340px] items-center gap-2 rounded-lg border px-2.5 py-1 shadow-xs backdrop-blur-xs ${style.badge}`}
        >
          <span className={`size-2 shrink-0 rounded-full ${style.dot}`} aria-hidden />
          <FolderKanban className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {renaming ? (
            <input
              type="text"
              value={draftTitle}
              autoFocus
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                  commitRename()
                }
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setDraftTitle(node.name)
                  setRenaming(false)
                }
              }}
              className="w-44 bg-transparent text-[12px] font-semibold text-foreground outline-none"
            />
          ) : (
            <span className="truncate text-[12px] font-semibold tracking-tight">
              {node.name}
            </span>
          )}
        </div>
      </div>
    </div>
  )
})

function renderInlineMarkdownTokens(line: string): ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`|\$[A-Z0-9.-]{1,10})/g)
  return parts.map((segment, idx) => {
    if (segment.startsWith('**') && segment.endsWith('**') && segment.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-foreground">
          {segment.slice(2, -2)}
        </strong>
      )
    }
    if (segment.startsWith('`') && segment.endsWith('`') && segment.length > 2) {
      return (
        <code
          key={idx}
          className="rounded border border-border/70 bg-secondary/75 px-1 py-px font-mono text-[10.5px] text-foreground"
        >
          {segment.slice(1, -1)}
        </code>
      )
    }
    if (/^\$[A-Z0-9.-]{1,10}$/.test(segment)) {
      return (
        <span
          key={idx}
          className="rounded bg-primary/12 px-1 py-px font-mono text-[10.5px] font-semibold text-primary"
        >
          {segment}
        </span>
      )
    }
    return <span key={idx}>{segment}</span>
  })
}

export const CanvasNoteView = memo(function CanvasNoteView({
  node,
  selected,
}: {
  node: CanvasStickySceneNode
  selected: boolean
}) {
  const { t } = useTranslation()
  const updateNode = useTradingCanvasStore((s) => s.updateNode)
  const [editingBody, setEditingBody] = useState(false)

  const tone = NOTE_TONE_STYLES[node.tone] ?? NOTE_TONE_STYLES.amber
  const markdownText = node.text?.characters ?? ''
  const lines = markdownText.split('\n')

  return (
    <div
      data-testid={`canvas-note-${node.id}`}
      className={`group relative flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border shadow-sm ${tone.border} ${tone.bg} ${
        selected ? 'ring-2 ring-primary' : ''
      }`}
    >
      {/* Top Accent Bar */}
      <div className={`h-1.5 w-full shrink-0 ${tone.bar}`} aria-hidden />

      {/* Title Row */}
      <div className="flex h-8.5 shrink-0 items-center gap-1.5 border-b border-border/60 bg-secondary/30 px-2.5">
        <StickyNote className={`size-3.5 shrink-0 ${tone.icon}`} aria-hidden />
        <input
          type="text"
          value={node.name}
          placeholder={t('canvas.noteTitlePlaceholder')}
          aria-label={t('canvas.noteTitlePlaceholder')}
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => updateNode(node.id, { name: e.target.value })}
          className="min-w-0 flex-1 bg-transparent text-[12px] font-semibold text-foreground outline-none placeholder:text-muted-foreground/65"
        />
      </div>

      {/* Markdown Body / Inline Editor */}
      {editingBody ? (
        <textarea
          value={markdownText}
          placeholder={t('canvas.noteBodyPlaceholder')}
          autoFocus
          data-canvas-scrollable="true"
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onChange={(e) =>
            updateNode(node.id, { text: { characters: e.target.value } })
          }
          onBlur={() => setEditingBody(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
              e.stopPropagation()
              setEditingBody(false)
            }
          }}
          className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-[11.5px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60"
        />
      ) : (
        <div
          data-canvas-scrollable="true"
          onDoubleClick={(e) => {
            e.stopPropagation()
            setEditingBody(true)
          }}
          className="relative min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3 text-[11.5px] leading-relaxed text-muted-foreground"
        >
          {markdownText.trim().length === 0 ? (
            <span className="italic text-muted-foreground/60">
              {t('canvas.noteBodyPlaceholder')}
            </span>
          ) : (
            lines.map((rawLine, idx) => {
              const trimmed = rawLine.trim()
              if (!trimmed) return <div key={idx} className="h-1" />
              const bulletMatch = /^[-*•]\s+(.*)$/.exec(trimmed)
              if (bulletMatch) {
                return (
                  <div key={idx} className="flex items-start gap-2">
                    <span
                      className={`mt-1.5 size-1.5 shrink-0 rounded-full ${tone.bar}`}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      {renderInlineMarkdownTokens(bulletMatch[1]!)}
                    </span>
                  </div>
                )
              }
              return (
                <p key={idx} className="text-foreground/90">
                  {renderInlineMarkdownTokens(trimmed)}
                </p>
              )
            })
          )}

          <span className="pointer-events-none absolute right-2.5 bottom-2 rounded border border-border/70 bg-popover/90 px-2 py-0.5 text-[9.5px] font-medium text-muted-foreground opacity-0 shadow-xs transition-opacity group-hover:opacity-100">
            {t('canvas.doubleClickEditNote')}
          </span>
        </div>
      )}
    </div>
  )
})
