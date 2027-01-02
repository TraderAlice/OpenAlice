#!/usr/bin/env node
/**
 * Zero-dependency stdio <-> Streamable HTTP MCP relay for ACP agents that do
 * not advertise `mcpCapabilities.http: true`.
 *
 * Usage: node openalice-mcp-stdio.mjs <http://127.0.0.1:PORT/mcp[/wsId]>
 */

import { createInterface } from 'node:readline'

const endpoint = process.argv[2]?.trim()
if (!endpoint) {
  process.stderr.write('[openalice-mcp-stdio] missing HTTP MCP endpoint URL\n')
  process.exit(1)
}

let sessionId = null

async function forwardJsonLine(rawLine) {
  const trimmed = rawLine.trim()
  if (!trimmed) return
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }
  if (sessionId) headers['Mcp-Session-Id'] = sessionId

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: trimmed,
  })

  const returnedSession = res.headers.get('mcp-session-id')
  if (returnedSession) sessionId = returnedSession

  if (res.status === 202 || res.status === 204) return

  const contentType = res.headers.get('content-type') ?? ''
  const text = await res.text()
  if (!text.trim()) return

  if (contentType.includes('text/event-stream')) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const dataLines = []
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
      }
      const payload = dataLines.join('\n').trim()
      if (payload) process.stdout.write(`${payload}\n`)
    }
    return
  }

  for (const line of text.split(/\r?\n/)) {
    const clean = line.trim()
    if (clean) process.stdout.write(`${clean}\n`)
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
let chain = Promise.resolve()
rl.on('line', (line) => {
  chain = chain.then(() => forwardJsonLine(line)).catch((err) => {
    process.stderr.write(`[openalice-mcp-stdio] ${err instanceof Error ? err.message : String(err)}\n`)
  })
})
rl.on('close', () => {
  void chain.finally(() => process.exit(0))
})
