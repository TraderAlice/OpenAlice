import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChildProcess } from 'node:child_process'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))
vi.mock('./keyboard-input-source.js', () => ({ readKeyboardInputSourceId: vi.fn() }))

import { cancelOpenAliceWebRequests, fetchAliceWebRequest, handleOpenAliceIpcMessage } from './ipc.js'

afterEach(() => cancelOpenAliceWebRequests('test cleanup'))

function answerRequest(reply: { status: number; headers: [string, string][]; body: Buffer }): Promise<Response> {
  const send = vi.fn((_message: { id: string }) => true)
  const child = { connected: true, send } as unknown as ChildProcess
  const response = fetchAliceWebRequest(new Request('app://openalice/api/inbox/history'), child)
  const { id } = send.mock.calls[0]![0]
  handleOpenAliceIpcMessage({ type: 'openalice:web:response', id, statusText: '', ...reply })
  return response
}

describe('Electron Alice IPC web responses', () => {
  // Alice sends every body as a Buffer, so a bodyless response arrives as an
  // empty buffer. The Response constructor rejects any non-null body for these.
  it.each([204, 205, 304])('delivers a bodyless %i response', async (status) => {
    const response = await answerRequest({
      status,
      headers: [['etag', 'W/"abc"']],
      body: Buffer.alloc(0),
    })

    expect(response.status).toBe(status)
    expect(response.body).toBeNull()
    expect(response.headers.get('etag')).toBe('W/"abc"')
  })

  it('keeps the body of an ordinary response', async () => {
    const response = await answerRequest({
      status: 200,
      headers: [['content-type', 'application/json']],
      body: Buffer.from('{"entries":[]}'),
    })

    expect(await response.json()).toEqual({ entries: [] })
  })
})
