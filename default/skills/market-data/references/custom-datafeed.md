# Custom Workspace Datafeed Scrapers (Stdio JSON v1)

OpenAlice executes custom K-line scrapers as isolated one-shot subprocesses
with `cwd` set to the owning Workspace directory. Scripts therefore inherit the
Workspace's own Git history, `node_modules` / `tsx`, `.venv`, or `uv` /
`pyproject.toml` dependencies.

## Wire Protocol (`protocol: 1`)

1. OpenAlice writes one JSON line to `stdin` and closes `stdin`:
   ```json
   { "protocol": 1, "method": "getBars", "params": { "symbol": "600519", "resolution": "1D", "from": 1704067200, "to": 1735689600, "countBack": 300, "firstDataRequest": true } }
   ```
2. Your script writes one JSON object to `stdout` and exits `0`:
   - Success: `{ "ok": true, "data": ... }`
   - Error: `{ "ok": false, "error": "human-readable reason" }`
   - Optional method not implemented: `{ "ok": false, "error": "unsupported", "unsupported": true }`
3. Write debug traces ONLY to `stderr` (`console.error` / `sys.stderr.write`).

### Methods

- **`getBars` (REQUIRED)**:
  - `params`: `{ symbol: string, resolution: '1'|'5'|'15'|'30'|'60'|'240'|'1D'|'1W', from: number (Unix sec), to: number (Unix sec), countBack?: number }`
  - `data`: `{ bars: Array<{ time: number, open: number, high: number, low: number, close: number, volume?: number | null, date?: string }>, noData?: boolean, nextTime?: number }`
  - **CRITICAL**: `bar.time` MUST be **Unix milliseconds** (e.g. `1704067200000`, NOT seconds), sorted **strictly ascending**, with `low <= open, close <= high` and `volume >= 0`.
- **`getConfig` (optional)**:
  - `data`: `{ supported_resolutions: ['1D', '60'], supports_search: false, supports_quotes: false, supports_depth: false }`
- **`resolveSymbol` (optional)**:
  - `params`: `{ symbol, assetClass? }` → `data`: partial TradingView `LibrarySymbolInfo` (`name`, `description`, `timezone`, `session`, `pricescale`, `supported_resolutions`, ...)
- **`searchSymbols` (optional)**:
  - `params`: `{ query, symbolType?, limit? }` → `data`: `Array<{ symbol, description, type?, assetClass? }>`
- **`getQuotes` / `getDepth` / `getOptionChain` (optional)**:
  - `getQuotes`: `{ symbols: string[] }` → `Array<{ s: 'ok'|'error', n: string, v: Record<string, unknown> }>`
  - `getDepth`: `{ symbol: string }` → `{ snapshot: true, asks: [{ price, volume }], bids: [{ price, volume }] }`
  - `getOptionChain` (set `supports_options: true` in `getConfig`): `{ symbol: string, expiration?: 'YYYY-MM-DD', assetClass?: string }` → `{ underlyingSymbol, underlyingPrice, currency?, expirations: string[], selectedExpiration, contracts: Array<{ contractSymbol, underlyingSymbol, expiration, strike, optionType: 'call'|'put', contractSize, bid?, ask?, mark?, last?, volume?, openInterest?, impliedVolatility?, inTheMoney?, delta?, gamma?, theta?, vega?, rho? }> }`

---

## Minimal TypeScript Template (`datafeeds/example.ts`)

Runs automatically via Workspace `node_modules/.bin/tsx`, `bun`, or native Node `>=22.19`:

```ts
import { readFileSync } from 'node:fs'

interface Req {
  protocol: 1
  method: string
  params: Record<string, unknown>
}

async function main() {
  const req = JSON.parse(readFileSync(0, 'utf8')) as Req

  if (req.method === 'getConfig') {
    console.log(JSON.stringify({
      ok: true,
      data: { supported_resolutions: ['1D', '1W', '60'], supports_search: false },
    }))
    return
  }

  if (req.method === 'getBars') {
    const symbol = String(req.params.symbol ?? '')
    const resolution = String(req.params.resolution ?? '1D')
    const fromSec = Number(req.params.from ?? 0)
    const toSec = Number(req.params.to ?? Math.floor(Date.now() / 1000))

    // TODO: Fetch upstream endpoint with fetch() and map rows to DatafeedBar[]
    const bars: Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }> = []
    bars.sort((a, b) => a.time - b.time)

    console.log(JSON.stringify({ ok: true, data: { bars, noData: bars.length === 0 } }))
    return
  }

  console.log(JSON.stringify({ ok: false, error: `Unsupported method: ${req.method}`, unsupported: true }))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err))
  console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }))
  process.exit(1)
})
```

---

## Minimal Python Template (`datafeeds/example.py`)

Runs automatically via Workspace `.venv/bin/python`, `uv run --script` (when PEP 723 `# /// script` header is present), `uv run python` (when `pyproject.toml` exists), or system `python3`.

For endpoints with Cloudflare/TLS fingerprinting, Python + `curl_cffi` with PEP 723 inline dependencies works out of the box when `uv` is installed:

```python
# /// script
# requires-python = ">=3.10"
# dependencies = ["curl_cffi"]
# ///
import json
import sys


def handle_get_bars(params: dict) -> dict:
    symbol = str(params.get("symbol", ""))
    resolution = str(params.get("resolution", "1D"))
    from_sec = int(params.get("from", 0))
    to_sec = int(params.get("to", 0))

    # TODO: Fetch upstream endpoint and map rows (time MUST be Unix milliseconds!)
    bars = []
    bars.sort(key=lambda b: b["time"])
    return {"bars": bars, "noData": len(bars) == 0}


def main() -> None:
    req = json.load(sys.stdin)
    method = req.get("method")
    params = req.get("params") or {}

    if method == "getBars":
        print(json.dumps({"ok": True, "data": handle_get_bars(params)}))
        return

    print(json.dumps({"ok": False, "error": f"Unsupported method: {method}", "unsupported": True}))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        sys.stderr.write(f"{exc}\n")
        print(json.dumps({"ok": False, "error": str(exc)}))
        sys.exit(1)
```

---

## Verification & Self-Healing Checklist

1. **Verify before registering / after every repair**:
   ```bash
   alice datafeed verify --entry datafeeds/example.ts --symbol MY_SYM --resolution 1D
   ```
2. **Common verifier failures**:
   - `time looks like Unix seconds`: multiply timestamps by `1000`.
   - `bars must be sorted strictly ascending`: deduplicate by `time` and sort ascending.
   - `violates OHLC bounds`: ensure `low = min(open, high, low, close)` and `high = max(open, high, low, close)`.
   - HTTP 403 / TLS block in Node `fetch`: switch to Python with `curl_cffi` (PEP 723 header above) or refresh headers/cookies.
3. **Register and bind** (server injects your current Workspace ID automatically):
   ```bash
   alice datafeed register --id my-source --entry datafeeds/example.ts --display-name "My Source"
   alice datafeed bind --asset-class equity --symbol MY_SYM --source my-source --native-symbol MY_NATIVE_SYM --display-name "Human Name"
   ```
   Providing `--display-name` makes the bound asset searchable by name in Market Search and clearly labelled in the Market Sidebar's **Bound Assets** list.
4. **Fork / restore an official script** (`yfinance`, `eastmoney`, `twse`, `fmp`):
   ```bash
   alice datafeed fork --id eastmoney           # copies official script into datafeeds/eastmoney.ts with override=true
   alice datafeed restore --id eastmoney        # removes Workspace override and restores official script
   ```
