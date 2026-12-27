# Custom & Forked UTA Broker Plugins (`alice broker`)

OpenAlice executes every live brokerage venue (`alpaca`, `ccxt`, `ibkr`, `leverup`, `longbridge`, and custom venues) as an on-demand **Broker Plugin** speaking **Stdio NDJSON (JSON-RPC v1)** over `stdin`/`stdout`.

Plugins can be authored in:
- **TypeScript / JavaScript** (`.ts`, `.mts`, `.js`, `.mjs` — runs directly on Node 22+ strip-only TypeScript or Bun)
- **Python** (`.py` — runs via `.venv`, `uv`, or `python3`)
- **Compiled native binaries** (Rust, Go, C++, etc. — `chmod +x` executable or `--runtime binary`)

## Lifecycle & Stateless Request Model

1. **Zero boot network calls**: OpenAlice makes **no** broker connections on startup.
2. **Ephemeral session pool**: When a trading read (`alice-uta account portfolio`, `contract quote`) or approved write (`alice-uta git push`) targets an account, OpenAlice spawns the plugin process (if not already warm), sends `init` once, and forwards RPC calls over newline-delimited JSON.
3. **Stateful connections allowed inside bursts**: Plugins that wrap TCP/WebSocket protocols (e.g. IBKR TWS socket, FIX, Longbridge) can keep their connection open across consecutive requests in the warm subprocess; OpenAlice automatically sends `close` and reaps the subprocess after `idleTimeoutMs` (default 60s) of inactivity or whenever the plugin file's `mtime` changes on disk.
4. **One-shot scripts also work**: Simple HTTP REST scripts in Python/Go/Rust can read a single JSON request line from `stdin`, write one JSON response line to `stdout`, and exit `0`.

## Stdio NDJSON Protocol v1

Each request is a single UTF-8 JSON line on `stdin`:

```json
{"protocol":1,"id":1,"method":"describe","params":{}}
{"protocol":1,"id":2,"method":"init","params":{"accountId":"my-acc","presetId":"my-venue","config":{"apiKey":"..."},"cacheDir":"/path/to/cache"}}
{"protocol":1,"id":3,"method":"getAccount","params":{}}
```

Each response is a single UTF-8 JSON line on `stdout` (`stderr` is reserved for logs):

```json
{"id":1,"ok":true,"data":{"id":"my-venue","displayName":"My Venue","capabilities":{"supportedSecTypes":["STK","CRYPTO"],"supportedOrderTypes":["MKT","LMT"]},"presets":[...]}}
{"id":3,"ok":false,"error":"Invalid API key","code":"AUTH"}
```

Required methods for trading venues:
- `describe`: Must work with **zero network calls** and **zero third-party packages installed** (lazy-import heavy SDKs inside `init` or action handlers). Returns `{ id, displayName, description, capabilities, presets }`.
- `getAccount`, `getPositions`, `getOrders`, `getOrder`
- `searchContracts`, `getContractDetails`, `getQuote`, `getMarketClock`
- `placeOrder`, `modifyOrder`, `cancelOrder`, `closePosition`

For TypeScript plugins, fork an official plugin (`alice broker fork --id alpaca`) to copy `_sdk.ts` and `_shared.ts` into `brokers/` as a zero-dependency starter.

## CLI Workflow (`alice broker`)

```bash
# 1. Inspect installed & available broker plugins
alice broker list

# 2. Install local npm/uv dependencies on demand (e.g. ccxt, longbridge)
alice broker install --id ccxt

# 3. Fork an official broker plugin into THIS Workspace to customize or hot-fix
alice broker fork --id alpaca
# Edit brokers/alpaca/index.ts — next request auto-reloads on mtime change!

# 4. Verify and register a brand-new custom plugin (TS, Python, or Rust binary)
alice broker verify --entry brokers/my-venue/index.ts
alice broker register --id my-venue --entry brokers/my-venue/index.ts --display-name "My Venue"

# 5. Restore an overridden official plugin back to the built-in version
alice broker restore --id alpaca
```
