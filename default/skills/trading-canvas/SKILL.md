---
name: trading-canvas
description: >
  Inspect and programmatically design the spatial OpenAlice Trading Canvas using
  the Figma / FigJam Plugin API (`figma.*`) via `alice canvas context` and
  `alice canvas use` (or MCP `get_canvas_context` / `use_canvas`). Use when the
  user wants to build, organize, annotate, link, or navigate multi-asset K-line
  desks, Auto-Layout grids, Scanners, Heatmaps, Sticky theses, or causal
  Connectors on the Trading Canvas.
---

# Spatial Trading Canvas — `alice canvas` & `figma.*`

OpenAlice's Trading Canvas is a live Figma/FigJam-compatible infinite spatial
workbench (`SceneGraph v2`). Changes committed via `alice canvas use` (or MCP
`use_canvas`) stream instantaneously over SSE to open browser tabs—complete with
undo history (`⌘Z`) and smooth viewport fly-to animations.

## 1. Read Before Writing

Always inspect the active desk first so you avoid overlapping existing cards and
know the current page IDs, node IDs, and world coordinates:

```bash
alice canvas context
alice canvas context --page-id page-macro-cross
```

Key coordinate rule:
- Every node's `(x, y)` is **relative to its parent** (`CANVAS` page, `SECTION`, or `FRAME`).
- Children inside an active Auto-Layout `FRAME` (`layoutMode: 'HORIZONTAL' | 'VERTICAL'`) have their `(x, y)` computed automatically by the deterministic Auto-Layout solver.
- `alice canvas context` reports both `relative: { x, y }` and `world: { x, y, width, height }` for every visible node.

## 2. Market Component Library (`INSTANCE`)

Import built-in live market widgets via `figma.importComponentByKey(key)` (or
shorthand `figma.createKline(symbol, props)` / `figma.createInstance(key, props)`):

| Component Key | Aliases | Default Size | `setProperties(...)` Fields |
| :--- | :--- | :--- | :--- |
| `market.kline` | `kline` | `460 × 280` | `symbol`, `name`, `assetClass` (`equity`\|`crypto`\|`currency`\|`commodity`), `barId`, `interval` (`5m`\|`15m`\|`1h`\|`4h`\|`1d`), `showMa20`, `channel` (`none`\|`emerald`\|`blue`\|`violet`\|`amber`), `draftOrderPrice`, `draftOrderSide` (`BUY`\|`SELL`) |
| `market.scanner` | `scanner` | `360 × 430` | `preset` (`active`\|`gainers`\|`losers`\|`crypto`\|`cn_ashares`\|`watchlist`), `channel` |
| `market.heatmap` | `heatmap` | `400 × 380` | `lens` (`sectors`\|`movers`\|`cross_asset`), `channel` |
| `market.wire` | `wire` | `360 × 360` | `onlyImportant` (`boolean`), `channel` |

> **Color Channels**: Linking a `market.scanner` or `market.heatmap` and one or
> more `market.kline` cards to the same `channel` (e.g. `'emerald'`) lets the
> trader click any row in the Scanner to broadcast that ticker into the linked
> K-line frames.

## 3. Copy-Pasteable `figma.*` Recipes

### Recipe A: Build an Auto-Layout K-Line Grid + Scanner + Causal Thesis Connectors

```bash
alice canvas use --description "Create AI Semis & Power breakout desk" --code "$(cat <<'EOF'
const page = figma.createPage('AI Semis & Power')
await figma.setCurrentPageAsync(page)

// 1. Free canvas title heading
const title = figma.createText()
title.characters = 'AI Compute & Grid Bottleneck Desk'
title.fontSize = 28
title.fontName = { family: 'Inter', style: 'Bold' }
title.tone = 'emerald'
title.x = 40
title.y = 0

// 2. Outer Section container
const section = figma.createSection()
section.name = 'Core Compute Watchlist'
section.x = 40
section.y = 60
section.resize(1020, 700)
section.accent = 'emerald'

// 3. Auto-Layout Wrap Grid (2 columns of 460x280 K-lines inside 980px width)
const grid = figma.createFrame()
grid.name = 'Auto-Layout Focus Grid'
grid.x = 20
grid.y = 50
grid.resize(980, 620)
grid.layoutMode = 'HORIZONTAL'
grid.layoutWrap = 'WRAP'
grid.itemSpacing = 20
grid.counterAxisSpacing = 20
grid.padding = 20
grid.primaryAxisSizingMode = 'FIXED'
grid.counterAxisSizingMode = 'AUTO'
grid.accent = 'emerald'
section.appendChild(grid)

const nvda = figma.createKline('NVDA', {
  interval: '4h',
  channel: 'emerald',
  draftOrderPrice: 142.5,
  draftOrderSide: 'BUY',
})
const tsm = figma.createKline('TSM', { interval: '1d' })
const vrt = figma.createKline('VRT', { interval: '1d' })
const wly = figma.createKline('000858.SZ', { interval: '1d' }) // Auto-resolves eastmoney|0.000858
for (const card of [nvda, tsm, vrt, wly]) grid.appendChild(card)

// 4. Right-hand Live Movers Scanner + Thesis Sticky Note
const scanner = figma.createInstance('market.scanner', {
  preset: 'gainers',
  channel: 'emerald',
})
scanner.x = 1100
scanner.y = 60

const thesis = figma.createSticky()
thesis.name = 'Blackwell & Liquid Cooling Thesis'
thesis.tone = 'amber'
thesis.text.characters = [
  '- **NVDA ($142.5 BUY target)**: Rack-scale Blackwell shipment inflection.',
  '- **VRT**: Liquid-cooling backlog tracking hyperscaler capex.',
  '- **Emerald Link**: Click scanner rows to inspect intraday movers.',
].join('\n')
thesis.x = 1100
thesis.y = 530
thesis.resize(360, 230)

// 5. Magnetic FigJam Connectors
const scanLink = figma.createConnector()
scanLink.connectorStart = { endpointNodeId: scanner.id, magnet: 'LEFT' }
scanLink.connectorEnd = { endpointNodeId: nvda.id, magnet: 'RIGHT' }
scanLink.connectorLineType = 'CURVED'
scanLink.text.characters = 'Emerald Broadcast'
scanLink.strokeColor = 'emerald'

const thesisLink = figma.createConnector()
thesisLink.connectorStart = { endpointNodeId: thesis.id, magnet: 'LEFT' }
thesisLink.connectorEnd = { endpointNodeId: vrt.id, magnet: 'RIGHT' }
thesisLink.connectorLineType = 'ELBOWED'
thesisLink.text.characters = 'Power / Cooling Catalyst'
thesisLink.strokeColor = 'amber'

// 6. Select & smoothly fly the user's live browser viewport to the new desk
figma.currentPage.selection = [nvda]
figma.viewport.scrollAndZoomIntoView([section, scanner, thesis])
figma.notify('Created AI Semis & Power desk')

return { pageId: page.id, nvdaId: nvda.id }
EOF
)"
```

### Recipe B: Query & Mutate Existing Nodes Incrementally

Prefer surgical updates over rebuilding entire pages when modifying an existing
desk:

```bash
alice canvas use --description "Append BTC-USD to existing Auto-Layout grid" --code "$(cat <<'EOF'
const grid = figma.currentPage.findOne(n => n.type === 'FRAME' && n.layoutMode !== 'NONE')
const btc = figma.createKline('BTC-USD', { assetClass: 'crypto', interval: '1h', channel: 'blue' })
if (grid) {
  grid.appendChild(btc)
} else {
  btc.x = 80
  btc.y = 80
}
figma.currentPage.selection = [btc]
figma.viewport.scrollAndZoomIntoView([btc])
return { addedId: btc.id, parentType: btc.parent?.type }
EOF
)"
```

## 4. Layout & Sandbox Guidelines

- **Use Auto-Layout `FRAME`s** (`layoutMode = 'HORIZONTAL'`, `layoutWrap = 'WRAP'`, `itemSpacing = 20`, `padding = 20`, `counterAxisSizingMode = 'AUTO'`) whenever placing 2+ K-line cards so cards never overlap.
- **Always call `figma.viewport.scrollAndZoomIntoView([...])`** on newly created or updated focal nodes so the trader's open canvas flies smoothly to your work.
- **Sandbox constraints**: `use_canvas` runs inside an isolated `node:vm` context (3000ms timeout, max 30 pages, max 500 nodes/page, no `fetch`/`fs`/`process`). Fetch any live market data or quant indicators via `alice market` / `traderhub` *first*, then inject your findings, target prices, and thesis notes into `alice canvas use`.
