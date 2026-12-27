/**
 * MCP & CLI Trading Canvas tools (`get_canvas_context` and `use_canvas`).
 *
 * Exposes BOTH:
 * - Global `ToolSet` (`createCanvasTools()`) for `ToolCenter` (`/mcp` + `alice canvas ...` CLI)
 * - Workspace-scoped `WorkspaceToolFactory[]` (`canvasWorkspaceToolFactories`) for `WorkspaceToolCenter` (`/mcp/:wsId`)
 */

import { tool, type Tool } from 'ai'
import { z } from 'zod'
import {
  readCanvasPreferences,
  writeCanvasPreferences,
  type CanvasDocumentV2,
  type CanvasPreferencesResult,
  type WriteCanvasPreferencesOptions,
} from '../core/canvas-preferences.js'
import type { WorkspaceToolFactory } from '../core/workspace-tool-center.js'
import {
  countPageSceneNodes,
  createStarterCanvasDocumentV2,
  flattenPageScene,
  getActiveCanvasPageV2,
} from '../domain/canvas/scene-graph.js'
import { executeFigmaCanvasScript } from '../domain/canvas/figma-sandbox.js'

export const MARKET_COMPONENT_SCHEMAS = [
  {
    key: 'market.kline' as const,
    aliases: ['market/kline', 'kline'],
    name: 'Market K-Line Card',
    defaultSize: { width: 460, height: 280 },
    properties: {
      symbol: 'Ticker string (e.g. "NVDA", "BTC-USD", "000858.SZ", "SPY")',
      name: 'Optional display title (defaults to symbol)',
      assetClass: '"equity" | "crypto" | "currency" | "commodity"',
      barId: 'Optional federated barId (e.g. "yfinance|NVDA", "eastmoney|0.000858")',
      tag: 'Optional badge tag ("US" | "CN-A" | "CRYPTO" | "FX" | "CMDTY")',
      interval: '"5m" | "15m" | "1h" | "4h" | "1d"',
      showMa20: 'boolean (default true)',
      channel: '"none" | "emerald" | "blue" | "violet" | "amber"',
      draftOrderPrice: 'number | null (optional visual order target price line)',
      draftOrderSide: '"BUY" | "SELL" | null',
    },
  },
  {
    key: 'market.scanner' as const,
    aliases: ['market/scanner', 'scanner'],
    name: 'Live Movers Scanner',
    defaultSize: { width: 360, height: 430 },
    properties: {
      preset: '"active" | "gainers" | "losers" | "crypto" | "cn_ashares" | "watchlist"',
      channel: '"none" | "emerald" | "blue" | "violet" | "amber"',
    },
  },
  {
    key: 'market.heatmap' as const,
    aliases: ['market/heatmap', 'heatmap'],
    name: 'Sector & Asset Heatmap',
    defaultSize: { width: 400, height: 380 },
    properties: {
      lens: '"sectors" | "movers" | "cross_asset"',
      channel: '"none" | "emerald" | "blue" | "violet" | "amber"',
    },
  },
  {
    key: 'market.wire' as const,
    aliases: ['market/wire', 'wire'],
    name: 'Market News Wire',
    defaultSize: { width: 360, height: 360 },
    properties: {
      onlyImportant: 'boolean (default false)',
      channel: '"none" | "emerald" | "blue" | "violet" | "amber"',
    },
  },
] as const

export interface CanvasToolsDeps {
  readonly path?: string
  readonly timeoutMs?: number
  readonly readPreferences?: (path?: string) => Promise<CanvasPreferencesResult>
  readonly writePreferences?: (
    doc: CanvasDocumentV2,
    path?: string,
    options?: WriteCanvasPreferencesOptions,
  ) => Promise<{ readonly exists: true; readonly document: CanvasDocumentV2 }>
}

const getCanvasContextInputSchema = z.object({
  pageId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe('Optional page ID to inspect; defaults to the currently active page.'),
})

const useCanvasInputSchema = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      'JavaScript body executed inside an isolated async Figma/FigJam Plugin API sandbox (`figma.*`). Supports top-level `await` and `return`.',
    ),
  description: z
    .string()
    .max(240)
    .optional()
    .describe('Optional concise summary of the spatial canvas mutation.'),
})

export function buildGetCanvasContextTool(deps: CanvasToolsDeps = {}): Tool {
  const readPrefs = deps.readPreferences ?? readCanvasPreferences

  return tool({
    description: [
      'Inspect the current OpenAlice Trading Canvas SceneGraph v2 document.',
      'Returns document revision, pages summary, active (or requested `pageId`) page SceneGraph with both parent-relative and world coordinates, current selection, viewport, and the 4 built-in `market.*` component schemas.',
    ].join(' '),
    inputSchema: getCanvasContextInputSchema,
    execute: async ({ pageId }) => {
      const prefs = await readPrefs(deps.path)
      const doc = prefs.exists ? prefs.document : createStarterCanvasDocumentV2()

      const targetPage = pageId
        ? doc.children.find((p) => p.id === pageId)
        : getActiveCanvasPageV2(doc)

      if (!targetPage) {
        const available = doc.children.map((p) => `${p.id} ("${p.name}")`).join(', ')
        throw new Error(`Unknown canvas page "${pageId}". Available pages: ${available}`)
      }

      const flattened = flattenPageScene(targetPage)

      return {
        ok: true as const,
        persisted: prefs.exists,
        schemaVersion: doc.schemaVersion,
        documentId: doc.id,
        documentName: doc.name,
        revision: doc.revision,
        activePageId: doc.activePageId,
        updatedAt: doc.updatedAt,
        pages: doc.children.map((p) => ({
          id: p.id,
          name: p.name,
          isActive: p.id === doc.activePageId,
          nodeCount: countPageSceneNodes(p.children),
          viewport: p.viewport,
          selection: p.selection ?? [],
        })),
        page: {
          id: targetPage.id,
          name: targetPage.name,
          viewport: targetPage.viewport,
          selection: targetPage.selection ?? [],
          nodeCount: countPageSceneNodes(targetPage.children),
          children: targetPage.children,
          nodes: flattened.map((entry) => ({
            id: entry.node.id,
            type: entry.node.type,
            name: entry.node.name,
            parentId: entry.parentId,
            parentType: entry.parentType,
            depth: entry.depth,
            autoLayoutChild: entry.autoLayoutChild,
            relative: {
              x: entry.node.x,
              y: entry.node.y,
            },
            world: {
              x: entry.worldX,
              y: entry.worldY,
              width: entry.width,
              height: entry.height,
            },
            ...(entry.node.type === 'INSTANCE'
              ? {
                  componentKey: entry.node.componentKey,
                  componentProperties: entry.node.componentProperties,
                }
              : {}),
            ...(entry.node.type === 'FRAME'
              ? {
                  layoutMode: entry.node.layoutMode,
                  layoutWrap: entry.node.layoutWrap,
                  itemSpacing: entry.node.itemSpacing,
                  primaryAxisSizingMode: entry.node.primaryAxisSizingMode,
                  counterAxisSizingMode: entry.node.counterAxisSizingMode,
                  accent: entry.node.accent ?? 'slate',
                }
              : {}),
            ...(entry.node.type === 'SECTION' ? { accent: entry.node.accent } : {}),
            ...(entry.node.type === 'STICKY'
              ? { tone: entry.node.tone, characters: entry.node.text.characters }
              : {}),
            ...(entry.node.type === 'TEXT'
              ? {
                  characters: entry.node.characters,
                  fontSize: entry.node.fontSize,
                  fontWeight: entry.node.fontWeight,
                  tone: entry.node.tone ?? 'foreground',
                }
              : {}),
            ...(entry.node.type === 'CONNECTOR'
              ? {
                  connectorStart: entry.node.connectorStart,
                  connectorEnd: entry.node.connectorEnd,
                  connectorLineType: entry.node.connectorLineType,
                  label: entry.node.text?.characters ?? '',
                  strokeColor: entry.node.strokeColor ?? 'slate',
                }
              : {}),
          })),
        },
        viewport: targetPage.viewport,
        selection: targetPage.selection ?? [],
        lastViewportCommand: doc.lastViewportCommand ?? null,
        components: MARKET_COMPONENT_SCHEMAS,
      }
    },
  })
}

export function buildUseCanvasTool(deps: CanvasToolsDeps = {}): Tool {
  const readPrefs = deps.readPreferences ?? readCanvasPreferences
  const writePrefs = deps.writePreferences ?? writeCanvasPreferences

  return tool({
    description: [
      'Execute Figma Design + FigJam + OpenAlice Market Component Library JavaScript (`figma.*`) against the live Trading Canvas.',
      'Supports `figma.createSection()`, `figma.createFrame()` (Auto-Layout `HORIZONTAL`/`VERTICAL`/`WRAP`), `figma.createKline(symbol, props)`, `figma.importComponentByKey("market.kline"|"market.scanner"|"market.heatmap"|"market.wire")`, `figma.createSticky()`, `figma.createText()`, `figma.createConnector()`, and `figma.viewport.scrollAndZoomIntoView(nodes)`.',
      'Commits atomically and broadcasts live SSE updates + smooth viewport fly-to to open Trading Canvas tabs.',
    ].join(' '),
    inputSchema: useCanvasInputSchema,
    execute: async ({ code, description }) => {
      const prefs = await readPrefs(deps.path)
      const baseDoc = prefs.exists ? prefs.document : createStarterCanvasDocumentV2()

      const result = await executeFigmaCanvasScript(baseDoc, code, {
        ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
      })

      const saved = await writePrefs(result.document, deps.path, { source: 'agent' })
      const activePage = getActiveCanvasPageV2(saved.document)
      const nodeCount = countPageSceneNodes(activePage.children)

      return {
        ok: true as const,
        ...(description ? { description } : {}),
        revision: saved.document.revision,
        activePageId: activePage.id,
        activePageName: activePage.name,
        nodeCount,
        returnValue: result.returnValue,
        notifications: result.notifications,
        logs: result.logs,
        viewportCommand: saved.document.lastViewportCommand ?? null,
      }
    },
  })
}

export function createCanvasTools(deps: CanvasToolsDeps = {}): Record<string, Tool> {
  return {
    get_canvas_context: buildGetCanvasContextTool(deps),
    use_canvas: buildUseCanvasTool(deps),
  }
}

export function createCanvasWorkspaceToolFactories(
  deps: CanvasToolsDeps = {},
): WorkspaceToolFactory[] {
  return [
    {
      name: 'get_canvas_context',
      build: () => buildGetCanvasContextTool(deps),
    },
    {
      name: 'use_canvas',
      build: () => buildUseCanvasTool(deps),
    },
  ]
}

export const canvasWorkspaceToolFactories: WorkspaceToolFactory[] =
  createCanvasWorkspaceToolFactories()
