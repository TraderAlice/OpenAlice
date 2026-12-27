# Custom Workspace Newsfeed Hot Scrapers (Stdio JSON / NDJSON v1)

OpenAlice executes Newsfeed scrapers as isolated subprocesses with `cwd` set to
the owning Workspace directory. Scripts therefore inherit the Workspace's Git
history, `node_modules` / `tsx`, `.venv`, or `uv` / `pyproject.toml` (including
PEP 723 `# /// script` inline dependencies such as `curl_cffi`).

## Two Execution Modes (Script-Owned Pacing)

1. **`poll` mode (Default — zero resident RAM)**:
   - OpenAlice writes one JSON request line to `stdin` and closes `stdin`:
     ```json
     { "protocol": 1, "method": "poll", "params": { "cursor": "2567114", "sinceTs": 1735689600000, "watchlist": [{ "assetClass": "equity", "symbol": "AAPL" }], "limit": 30 } }
     ```
   - Your script fetches new articles and writes one JSON response to `stdout`:
     ```json
     {
       "ok": true,
       "data": {
         "items": [
           {
             "id": "2567115",
             "title": "Headline text",
             "content": "Article summary or full dispatch body",
             "publishedAt": 1735689660000,
             "url": "https://example.com/news/2567115",
             "source": "my-source",
             "categories": ["a-shares", "macro"],
             "symbols": ["600519", "AAPL"],
             "importance": "important",
             "sentiment": "positive",
             "image": null
           }
         ],
         "cursor": "2567115",
         "nextPollMs": 60000
       }
     }
     ```
   - **Self-owned timer**: Returning `nextPollMs` (clamped between `15000` ms and `21600000` ms) lets your script adapt its own cadence (e.g. `45000` during market hours, `180000` off-hours, or backoff on HTTP 429) while consuming 0 MB RAM while idle.

2. **`stream` mode (Resident NDJSON daemon — for WebSocket / SSE push feeds)**:
   - Implement `getConfig` returning `{ "ok": true, "data": { "mode": "stream" } }`.
   - When invoked with `method: "stream"`, stay alive and write NDJSON lines to `stdout`:
     - `{ "type": "items", "items": [...], "cursor": "..." }`
     - `{ "type": "heartbeat", "cursor": "..." }`
     - `{ "type": "error", "error": "reason", "fatal": false }`
   - OpenAlice watches the script file on disk and automatically hot-restarts the daemon whenever you edit the script.

3. **Optional methods**:
   - **`getConfig`**: `{ mode?: "poll" | "stream", defaultPollMs?: number, supports_search?: boolean, supports_watchlist?: boolean, categories?: string[] }`
   - **`searchNews`**: `{ symbol?: string, keyword?: string, limit?: number }` → `{ ok: true, data: { items: [...] } }` (invoked on-demand via `alice news search`).

## Item Field Rules

- **`title` (REQUIRED)**: Non-empty headline string.
- **`publishedAt` (REQUIRED)**: **Unix milliseconds** (e.g. `1735689600000`, NOT Unix seconds!) or an ISO-8601 timestamp string.
- **`categories` (optional)**: Array of tags powering `NewsPage` channels (`a-shares`, `chinext`, `star`, `bse`, `hk`, `china-concepts`, `us`, `ipo`, `themes`, `industries`, `funds`, `bonds`, `futures`, `macro`, `fx`, `wealth`, `options`, `warrants`, `crypto`).
- **`symbols` (optional)**: Array of related ticker codes (e.g. `["AAPL", "NVDA"]`, `["600519"]`) powering exact **Watchlist** filtering.
- **`importance` (optional)**: `"normal"` or `"important"` (highlights in red and populates the **Important** view).
- **`sentiment` (optional)**: `"positive"`, `"negative"`, or `"neutral"` (populates **Positive** / **Negative** views).

---

## Minimal TypeScript Template (`newsfeeds/example.ts`)

```ts
import { readFileSync } from 'node:fs'

async function main() {
  const req = JSON.parse(readFileSync(0, 'utf8')) as {
    method: string
    params: Record<string, unknown>
  }

  if (req.method === 'getConfig') {
    console.log(JSON.stringify({
      ok: true,
      data: { mode: 'poll', defaultPollMs: 60_000, supports_search: false, categories: ['macro'] },
    }))
    return
  }

  if (req.method === 'poll') {
    const cursor = typeof req.params.cursor === 'string' ? req.params.cursor : null
    // TODO: Fetch upstream endpoint and map items (publishedAt in Unix ms!)
    const items: Array<Record<string, unknown>> = []
    console.log(JSON.stringify({
      ok: true,
      data: { items, cursor, nextPollMs: 60_000 },
    }))
    return
  }

  console.log(JSON.stringify({ ok: false, error: `Unsupported: ${req.method}`, unsupported: true }))
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err))
  console.log(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }))
  process.exit(1)
})
```

---

## Verification, Registration & Forking (`alice newsfeed`)

1. **Verify contract before registering / after every edit**:
   ```bash
   alice newsfeed verify --entry newsfeeds/example.ts
   ```
2. **Register & trigger initial ingest**:
   ```bash
   alice newsfeed register --id my-news --entry newsfeeds/example.ts --display-name "My News"
   alice newsfeed pull --id my-news
   ```
3. **Fork or restore an official built-in newsfeed** (`cls`, `jin10`, `eastmoney`, `yfinance`, `fomc`, `gelonghui`, `fmp`):
   ```bash
   alice newsfeed fork --id cls        # copies default/newsfeeds/cls.ts -> newsfeeds/cls.ts with override=true
   alice newsfeed restore --id cls     # removes Workspace override and restores official script
   ```
4. **Query collected & live news**:
   ```bash
   alice news glob --pattern "Fed|FOMC" --lookback 1d
   alice news grep --pattern "回购|分红" --lookback 2d
   alice news search --symbol AAPL --limit 10
   ```
