/**
 * Deterministic contract verifier for external Datafeed scripts.
 *
 * Gives Coding Agents (and humans) a fast pass/fail oracle during authoring and
 * self-healing: validates JSON envelope, TradingView `getBars` payload shape,
 * Unix-millisecond timestamps (explicitly catching the common Unix-seconds bug),
 * strict ascending order, OHLC sanity bounds, and non-negative volume.
 */

import type { DatafeedBar, ResolutionString } from './types.js'
import { parseResolution } from './udf.js'
import type { ScriptRuntimeKind } from './script-protocol.js'
import { runDatafeedScript, ScriptExecError } from './script-runner.js'

export interface VerifyScriptInput {
  workspaceDir: string
  entry: string
  symbol: string
  resolution?: string
  from?: number
  to?: number
  countBack?: number
  runtime?: ScriptRuntimeKind
  timeoutMs?: number
  allowEmpty?: boolean
  checkQuotes?: boolean
  checkDepth?: boolean
  checkScan?: boolean
  extraEnv?: Record<string, string>
}

export interface VerifyCheckItem {
  name: string
  status: 'pass' | 'fail' | 'warn' | 'skip'
  detail: string
}

export interface VerifyScriptReport {
  passed: boolean
  entry: string
  symbol: string
  resolution: ResolutionString
  runtime?: string
  command?: string[]
  durationMs: number
  barCount: number
  sampleBars: DatafeedBar[]
  checks: VerifyCheckItem[]
  errors: string[]
  warnings: string[]
  stderr: string
}

const UNIX_MS_MIN = 100_000_000_000 // ~1973-03-03 in ms; catches Unix seconds (~1.7e9)

function defaultWindowSeconds(resolution: ResolutionString, countBack: number): { from: number; to: number } {
  const to = Math.floor(Date.now() / 1000)
  const barSec = resolution === '1W' ? 7 * 86_400
    : resolution === '1D' ? 86_400
    : Number(resolution) * 60
  // Pad generously for weekends/holidays.
  const multiplier = resolution === '1D' || resolution === '1W' ? 2 : 3
  const from = Math.max(0, to - Math.max(86_400, barSec * countBack * multiplier))
  return { from, to }
}

export function validateRawBars(rawBars: unknown): {
  bars: DatafeedBar[]
  errors: string[]
  warnings: string[]
} {
  const errors: string[] = []
  const warnings: string[] = []
  const bars: DatafeedBar[] = []

  if (!Array.isArray(rawBars)) {
    return { bars, errors: ['getBars response `data.bars` must be an array'], warnings }
  }

  let prevTime: number | null = null
  let secondsHintEmitted = false
  let orderErrorEmitted = false
  let ohlcErrorCount = 0
  let volumeErrorCount = 0

  for (let i = 0; i < rawBars.length; i++) {
    const item = rawBars[i]
    if (!item || typeof item !== 'object') {
      errors.push(`bars[${i}] must be an object`)
      if (errors.length >= 10) break
      continue
    }
    const rec = item as Record<string, unknown>
    const time = Number(rec['time'])
    const open = Number(rec['open'])
    const high = Number(rec['high'])
    const low = Number(rec['low'])
    const close = Number(rec['close'])
    const rawVol = rec['volume']
    const volume = rawVol === undefined || rawVol === null ? undefined : Number(rawVol)
    const date = typeof rec['date'] === 'string' && rec['date'].trim() ? rec['date'].trim() : undefined

    if (!Number.isFinite(time) || time <= 0) {
      errors.push(`bars[${i}].time must be a positive finite Unix-millisecond timestamp (got ${String(rec['time'])})`)
      continue
    }
    if (time < UNIX_MS_MIN && !secondsHintEmitted) {
      secondsHintEmitted = true
      errors.push(
        `bars[${i}].time (${time}) looks like Unix seconds; DatafeedBar.time must be Unix milliseconds (multiply by 1000)`,
      )
      continue
    }
    if (prevTime !== null && time <= prevTime && !orderErrorEmitted) {
      orderErrorEmitted = true
      errors.push(
        `bars must be sorted strictly ascending by time (bars[${i - 1}].time=${prevTime}, bars[${i}].time=${time})`,
      )
    }
    prevTime = time

    if (![open, high, low, close].every(Number.isFinite)) {
      ohlcErrorCount++
      if (ohlcErrorCount <= 3) {
        errors.push(`bars[${i}] has non-finite OHLC values`)
      }
      continue
    }
    if (low > high || low > open || low > close || high < open || high < close) {
      ohlcErrorCount++
      if (ohlcErrorCount <= 3) {
        errors.push(`bars[${i}] violates OHLC bounds (O=${open}, H=${high}, L=${low}, C=${close})`)
      }
    }
    if (volume !== undefined && (!Number.isFinite(volume) || volume < 0)) {
      volumeErrorCount++
      if (volumeErrorCount <= 3) {
        errors.push(`bars[${i}].volume must be a non-negative finite number (got ${String(rawVol)})`)
      }
    }

    bars.push({
      time: Math.trunc(time),
      open,
      high,
      low,
      close,
      ...(volume !== undefined ? { volume } : {}),
      ...(date ? { date } : {}),
    })
  }

  if (ohlcErrorCount > 3) {
    errors.push(`...and ${ohlcErrorCount - 3} more OHLC validation errors`)
  }
  if (volumeErrorCount > 3) {
    errors.push(`...and ${volumeErrorCount - 3} more volume validation errors`)
  }
  if (bars.length > 5000) {
    warnings.push(`Script returned ${bars.length} bars; BarService caps windows at 5000 bars`)
  }

  return { bars, errors, warnings }
}

export async function verifyDatafeedScript(input: VerifyScriptInput): Promise<VerifyScriptReport> {
  const startedAt = Date.now()
  const checks: VerifyCheckItem[] = []
  const errors: string[] = []
  const warnings: string[] = []
  let stderr = ''
  let runtime: string | undefined
  let command: string[] | undefined

  let resolution: ResolutionString
  try {
    resolution = parseResolution(input.resolution ?? '1D')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      passed: false,
      entry: input.entry,
      symbol: input.symbol,
      resolution: '1D',
      durationMs: Date.now() - startedAt,
      barCount: 0,
      sampleBars: [],
      checks: [{ name: 'resolution', status: 'fail', detail: msg }],
      errors: [msg],
      warnings: [],
      stderr: '',
    }
  }

  const countBack = input.countBack ?? 30
  const defaults = defaultWindowSeconds(resolution, countBack)
  const from = input.from ?? defaults.from
  const to = input.to ?? defaults.to

  // 1. Optional getConfig probe
  let advertisedSupportsScanner = false
  let advertisedScannerPresets: string[] = []
  try {
    const res = await runDatafeedScript({
      workspaceDir: input.workspaceDir,
      entry: input.entry,
      method: 'getConfig',
      params: {},
      runtime: input.runtime,
      timeoutMs: input.timeoutMs,
      ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
    })
    runtime = res.resolvedRuntime
    command = res.command
    if (res.stderr) stderr = res.stderr
    const cfg = res.data as Record<string, unknown> | undefined
    if (cfg && typeof cfg === 'object') {
      advertisedSupportsScanner = Boolean(cfg['supports_scanner'])
      if (Array.isArray(cfg['scanner_presets'])) {
        advertisedScannerPresets = cfg['scanner_presets']
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .map((p) => p.trim())
      }
    }
    if (cfg && typeof cfg === 'object' && Array.isArray(cfg['supported_resolutions'])) {
      checks.push({
        name: 'getConfig',
        status: 'pass',
        detail: `supported_resolutions=[${cfg['supported_resolutions'].join(', ')}] (${res.durationMs}ms)`,
      })
    } else {
      checks.push({
        name: 'getConfig',
        status: 'warn',
        detail: 'Returned object without supported_resolutions array; host defaults will be used',
      })
      warnings.push('getConfig did not include supported_resolutions array')
    }
  } catch (err) {
    if (err instanceof ScriptExecError && err.unsupported) {
      checks.push({ name: 'getConfig', status: 'skip', detail: 'Not implemented (host defaults will apply)' })
    } else if (err instanceof ScriptExecError) {
      stderr = err.diagnostic.stderr || stderr
      checks.push({ name: 'getConfig', status: 'warn', detail: `${err.message} (continuing to getBars)` })
      warnings.push(`getConfig failed: ${err.message}`)
    } else {
      const msg = err instanceof Error ? err.message : String(err)
      checks.push({ name: 'getConfig', status: 'warn', detail: msg })
      warnings.push(`getConfig failed: ${msg}`)
    }
  }

  // 2. Optional resolveSymbol probe
  try {
    const res = await runDatafeedScript({
      workspaceDir: input.workspaceDir,
      entry: input.entry,
      method: 'resolveSymbol',
      params: { symbol: input.symbol },
      runtime: input.runtime,
      timeoutMs: input.timeoutMs,
      ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
    })
    runtime = runtime ?? res.resolvedRuntime
    command = command ?? res.command
    if (res.stderr) stderr = res.stderr
    checks.push({ name: 'resolveSymbol', status: 'pass', detail: `Resolved "${input.symbol}" (${res.durationMs}ms)` })
  } catch (err) {
    if (err instanceof ScriptExecError && err.unsupported) {
      checks.push({ name: 'resolveSymbol', status: 'skip', detail: 'Not implemented (host synthesizes LibrarySymbolInfo)' })
    } else if (err instanceof ScriptExecError) {
      stderr = err.diagnostic.stderr || stderr
      checks.push({ name: 'resolveSymbol', status: 'warn', detail: `${err.message} (host fallback will apply)` })
      warnings.push(`resolveSymbol failed: ${err.message}`)
    }
  }

  // 3. Required getBars verification
  let bars: DatafeedBar[] = []
  try {
    const res = await runDatafeedScript({
      workspaceDir: input.workspaceDir,
      entry: input.entry,
      method: 'getBars',
      params: {
        symbol: input.symbol,
        resolution,
        from,
        to,
        countBack,
        firstDataRequest: true,
      },
      runtime: input.runtime,
      timeoutMs: input.timeoutMs,
      ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
    })
    runtime = res.resolvedRuntime
    command = res.command
    if (res.stderr) stderr = res.stderr

    const payload = res.data as Record<string, unknown> | undefined
    const rawBars = Array.isArray(payload) ? payload : payload?.['bars']
    const validated = validateRawBars(rawBars)
    bars = validated.bars
    errors.push(...validated.errors)
    warnings.push(...validated.warnings)

    const noData = payload && !Array.isArray(payload) ? Boolean(payload['noData']) : bars.length === 0
    if (validated.errors.length > 0) {
      checks.push({ name: 'getBars', status: 'fail', detail: validated.errors[0]! })
    } else if (bars.length === 0 && !input.allowEmpty) {
      const msg = noData
        ? `getBars returned 0 bars (noData: true) for "${input.symbol}" at ${resolution}`
        : `getBars returned 0 bars for "${input.symbol}" at ${resolution}`
      errors.push(msg)
      checks.push({ name: 'getBars', status: 'fail', detail: msg })
    } else {
      checks.push({
        name: 'getBars',
        status: 'pass',
        detail: `${bars.length} valid bars in ${res.durationMs}ms`,
      })
    }
  } catch (err) {
    if (err instanceof ScriptExecError) {
      stderr = err.diagnostic.stderr || stderr
      command = err.diagnostic.command.length > 0 ? err.diagnostic.command : command
      errors.push(err.message)
      checks.push({ name: 'getBars', status: 'fail', detail: err.message })
    } else {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(msg)
      checks.push({ name: 'getBars', status: 'fail', detail: msg })
    }
  }

  // 4. Optional extension checks
  if (input.checkQuotes) {
    try {
      const res = await runDatafeedScript({
        workspaceDir: input.workspaceDir,
        entry: input.entry,
        method: 'getQuotes',
        params: { symbols: [input.symbol] },
        runtime: input.runtime,
        timeoutMs: input.timeoutMs,
      })
      checks.push({ name: 'getQuotes', status: 'pass', detail: `Returned quotes in ${res.durationMs}ms` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`getQuotes failed: ${msg}`)
      checks.push({ name: 'getQuotes', status: 'fail', detail: msg })
    }
  }

  if (input.checkDepth) {
    try {
      const res = await runDatafeedScript({
        workspaceDir: input.workspaceDir,
        entry: input.entry,
        method: 'getDepth',
        params: { symbol: input.symbol },
        runtime: input.runtime,
        timeoutMs: input.timeoutMs,
      })
      checks.push({ name: 'getDepth', status: 'pass', detail: `Returned depth snapshot in ${res.durationMs}ms` })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`getDepth failed: ${msg}`)
      checks.push({ name: 'getDepth', status: 'fail', detail: msg })
    }
  }

  const shouldCheckScan = input.checkScan ?? advertisedSupportsScanner
  if (shouldCheckScan) {
    const preset = advertisedScannerPresets[0] ?? 'active'
    try {
      const res = await runDatafeedScript({
        workspaceDir: input.workspaceDir,
        entry: input.entry,
        method: 'scan',
        params: { preset, limit: 5 },
        runtime: input.runtime,
        timeoutMs: input.timeoutMs,
        ...(input.extraEnv ? { extraEnv: input.extraEnv } : {}),
      })
      const raw = res.data as Record<string, unknown> | undefined
      const rows = Array.isArray(raw) ? raw : raw?.['rows']
      if (!Array.isArray(rows)) {
        const msg = 'scan response must include a `rows` array'
        errors.push(msg)
        checks.push({ name: 'scan', status: 'fail', detail: msg })
      } else {
        const badRow = rows.find(
          (r) =>
            !r ||
            typeof r !== 'object' ||
            typeof (r as Record<string, unknown>)['symbol'] !== 'string' ||
            !(r as Record<string, unknown>)['symbol'],
        )
        if (badRow) {
          const msg = 'scan rows must each be an object with a non-empty `symbol` string'
          errors.push(msg)
          checks.push({ name: 'scan', status: 'fail', detail: msg })
        } else {
          checks.push({
            name: 'scan',
            status: 'pass',
            detail: `Returned ${rows.length} rows for preset "${preset}" in ${res.durationMs}ms`,
          })
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (input.checkScan) {
        errors.push(`scan failed: ${msg}`)
        checks.push({ name: 'scan', status: 'fail', detail: msg })
      } else {
        warnings.push(`scan failed: ${msg}`)
        checks.push({ name: 'scan', status: 'warn', detail: msg })
      }
    }
  }

  const sampleBars = bars.length <= 4 ? bars : [...bars.slice(0, 2), ...bars.slice(-2)]

  return {
    passed: errors.length === 0,
    entry: input.entry,
    symbol: input.symbol,
    resolution,
    ...(runtime ? { runtime } : {}),
    ...(command ? { command } : {}),
    durationMs: Date.now() - startedAt,
    barCount: bars.length,
    sampleBars,
    checks,
    errors,
    warnings,
    stderr,
  }
}
