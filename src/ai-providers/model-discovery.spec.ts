import { afterEach, expect, it, vi } from 'vitest'
import { discoverModels } from './model-discovery.js'

afterEach(() => vi.unstubAllGlobals())

it('reads exact OpenAI-compatible IDs without generation or returning credentials', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ data: [{ id: 'private/model-1' }, { id: 'private/model-1' }] }))
  vi.stubGlobal('fetch', fetcher)
  expect(await discoverModels({ wireShape: 'openai-responses', baseUrl: 'https://gateway.test/v1/', apiKey: 'secret' }))
    .toEqual([{ id: 'private/model-1', label: 'private/model-1' }])
  expect(String(fetcher.mock.calls[0]![0])).toBe('https://gateway.test/v1/models')
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer secret' }, redirect: 'error' })
})

it('paginates Anthropic models and accepts a base URL already ending in v1', async () => {
  const urls: string[] = []
  const fetcher = vi.fn(async (url: URL) => {
    urls.push(String(url))
    return Response.json(url.searchParams.has('after_id')
      ? { data: [{ id: 'second', display_name: 'Second' }], has_more: false }
      : { data: [{ id: 'first' }], has_more: true, last_id: 'first' })
  })
  vi.stubGlobal('fetch', fetcher)
  expect(await discoverModels({ wireShape: 'anthropic', baseUrl: 'https://anthropic.test/v1/', apiKey: 'key' }))
    .toEqual([{ id: 'first', label: 'first' }, { id: 'second', label: 'Second' }])
  expect(urls).toEqual(['https://anthropic.test/v1/models?limit=1000', 'https://anthropic.test/v1/models?limit=1000&after_id=first'])
})

it('paginates Google and excludes models without text generation', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => Response.json(url.searchParams.has('pageToken')
    ? { models: [{ name: 'models/gemini-test', displayName: 'Gemini', supportedGenerationMethods: ['generateContent'] }] }
    : { models: [{ name: 'models/embed', supportedGenerationMethods: ['embedContent'] }], nextPageToken: 'next' })))
  expect(await discoverModels({ wireShape: 'google-generative-ai', apiKey: 'key' })).toEqual([{ id: 'gemini-test', label: 'Gemini' }])
})

it('rejects malformed, repeated-page and failed responses without exposing provider error bodies', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: 'secret-key' }, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ surprise: [] }))
    .mockImplementation(() => Promise.resolve(Response.json({ data: [], has_more: true, last_id: 'same' })))
  vi.stubGlobal('fetch', fetcher)
  const input = { wireShape: 'anthropic' as const, apiKey: 'key' }
  await expect(discoverModels(input)).rejects.toThrow('Model API returned HTTP 401')
  await expect(discoverModels(input)).rejects.toThrow('invalid model list')
  await expect(discoverModels(input)).rejects.toThrow('repeated a page cursor')
  await expect(discoverModels({ ...input, baseUrl: 'file:///private' })).rejects.toThrow('Invalid model API endpoint')
})

it('carries normalized capabilities through transport pagination, stripping unrecognized response data', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: [{ id: 'private', context_length: 64000, supported_parameters: ['reasoning'], secret: 'never-persist' }] })))
  expect(await discoverModels({ wireShape: 'openai-chat', apiKey: 'fixture' })).toEqual([
    { id: 'private', label: 'private', semantics: { contextWindow: 64000, reasoning: { supported: true } } },
  ])
})

it('rejects an error on a later page instead of returning a partial catalog', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'first' }], has_more: true, last_id: 'first' }))
    .mockResolvedValueOnce(Response.json({ data: [], error: { message: 'private detail' } })))
  await expect(discoverModels({ wireShape: 'anthropic', apiKey: 'key' }))
    .rejects.toThrow(/^Model API returned an invalid model list$/)
})

it('accepts null errors but rejects error envelopes containing rows', async () => {
  const input = { wireShape: 'openai-chat' as const, apiKey: 'key' }
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [], error: null }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: 'old' }], error: 'unavailable' })))
  await expect(discoverModels(input)).resolves.toEqual([])
  await expect(discoverModels(input)).rejects.toThrow('invalid model list')
})

it('uses the same row for the label and capabilities of a repeated model ID', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ data: [
    { id: 'shared', name: 'First', context_length: 2048 },
    { id: 'shared', name: 'Second', context_length: 8192 },
  ] })))
  expect(await discoverModels({ wireShape: 'openai-chat', apiKey: 'key' })).toEqual([
    { id: 'shared', label: 'Second', semantics: { contextWindow: 8192 } },
  ])
})

it('uses the generating Google row even when an excluded row has the same name', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ models: [
    { name: 'models/shared', supportedGenerationMethods: ['embedContent'], inputTokenLimit: 512 },
    { name: 'models/shared', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 8192 },
  ] })))
  expect(await discoverModels({ wireShape: 'google-generative-ai', apiKey: 'key' })).toEqual([
    { id: 'shared', label: 'shared', semantics: { contextWindow: 8192 } },
  ])
})
