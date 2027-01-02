import { describe, it, expect } from 'vitest'
import { runScript } from './index.js'
import type { BarService, BarsResult, GetBarsOpts } from '../../market-data/bars/index.js'

/** Mock bar service: close = the given series, OHLCV derived. */
function mockBars(closes: number[], barId = 'yfinance|AAPL'): BarService {
  const bars = closes.map((c, i) => ({
    date: `2024-01-${String(i + 1).padStart(2, '0')}`,
    open: c, high: c + 1, low: c - 1, close: c, volume: 100 + i,
  }))
  return {
    searchBarSources: async () => [],
    getBars: async (_ref: unknown, opts: GetBarsOpts): Promise<BarsResult> => ({
      bars: opts.count ? bars.slice(-opts.count) : bars,
      meta: { symbol: 'AAPL', from: bars[0].date, to: bars[bars.length - 1].date, bars: bars.length, source: 'vendor', sourceId: 'yfinance', barId, provider: 'yfinance', barCapability: 'delayed' },
    }),
  } as unknown as BarService
}

/** Mock bar service whose getBars always rejects — simulates a vendor failure. */
function failingBars(message: string): BarService {
  return {
    searchBarSources: async () => [],
    getBars: async () => { throw new Error(message) },
  } as unknown as BarService
}

const run = (script: string, svc: BarService) => runScript(script, { barService: svc })

describe('calc-v2 evaluator', () => {
  it('computes SMA over a bound series', async () => {
    const r = await run(`s = bars("yfinance|AAPL", "1d", asset="equity")\nsma(s.close, 3)`, mockBars([1, 2, 3, 4, 5]))
    expect(r.error).toBeUndefined()
    expect(r.value).toBe(4) // (3+4+5)/3
  })

  it('indexes the latest / n-back value', async () => {
    const svc = mockBars([1, 2, 3, 4, 5])
    expect((await run(`s = bars("x","1d",asset="equity")\ns.close[-1]`, svc)).value).toBe(5)
    expect((await run(`s = bars("x","1d",asset="equity")\ns.close[-2]`, svc)).value).toBe(4)
  })

  it('does arithmetic across reduced series', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\ns.close[-1] - sma(s.close, 3)`, mockBars([1, 2, 3, 4, 5]))
    expect(r.value).toBe(1) // 5 - 4
  })

  it('reports source(s) in dataRange keyed by barId', async () => {
    const r = await run(`s = bars("yfinance|AAPL","1d",asset="equity")\nsma(s.close, 2)`, mockBars([1, 2, 3]))
    expect(Object.keys(r.dataRange!)).toEqual(['yfinance|AAPL'])
    expect(r.dataRange!['yfinance|AAPL']).toMatchObject({ source: 'vendor', sourceId: 'yfinance', barCapability: 'delayed', interval: '1d' })
  })

  it('insufficient-bars when the period exceeds available bars', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\nsma(s.close, 100)`, mockBars([1, 2, 3]))
    expect(r.value).toBeUndefined()
    expect(r.error?.kind).toBe('insufficient-bars')
    expect(r.error?.message).toMatch(/needs ≥100 bars/)
  })

  // issue #375: a failed K-line fetch is an upstream/data problem, not a script
  // bug. The quant calculator (an AI harness) must hand the agent a clean signal
  // (kind:"data-source" + an operational suggestion), not a misleading "type".
  describe('bars() fetch failures surface as kind:"data-source"', () => {
    it('passes the real rate-limit cause through and suggests retry/switch (not a script edit)', async () => {
      const rl = 'RATE_LIMITED: HTTP 429 Yahoo Finance refused to serve this client for "MU" (Edge: Too Many Requests). This is NOT a missing-data condition.'
      const r = await run(`s = bars("yfinance|MU","1d",asset="equity")\nsma(s.close, 50)`, failingBars(rl))
      expect(r.value).toBeUndefined()
      expect(r.error?.kind).toBe('data-source')
      expect(r.error?.message).toContain('bars("yfinance|MU") failed')
      expect(r.error?.message).toContain('RATE_LIMITED')        // real cause reaches the agent
      expect(r.error?.suggestion).toMatch(/retry|switch source/i)
      expect(r.error?.suggestion).toMatch(/not a script error/i)
    })

    it('flags a network failure as data-source with a do-not-retry-blindly hint', async () => {
      const r = await run(
        `s = bars("yfinance|AAPL","1d",asset="equity")\nsma(s.close, 50)`,
        failingBars('NETWORK_UNREACHABLE: cannot reach finance.yahoo.com from this machine (ENOTFOUND).'),
      )
      expect(r.error?.kind).toBe('data-source')
      expect(r.error?.suggestion).toMatch(/unreachable|different source|network/i)
    })

    it('falls back to a barId/availability hint for an unrecognized fetch error', async () => {
      const r = await run(
        `s = bars("bogus","1d",asset="equity")\nsma(s.close, 50)`,
        failingBars('Invalid barId "bogus" (expected "sourceId|nativeSymbol")'),
      )
      expect(r.error?.kind).toBe('data-source')
      expect(r.error?.suggestion).toMatch(/barId/)
    })
  })

  it('unknown-function with did-you-mean', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\nsmaa(s.close, 3)`, mockBars([1, 2, 3]))
    expect(r.error?.kind).toBe('unknown-function')
    expect(r.error?.suggestion).toMatch(/sma/)
  })

  it('undeclared name', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\nsma(t.close, 3)`, mockBars([1, 2, 3]))
    expect(r.error?.kind).toBe('undeclared-name')
  })

  it('arity error', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\nsma(s.close)`, mockBars([1, 2, 3]))
    expect(r.error?.kind).toBe('arity')
    expect(r.error?.message).toMatch(/expects 2/)
  })

  it('rejects a series as the final result', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\ns.close`, mockBars([1, 2, 3]))
    expect(r.error?.kind).toBe('type')
    expect(r.error?.message).toMatch(/series column/)
  })

  it('rounds to the requested precision', async () => {
    const r = await runScript(`s = bars("x","1d",asset="equity")\nsma(s.close, 3)`, { barService: mockBars([1, 2, 4]) }, 2)
    expect(r.value).toBe(2.33) // (1+2+4)/3 = 2.333… → 2.33
  })

  it('redirects the pandas reflex of indexing a scalar indicator', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\nsma(s.close, 2)[-1]`, mockBars([1, 2, 3]))
    expect(r.error?.kind).toBe('reflex')
    expect(r.error?.suggestion).toMatch(/drop the \[-1\]/)
  })

  it('returns an indicator object (bbands) as a record', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\nbbands(s.close, 3, 2)`, mockBars([1, 2, 3, 4, 5, 6]))
    expect(typeof r.value).toBe('object')
    expect(r.value).toHaveProperty('upper')
    expect(r.value).toHaveProperty('middle')
    expect(r.value).toHaveProperty('lower')
  })

  // ---- added quant primitives ----

  it('computes roc / median / slope / highest / lowest (exact on a ramp)', async () => {
    const svc = mockBars([1, 2, 3, 4, 5])
    expect((await run(`s = bars("x","1d",asset="equity")\nroc(s.close, 4)`, svc)).value).toBe(400) // (5-1)/1*100
    expect((await run(`s = bars("x","1d",asset="equity")\nmedian(s.close)`, svc)).value).toBe(3)
    expect((await run(`s = bars("x","1d",asset="equity")\nslope(s.close, 5)`, svc)).value).toBe(1) // perfect line
    expect((await run(`s = bars("x","1d",asset="equity")\nhighest(s.close, 3)`, svc)).value).toBe(5)
    expect((await run(`s = bars("x","1d",asset="equity")\nlowest(s.close, 3)`, svc)).value).toBe(3)
  })

  it('zscore of the latest value', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\nzscore(s.close)`, mockBars([1, 2, 3, 4, 5]))
    expect(r.value).toBeCloseTo(1.4142, 3) // (5-3)/sqrt(2)
  })

  it('correlation of two series (identical → 1)', async () => {
    const r = await run(`a = bars("x","1d",asset="equity")\nb = bars("y","1d",asset="equity")\ncorrelation(a.close, b.close)`, mockBars([1, 2, 3, 4, 5]))
    expect(r.value).toBeCloseTo(1, 6)
  })

  describe('indicator edge cases', () => {
    const S = `s = bars("x","1d",asset="currency")\n`
    const withVolume = (closes: number[], volume: number | null): BarService => {
      const svc = mockBars(closes)
      return {
        ...svc,
        getBars: async (ref: never, opts: GetBarsOpts) => {
          const r = await svc.getBars(ref, opts)
          return { ...r, bars: r.bars.map((b) => ({ ...b, volume })) }
        },
      } as unknown as BarService
    }
    const falling = Array.from({ length: 40 }, (_, i) => 100 - i)
    const flat = (price: number) => Array<number>(60).fill(price)

    it.each([null, 0])('mfi reports missing volume (%s) instead of reading 100', async (volume) => {
      const r = await run(`${S}mfi(s.high, s.low, s.close, s.volume, 14)`, withVolume(falling, volume))
      expect(r.value).toBeUndefined()
      expect(r.error?.message).toMatch(/MFI requires volume/)
    })

    it('mfi reads 0 when a falling market does trade, and reports an unchanged price', async () => {
      const script = `${S}mfi(s.high, s.low, s.close, s.volume, 14)`
      expect((await run(script, withVolume(falling, 1000))).value).toBe(0)
      expect((await run(script, withVolume(flat(1.1), 1000))).error?.message).toMatch(/MFI requires volume/)
    })

    it('mfi refuses negative prices, whose money flow has no meaning', async () => {
      const r = await run(`${S}mfi(s.high, s.low, s.close, s.volume, 14)`, mockBars(falling.map((c) => c - 180)))
      expect(r.error?.message).toMatch(/MFI requires prices/)
    })

    it('mfi ignores a typical price that differs only by rounding', async () => {
      // 10.04+10.02+10.03 and 10.05+10.01+10.03 are the same total, not the same float.
      const bars = Array.from({ length: 20 }, (_, i) => ({
        date: `2024-01-${String(i + 1).padStart(2, '0')}`,
        open: 10.03, high: i % 2 ? 10.05 : 10.04, low: i % 2 ? 10.01 : 10.02, close: 10.03, volume: 1000,
      }))
      const script = `${S}mfi(s.high, s.low, s.close, s.volume, 14)`
      const svc = (all: unknown[]) => ({
        searchBarSources: async () => [],
        getBars: async () => ({ bars: all, meta: { symbol: 'X', from: '', to: '', bars: all.length } }),
      }) as unknown as BarService
      expect((await run(script, svc(bars))).error?.message).toMatch(/MFI requires volume/)
      const rise = { date: '2024-01-21', open: 10.03, high: 10.1, low: 10.03, close: 10.1, volume: 1000 }
      expect((await run(script, svc([...bars, rise]))).value).toBe(100)
    })

    it('vwap and rvol return their no-volume failure as a diagnostic', async () => {
      const svc = withVolume(falling, null)
      expect((await run(`${S}vwap(s.high, s.low, s.close, s.volume)`, svc)).error).toMatchObject({ kind: 'type', line: 2 })
      expect((await run(`${S}rvol(s.volume, 20)`, svc)).error).toMatchObject({ kind: 'type', line: 2 })
    })

    it.each([0.1, 1.1, 7.77, 123.45])('an unchanged price of %s is neutral', async (price) => {
      const r = await run(
        `${S}[rsi(s.close, 14), zscore(s.close, 20), zscore(s.close), correlation(s.close, s.open)]`,
        mockBars(flat(price)),
      )
      expect(r.value).toEqual([50, 0, 0, 0])
    })

    it.each(['21/2', '0', '-5'])('refuses a period of %s', async (period) => {
      for (const fn of ['sma', 'ema', 'rsi', 'roc', 'slope', 'zscore', 'highest', 'lowest']) {
        const r = await run(`${S}${fn}(s.close, ${period})`, mockBars(falling))
        expect(r.value).toBeUndefined()
        expect(r.error?.message).toMatch(/timePeriod/)
      }
    })

    it('atr is the bar range when the close does not move', async () => {
      expect((await run(`${S}atr(s.high, s.low, s.close, 14)`, mockBars(flat(100)))).value).toBe(2)
    })

    it('atr on one bar too few is insufficient-bars', async () => {
      const r = await run(`${S}atr(s.high, s.low, s.close, 14)`, mockBars(falling.slice(0, 14)))
      expect(r.error?.kind).toBe('insufficient-bars')
    })

    it('macd reports swapped fast and slow periods', async () => {
      const r = await run(`${S}macd(s.close, 26, 12, 9)`, mockBars(falling))
      expect(r.error?.message).toMatch(/fast <= slow/)
    })
  })

  it('computes known values on an irregular series', async () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + ((i * 37) % 23) - ((i * 11) % 7) + i * 0.25)
    const r = await run(`s = bars("x","1d",asset="equity")
{
  "ema": ema(s.close, 10), "rsi": rsi(s.close, 14), "macd": macd(s.close, 12, 26, 9),
  "bbands": bbands(s.close, 20, 2), "atr": atr(s.high, s.low, s.close, 14),
  "mfi": mfi(s.high, s.low, s.close, s.volume, 14), "obv": obv(s.close, s.volume),
  "vwap": vwap(s.high, s.low, s.close, s.volume), "rvol": rvol(s.volume, 5),
  "stdev": stdev(s.close), "correlation": correlation(s.close, s.volume)
}`, mockBars(closes))
    expect(r.value).toEqual({
      ema: 122.6573, rsi: 54.5326, macd: { macd: 2.2878, signal: 1.7129, histogram: 0.5749 },
      bbands: { upper: 133.8328, middle: 120.375, lower: 106.9172 }, atr: 10.5575,
      mfi: 45.0518, obv: -1432, vwap: 115.91, rvol: 1.0192, stdev: 8.1158, correlation: 0.5697,
    })
  })

  // ---- panels: batch many computations in one call ----

  it('returns a labeled panel (dict) — the multi-timeframe case', async () => {
    const r = await run(
      `h1 = bars("x","1h",asset="crypto")\nh4 = bars("x","4h",asset="crypto")\n{ "1h": sma(h1.close, 3), "4h": sma(h4.close, 3) }`,
      mockBars([1, 2, 3, 4, 5]),
    )
    expect(r.error).toBeUndefined()
    expect(r.value).toEqual({ '1h': 4, '4h': 4 })
  })

  it('returns a positional panel (list)', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\n[ s.close[-1], sma(s.close, 3) ]`, mockBars([1, 2, 3, 4, 5]))
    expect(r.value).toEqual([5, 4])
  })

  it('a panel entry must reduce to a single value (raw series rejected)', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\n{ "x": s.close }`, mockBars([1, 2, 3]))
    expect(r.error?.kind).toBe('type')
    expect(r.error?.message).toMatch(/single value/)
  })

  it('caps panel size', async () => {
    const entries = Array.from({ length: 201 }, (_, i) => `"k${i}": 1`).join(', ')
    const r = await run(`{ ${entries} }`, mockBars([1, 2, 3]))
    expect(r.error?.kind).toBe('type')
    expect(r.error?.message).toMatch(/at most 200/)
  })

  it('dates opt-in: attaches the per-source date axis', async () => {
    const svc = mockBars([1, 2, 3, 4, 5])
    const off = await runScript(`s = bars("x","1d",asset="equity")\ns.close[-1]`, { barService: svc })
    expect(off.dates).toBeUndefined() // off by default
    const on = await runScript(`s = bars("x","1d",asset="equity")\ns.close[-1]`, { barService: svc }, 4, { withDates: true })
    expect(on.dates?.['yfinance|AAPL']).toEqual(['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05'])
  })

  it('keys provenance by barId@interval when one barId is fetched at multiple intervals', async () => {
    const svc = {
      searchBarSources: async () => [],
      getBars: async (_ref: unknown, opts: GetBarsOpts): Promise<BarsResult> => {
        const bars = [1, 2].map((close, index) => ({
          date: `${opts.interval}-date-${index + 1}`,
          open: close,
          high: close,
          low: close,
          close,
          volume: 1,
        }))
        return {
          bars,
          meta: {
            symbol: 'BTC',
            from: bars[0].date,
            to: bars[1].date,
            bars: bars.length,
            source: 'uta',
            sourceId: 'binance-readonly',
            barId: 'binance-readonly|BTC/USDT:USDT',
            barCapability: 'realtime',
          },
        }
      },
    } as BarService
    const result = await runScript(
      `h1 = bars("binance-readonly|BTC/USDT:USDT","1h",count=2)
h4 = bars("binance-readonly|BTC/USDT:USDT","4h",count=2)
{ "1h": h1.close[-1], "4h": h4.close[-1] }`,
      { barService: svc },
      4,
      { withDates: true },
    )

    expect(Object.keys(result.dataRange!)).toEqual([
      'binance-readonly|BTC/USDT:USDT@1h',
      'binance-readonly|BTC/USDT:USDT@4h',
    ])
    expect(result.dataRange?.['binance-readonly|BTC/USDT:USDT@1h']).toMatchObject({ interval: '1h', to: '1h-date-2' })
    expect(result.dataRange?.['binance-readonly|BTC/USDT:USDT@4h']).toMatchObject({ interval: '4h', to: '4h-date-2' })
    expect(result.dates?.['binance-readonly|BTC/USDT:USDT@1h']).toEqual(['1h-date-1', '1h-date-2'])
    expect(result.dates?.['binance-readonly|BTC/USDT:USDT@4h']).toEqual(['4h-date-1', '4h-date-2'])
    expect(result.dates?.['binance-readonly|BTC/USDT:USDT']).toBeUndefined()
  })

  it('keeps one barId provenance key when the same interval is fetched repeatedly', async () => {
    const result = await runScript(
      `a = bars("yfinance|AAPL","1d",asset="equity")
b = bars("yfinance|AAPL","1d",asset="equity")
a.close[-1] + b.close[-1]`,
      { barService: mockBars([1, 2, 3]) },
      4,
      { withDates: true },
    )

    expect(Object.keys(result.dataRange!)).toEqual(['yfinance|AAPL'])
    expect(Object.keys(result.dates!)).toEqual(['yfinance|AAPL'])
  })

  it('a panel entry can be an indicator record (nested)', async () => {
    const r = await run(`s = bars("x","1d",asset="equity")\n{ "bb": bbands(s.close, 3, 2) }`, mockBars([1, 2, 3, 4, 5, 6]))
    expect((r.value as Record<string, unknown>).bb).toHaveProperty('upper')
  })
})
