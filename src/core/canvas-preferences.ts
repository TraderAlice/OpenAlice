/**
 * AliceProject-scoped Trading Canvas v2 persistence (`$OPENALICE_HOME/data/canvases.json`).
 *
 * Stores multi-page Figma/FigJam-compatible SceneGraph documents (`CanvasDocumentV2`,
 * `schemaVersion: 2`) atomically (`0o600` tmp+rename) behind a serialized write queue,
 * with lossless automatic migration from legacy v1 payloads, monotonic `revision`
 * tracking, and an in-process pub/sub stream for live UI <-> Agent SSE sync.
 */

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import {
  countPageSceneNodes,
  migrateToCanvasDocumentV2,
  type CanvasDocumentV2,
  type CanvasPageNode,
  type CanvasViewport,
  type CanvasViewportCommand,
  type SceneNode,
} from '../domain/canvas/scene-graph.js'
import { dataPath } from './paths.js'

export type {
  CanvasDocumentV2,
  CanvasPageNode,
  CanvasViewport,
  CanvasViewportCommand,
  SceneNode,
}

export type CanvasDocumentRecord = CanvasDocumentV2

export const MAX_CANVAS_PAGES = 30
export const MAX_CANVAS_NODES_PER_PAGE = 500

const finiteNumberSchema = z.number().refine(Number.isFinite, {
  message: 'Expected a finite number',
})

const nonEmptyIdSchema = z.string().trim().min(1).max(128)
const nonEmptyNameSchema = z.string().trim().min(1).max(200)

export const canvasViewportSchema = z.object({
  x: finiteNumberSchema,
  y: finiteNumberSchema,
  zoom: finiteNumberSchema.refine((v) => v > 0, {
    message: 'Viewport zoom must be positive',
  }),
})

export const canvasViewportCommandSchema = z.object({
  id: z.string().trim().min(1).max(128),
  type: z.enum(['SCROLL_AND_ZOOM_INTO_VIEW', 'SET_VIEWPORT']),
  pageId: nonEmptyIdSchema,
  nodeIds: z.array(z.string().trim().min(1).max(128)).readonly().optional(),
  viewport: canvasViewportSchema.optional(),
  issuedAt: z.string().min(1),
})

// Recursive SceneNode schema (validates structural invariants & allows typed extensions)
export const sceneNodeSchema: z.ZodType<Record<string, unknown>> = z.lazy(() =>
  z
    .object({
      id: nonEmptyIdSchema,
      type: z.enum(['SECTION', 'FRAME', 'INSTANCE', 'STICKY', 'TEXT', 'CONNECTOR']),
      name: z.string().max(300),
      x: finiteNumberSchema,
      y: finiteNumberSchema,
      width: finiteNumberSchema,
      height: finiteNumberSchema,
      children: z.array(sceneNodeSchema).optional(),
    })
    .passthrough()
    .superRefine((node, ctx) => {
      if ((node.type === 'SECTION' || node.type === 'FRAME') && !Array.isArray(node.children)) {
        ctx.addIssue({
          code: 'custom',
          message: `${node.type} node "${node.id}" must include a children array`,
        })
      }
    }),
)

export const canvasPageV2Schema = z
  .object({
    id: nonEmptyIdSchema,
    type: z.literal('CANVAS'),
    name: nonEmptyNameSchema,
    viewport: canvasViewportSchema,
    selection: z.array(z.string()).optional(),
    children: z.array(sceneNodeSchema),
  })
  .superRefine((page, ctx) => {
    const total = countPageSceneNodes(page.children as unknown as SceneNode[])
    if (total > MAX_CANVAS_NODES_PER_PAGE) {
      ctx.addIssue({
        code: 'custom',
        message: `Page "${page.id}" has ${total} scene nodes (max ${MAX_CANVAS_NODES_PER_PAGE})`,
      })
    }
  })

export const canvasDocumentV2InputSchema = z.object({
  schemaVersion: z.literal(2),
  id: nonEmptyIdSchema.optional(),
  type: z.literal('DOCUMENT'),
  name: nonEmptyNameSchema.optional(),
  revision: finiteNumberSchema
    .refine((v) => v >= 1, { message: 'Document revision must be >= 1' })
    .optional(),
  activePageId: nonEmptyIdSchema,
  children: z.array(canvasPageV2Schema).min(1).max(MAX_CANVAS_PAGES),
  lastViewportCommand: canvasViewportCommandSchema.nullable().optional(),
  updatedAt: z.string().min(1).optional(),
})

const legacyCanvasPageV1Schema = z.object({
  id: nonEmptyIdSchema,
  name: nonEmptyNameSchema,
  viewport: canvasViewportSchema,
  nodes: z.array(z.record(z.string(), z.unknown())).max(MAX_CANVAS_NODES_PER_PAGE),
})

export const legacyCanvasDocumentV1Schema = z.object({
  version: z.literal(1),
  activePageId: nonEmptyIdSchema,
  pages: z.array(legacyCanvasPageV1Schema).min(1).max(MAX_CANVAS_PAGES),
  updatedAt: z.string().min(1).optional(),
})

export const canvasDocumentSchema = z
  .union([canvasDocumentV2InputSchema, legacyCanvasDocumentV1Schema])
  .transform((raw, ctx): CanvasDocumentV2 => {
    const migrated = migrateToCanvasDocumentV2(raw)
    if (!migrated) {
      ctx.addIssue({
        code: 'custom',
        message: 'Failed to normalize canvas document to SceneGraph v2',
      })
      return z.NEVER
    }
    if (migrated.children.length < 1 || migrated.children.length > MAX_CANVAS_PAGES) {
      ctx.addIssue({
        code: 'custom',
        message: `Canvas document must have between 1 and ${MAX_CANVAS_PAGES} pages`,
      })
      return z.NEVER
    }
    for (const page of migrated.children) {
      const count = countPageSceneNodes(page.children)
      if (count > MAX_CANVAS_NODES_PER_PAGE) {
        ctx.addIssue({
          code: 'custom',
          message: `Page "${page.id}" exceeds ${MAX_CANVAS_NODES_PER_PAGE} scene nodes (${count})`,
        })
        return z.NEVER
      }
    }
    return {
      ...migrated,
      lastViewportCommand: migrated.lastViewportCommand ?? null,
    }
  })

export const canvasWritePayloadSchema = z.union([
  canvasDocumentSchema,
  z.object({ document: canvasDocumentSchema }).transform((v) => v.document),
])

export type CanvasWriteInput = z.input<typeof canvasWritePayloadSchema>

export type CanvasPreferencesResult =
  | { readonly exists: false; readonly document: null }
  | { readonly exists: true; readonly document: CanvasDocumentV2 }

export type CanvasUpdateSource = 'ui' | 'agent'

export interface CanvasUpdateEvent {
  readonly revision: number
  readonly activePageId: string
  readonly updatedAt: string
  readonly source: CanvasUpdateSource
  readonly viewportCommand: CanvasViewportCommand | null
}

export interface WriteCanvasPreferencesOptions {
  readonly source?: CanvasUpdateSource
}

type CanvasUpdateListener = (event: CanvasUpdateEvent) => void

const canvasUpdateListeners = new Set<CanvasUpdateListener>()

export function subscribeCanvasUpdates(listener: CanvasUpdateListener): () => void {
  canvasUpdateListeners.add(listener)
  return () => {
    canvasUpdateListeners.delete(listener)
  }
}

function emitCanvasUpdate(event: CanvasUpdateEvent): void {
  for (const listener of [...canvasUpdateListeners]) {
    try {
      listener(event)
    } catch {
      // Isolate listener errors from persistence commits
    }
  }
}

export function canvasPreferencesPath(): string {
  return dataPath('canvases.json')
}

export async function readCanvasPreferences(
  path = canvasPreferencesPath(),
): Promise<CanvasPreferencesResult> {
  try {
    const raw = await readFile(path, 'utf8')
    const parsed = canvasWritePayloadSchema.safeParse(JSON.parse(raw))
    if (!parsed.success) {
      return { exists: false, document: null }
    }
    return {
      exists: true,
      document: parsed.data,
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, document: null }
    }
    return { exists: false, document: null }
  }
}

let writeSeq = 0

async function atomicWriteJson(path: string, data: CanvasDocumentV2): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  writeSeq += 1
  const temp = `${path}.${process.pid}.${Date.now()}.${writeSeq}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    })
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

let mutationQueue: Promise<unknown> = Promise.resolve()

export function writeCanvasPreferences(
  doc: CanvasWriteInput,
  path = canvasPreferencesPath(),
  options?: WriteCanvasPreferencesOptions,
): Promise<{ readonly exists: true; readonly document: CanvasDocumentV2 }> {
  const incoming = canvasWritePayloadSchema.parse(doc)
  const isDefaultPath = path === canvasPreferencesPath()
  const source: CanvasUpdateSource = options?.source ?? 'ui'

  const run = mutationQueue.catch(() => undefined).then(async () => {
    const existing = await readCanvasPreferences(path)
    const prev = existing.exists ? existing.document : null
    const revision = Math.max((prev?.revision ?? 0) + 1, incoming.revision || 1)
    const saved: CanvasDocumentV2 = {
      ...incoming,
      revision,
      lastViewportCommand: incoming.lastViewportCommand ?? null,
      updatedAt: new Date().toISOString(),
    }
    await atomicWriteJson(path, saved)
    if (isDefaultPath) {
      emitCanvasUpdate({
        revision: saved.revision,
        activePageId: saved.activePageId,
        updatedAt: saved.updatedAt,
        source,
        viewportCommand: saved.lastViewportCommand ?? null,
      })
    }
    return { exists: true as const, document: saved }
  })
  mutationQueue = run
  return run
}
