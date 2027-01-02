import { pathToFileURL } from 'node:url'

const markets = [
  { network: 'ethereum', chainId: 1, asset: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', pool: '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2' },
  { network: 'base', chainId: 8453, asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', pool: '0xa238dd80c259a72e81d7e4664a9801593f98d1c5' },
]

export async function snapshots(request = fetch, now = Date.now) {
  return Promise.all(markets.map(async ({ network, chainId, asset, pool }) => {
    const source = 'https://www.bitpont.com/earn/' + network + '/aave/usdc/'
    const unavailable = { network, source, status: 'unavailable' }
    try {
      const response = await request('https://www.bitpont.com/api/v1/read/aave.reserve?network=' + network, {
        redirect: 'error', signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) return unavailable
      const { state, resource, freshness, data: d } = await response.json()
      if (state !== 'available' || resource !== 'aave.reserve' || freshness !== 'observed'
        || d?.chainId !== chainId || d.asset !== asset || d.pool !== pool || d.decimals !== 6
        || !Number.isSafeInteger(d.blockTimestampMs)
        || ![d.apy, d.variableBorrowApr].every(n => Number.isFinite(n) && n >= 0)
        || ![d.active, d.paused, d.frozen, d.borrowEnabled].every(flag => typeof flag === 'boolean')
        || typeof d.liquidity !== 'string' || !/^\d{1,78}$/.test(d.liquidity)) return unavailable

      const age = now() - d.blockTimestampMs
      if (age < -30000 || age > 300000) return { network, source, status: 'stale' }
      // Avoid rounding large six-decimal token amounts through a floating-point conversion.
      const units = d.liquidity.padStart(7, '0')
      return {
        network, source, status: 'observed', observedAt: new Date(d.blockTimestampMs).toISOString(),
        supplyApyPct: d.apy, variableBorrowAprPct: d.variableBorrowApr,
        availableUsdc: units.slice(0, -6) + '.' + units.slice(-6),
        active: d.active, paused: d.paused, frozen: d.frozen, borrowEnabled: d.borrowEnabled,
      }
    } catch {
      return unavailable
    }
  }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await snapshots()))
}
