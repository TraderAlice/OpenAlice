// Run with node scripts/test-studio-disconnect.mjs and the release Bun on PATH.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'

const host = '127.0.0.1'
const file = fileURLToPath(import.meta.url)

if (process.argv[2] === 'gateway') {
  const { attachHarnessSurfaceWS } = await import('../src/webui/harness-surface-proxy.ts')
  const gateway = createServer((_req, res) => res.end(String(process.pid)))
  attachHarnessSurfaceWS(gateway, { resolveHost: () => ({ host, port: Number(process.argv[3]), generation: 1 }) })
  gateway.listen(0, host, () => console.log(gateway.address().port))
} else {
  const upstream = new WebSocketServer({ host, port: 0 })
  await once(upstream, 'listening')
  const child = spawn('bun', [file, 'gateway', String(upstream.address().port)], { stdio: ['ignore', 'pipe', 'inherit'] })
  const timeout = setTimeout(() => { child.kill(); process.exit(1) }, 30000)
  try {
    const [port] = await once(createInterface({ input: child.stdout }), 'line')
    const health = async () => {
      const response = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(2000) })
      assert.equal(response.status, 200)
      assert.equal(await response.text(), String(child.pid))
      assert.equal(child.exitCode, null)
    }
    await health()
    for (let i = 0; i < 25; i++) {
      for (const mode of ['disconnect', 'refresh', 'upstream', 'client-loss', 'upstream-loss', 'no-code']) {
        const accepted = once(upstream, 'connection')
        const client = new WebSocket(`ws://${host}:${port}/events`)
        const [[peer]] = await Promise.all([accepted, once(client, 'open')])
        const ready = once(client, 'message')
        peer.send('ready')
        assert.equal((await ready)[0].toString(), 'ready')
        const closed = Promise.all([once(client, 'close'), once(peer, 'close')])
        if (mode === 'disconnect') client.close(1000, '完成')
        if (mode === 'refresh') client.close(1001, 'refresh')
        if (mode === 'upstream') peer.close(4001, 'bye')
        if (mode === 'client-loss') client.terminate()
        if (mode === 'upstream-loss') peer.terminate()
        if (mode === 'no-code') client.close()
        const [down, up] = await closed
        await health()
        if (mode === 'disconnect') assert.deepEqual([up[0], up[1].toString()], [1000, '完成'])
        if (mode === 'refresh') assert.deepEqual([up[0], up[1].toString()], [1001, 'refresh'])
        if (mode === 'upstream') assert.deepEqual([down[0], down[1].toString()], [4001, 'bye'])
      }
    }
    console.log(`150 disconnects passed, 151 health checks, PID ${child.pid}`)
  } finally {
    clearTimeout(timeout)
    child.kill()
    upstream.close()
  }
}
