import assert from 'node:assert/strict'
import { test } from 'node:test'
import { snapshots } from '../default/skills/market-data/scripts/usdc-reserves.mjs'

const now = () => 1000000
function reserve(change = {}) {
  return Response.json({
    resource: 'aave.reserve', state: 'available', freshness: 'observed',
    data: {
      chainId: 8453, asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      pool: '0xa238dd80c259a72e81d7e4664a9801593f98d1c5', decimals: 6,
      blockTimestampMs: now(), apy: 0, variableBorrowApr: 4.2,
      active: true, paused: false, frozen: true, borrowEnabled: false,
      liquidity: '9007199254740993', ...change,
    },
  })
}

test('retains a zero rate and exact USDC when one request times out', async () => {
  const calls = []
  const [eth, base] = await snapshots(async (url, init) => {
    calls.push([url, init.redirect])
    if (url.endsWith('ethereum')) throw new Error('timeout')
    return reserve()
  }, now)
  assert.deepEqual(calls, ['ethereum', 'base'].map(n => ['https://www.bitpont.com/api/v1/read/aave.reserve?network=' + n, 'error']))
  assert.equal(eth.status, 'unavailable')
  assert.equal(base.availableUsdc, '9007199254.740993')
  assert.equal(base.supplyApyPct, 0)
  assert.equal(base.variableBorrowAprPct, 4.2)
  assert.equal(base.frozen, true)
})

test('drops rates for wrong networks, contracts, units and invalid flags', async () => {
  for (const change of [{ asset: 'other' }, { pool: 'other' }, { decimals: 18 }, { paused: null }, { liquidity: -1 }, { apy: null }]) {
    const [, base] = await snapshots(() => reserve(change), now)
    assert.equal(base.status, 'unavailable')
    assert.ok(!('supplyApyPct' in base))
  }
  const [eth, base] = await snapshots(() => reserve({ liquidity: '1' }), now)
  assert.equal(eth.status, 'unavailable')
  assert.equal(base.availableUsdc, '0.000001')
})

test('reports stale observations and HTTP errors without fabricated balances', async () => {
  for (const blockTimestampMs of [now() - 300001, now() + 30001]) {
    const [eth, base] = await snapshots(url => url.endsWith('base')
      ? reserve({ blockTimestampMs }) : new Response(null, { status: 503 }), now)
    assert.equal(eth.status, 'unavailable')
    assert.equal(base.status, 'stale')
    assert.ok(!('availableUsdc' in base))
  }
})
