---
name: market-data
description: >
  Use for current Aave V3 USDC reserves, price history, OHLCV/K-lines, market-data source discovery, or showing
  a candlestick chart in a conversation. Fetch data for local analysis or share
  a chart using OpenAlice market references.
---

# Market data and charts

OpenAlice's Market UI and `alice market` share the same K-line service.
Workspace shells already select their Alice Project. Outside a Workspace, use
`openalice exec --project <key> alice market ...`.

## Find and read a series

```bash
alice market search-bars --query AAPL
alice market bars --bar-id 'yfinance|AAPL' --interval 1d --count 300 --output bars.json
```

Copy an exact `barId` from search results. It identifies a source as well as an
instrument: two feeds for the same symbol are different series. Do not rewrite
native symbols or guess broker account IDs. If source discovery is empty,
`alice market vendors` shows configured vendor availability.

The result contains `bars` (OHLCV) and `meta`. Use the file in local Python,
JavaScript or shell analysis; omit `--output` for stdout. Existing output files
are not overwritten. `alice market bars --help` lists window options and an
explicit `--asset-class` hint for vendor lookups that cannot resolve the class.
The `alice-analysis` skill covers optional formula and snapshot shortcuts.

Check the returned coverage and freshness metadata, especially the earliest
and latest records, fetch time and possible delay. The age of the last bar is
not measured feed latency; market closures and bar boundaries matter. Do not
present a delayed or historical observation as a live quote.

## Show a chart in a reply

Write a market reference directly in reply prose when a chart helps:

[[market/yfinance|AAPL/1d]]

The syntax is `[[market/{barId}/{interval}]]`. Copy the discovered barId intact,
including any slash in its symbol; the final slash separates the interval.
Intervals are `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`, `1w` (availability
varies by source). The reference requests the latest 300 bars, not a saved
snapshot of an earlier analysis.

GUI chat displays a card and opens the interactive chart in the right panel.
Supported Connectors such as Telegram send a chart image at that position in
the reply, preserving surrounding text order. Put the reference outside code
when you want it rendered; code examples remain literal. Failed references do
not silently switch feeds. There is no need to generate or attach a chart file.

For broker quotes, contracts, positions or orders, use `alice-uta` instead.
A market reference only displays data; it does not place a trade.

## Custom K-line scrapers (`alice datafeed`)

When an asset has no built-in bar source, needs fresher/alternative K-lines, or
an existing custom scraper broke upstream, author or repair a Workspace-local
TypeScript (`.ts`) or Python (`.py`) scraper and bind it to the asset. Read
`references/custom-datafeed.md` for the exact Stdio JSON v1 protocol and
minimal TS/Python templates.

Standard 4-step workflow inside the owning Workspace:

```bash
# 1. Write or edit e.g. datafeeds/<name>.ts (or .py) in THIS Workspace
# 2. Validate against the deterministic contract verifier
alice datafeed verify --entry datafeeds/<name>.ts --symbol <nativeSymbol> --resolution 1D
# 3. Explicitly register this Workspace's script into the Project DatafeedRegistry
alice datafeed register --id <sourceId> --entry datafeeds/<name>.ts
# 4. Bind the asset page so Market UI, search, and bar queries use it by default
alice datafeed bind --asset-class equity --symbol <uiSymbol> --source <sourceId> --native-symbol <nativeSymbol> --display-name "<Human Name>"
```

All 4 official K-line vendors (`yfinance`, `eastmoney`, `twse`, `fmp`) run on the
same Stdio JSON v1 script engine. When an official feed hits upstream rate limits
or anti-scraping blocks, fork it straight into THIS Workspace to patch it in place:

```bash
alice datafeed fork --id eastmoney
# Edit datafeeds/eastmoney.ts, verify with `alice datafeed verify`, and test immediately.
# Revert to the shipped official script anytime:
alice datafeed restore --id eastmoney
```

Inspect active custom sources and health diagnostics anytime with
`alice datafeed list`. Edits to an already-registered script take effect
immediately on the next fetch (no server restart needed); run
`alice datafeed verify` after every repair to confirm bars pass all contract checks.

## Current Aave V3 USDC reserves

When asked for live USDC supply rates or pool liquidity on Ethereum or Base,
run `node scripts/usdc-reserves.mjs` relative to this skill directory. This makes
two public Bitpont requests with fixed networks. It needs no wallet or UTA.

Show each observed network's UTC block time, supply APY, variable borrow APR,
available USDC, reserve flags and source. Both rates are already percentages.
Keep unavailable or stale rows labelled. Pool liquidity is shared and does
not determine what an account can withdraw. Never use these snapshots as
historical bars or as evidence of a user's holdings.

## News archive & hot-scraper newsfeeds (`alice news` / `alice newsfeed`)

Read and search the unified news archive (7×24 script scrapers + RSS feeds) or
run live per-symbol/keyword news queries with `alice news`:

```bash
alice news glob --pattern "FOMC|rate" --lookback 1d
alice news grep --pattern "回购|增持" --lookback 2d
alice news window --from 2026-12-15 --to 2026-12-20 --pattern "NVDA|AI"
alice news read --id 42
alice news search --symbol AAPL --limit 10
```

Official newsfeeds (`cls`, `jin10`, `eastmoney`, `yfinance`, `fomc`, `gelonghui`,
`fmp`) and custom Workspace news scrapers run on the hot-reloadable
`ScriptNewsfeedManager`. Read `references/custom-newsfeed.md` for the Stdio JSON /
NDJSON v1 protocol (`poll` self-paced mode and `stream` resident WebSocket/SSE mode):

```bash
alice newsfeed list
alice newsfeed verify --entry newsfeeds/<name>.ts
alice newsfeed register --id <sourceId> --entry newsfeeds/<name>.ts --display-name "<Name>"
alice newsfeed pull --id <sourceId>
alice newsfeed fork --id cls
alice newsfeed restore --id cls
```
