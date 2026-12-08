import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ScriptDatafeedStore,
  canonicalAssetKey,
  normalizeAndValidateEntryPath,
} from './script-store.js'

describe('ScriptDatafeedStore', () => {
  let dir: string
  let filePath: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-script-store-'))
    filePath = join(dir, 'datafeeds.json')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('validates and normalizes workspace-relative entry paths', () => {
    expect(normalizeAndValidateEntryPath('./datafeeds/eastmoney.ts', dir)).toBe('datafeeds/eastmoney.ts')
    expect(normalizeAndValidateEntryPath('feeds\\sub\\feed.py', dir)).toBe('feeds/sub/feed.py')
    expect(() => normalizeAndValidateEntryPath('/etc/passwd', dir)).toThrow(/relative/)
    expect(() => normalizeAndValidateEntryPath('../escape.ts', dir)).toThrow(/Workspace root/)
    expect(() => normalizeAndValidateEntryPath('feeds/../../escape.ts', dir)).toThrow(/Workspace root/)
  })

  it('persists multi-workspace sources and asset bindings atomically', async () => {
    const store = new ScriptDatafeedStore(filePath)
    await store.load()
    expect(store.listSourcesSync()).toEqual([])

    const srcA = await store.upsertSource({
      id: 'eastmoney-a',
      workspaceId: 'ws-a',
      entry: 'datafeeds/eastmoney.ts',
      displayName: 'Eastmoney Custom',
    })
    const srcB = await store.upsertSource({
      id: 'polymarket-py',
      workspaceId: 'ws-b',
      entry: 'feeds/poly.py',
      runtime: 'python',
    })
    expect(srcA.enabled).toBe(true)
    expect(srcB.workspaceId).toBe('ws-b')

    const binding = await store.upsertBinding({
      assetClass: 'equity',
      symbol: '600519.SH',
      sourceId: 'eastmoney-a',
      nativeSymbol: '1.600519',
    })
    expect(binding.assetKey).toBe(canonicalAssetKey('equity', '600519.SH'))

    // Reload from disk in a fresh instance
    const reloaded = new ScriptDatafeedStore(filePath)
    await reloaded.load()
    expect(reloaded.listSourcesSync().map((s) => s.id)).toEqual(['eastmoney-a', 'polymarket-py'])
    expect(reloaded.resolveBindingSync('equity', '600519.sh')).toMatchObject({
      sourceId: 'eastmoney-a',
      nativeSymbol: '1.600519',
    })

    const raw = JSON.parse(await readFile(filePath, 'utf8'))
    expect(raw.schemaVersion).toBe(1)

    const removed = await reloaded.removeSource('eastmoney-a', { removeBindings: true })
    expect(removed).toEqual({ removed: true, removedBindings: 1 })
    expect(reloaded.resolveBindingSync('equity', '600519.SH')).toBeNull()
  })

  it('rejects invalid source ids', async () => {
    const store = new ScriptDatafeedStore(filePath)
    await expect(store.upsertSource({
      id: 'bad|id',
      workspaceId: 'ws-a',
      entry: 'feed.ts',
    })).rejects.toThrow(/Invalid source id/)
  })
})
