---
name: asset-mentions
description: >
  Optional read-only look at how often people write about a coin, stock, ETF,
  forex pair or commodity, and whether the tone is positive or negative, day by
  day (AssetFeed). Use when building or revisiting a thesis on a tracked asset
  and attention or mood is relevant: "is X getting more attention", "what is the
  mood on X", "are people still talking about Y". Needs ASSETFEED_API_KEY.
---

# Mentions and sentiment for an asset

One extra data source beside price, fundamentals and news. It needs an AssetFeed
API key in `ASSETFEED_API_KEY`, set in the environment OpenAlice starts from. If
the variable is missing, say the source is not set up and continue without it.
Never print the key or write it to a file.

API reference: https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=OpenAlice

## Run

`scripts/mentions.mjs` sits in this skill's folder. It needs Node 18+ or Bun.

```bash
node <this skill's folder>/scripts/mentions.mjs stock AAPL
node <this skill's folder>/scripts/mentions.mjs crypto bitcoin
```

- Class: `crypto`, `stock`, `etf`, `forex` or `commodity`.
- Identifier: the slug for crypto and commodities (`bitcoin`), the ticker for
  stocks and ETFs (`AAPL`), the pair for forex (`EUR-USD`).
- The window is 7 days by default. `--days 14` (or 30, 90, 180, 365) asks for
  more, if the key covers it.
- Each run makes two requests (mentions and sentiment).

The output is JSON: `asset`, `latestDate`, `days` (date, weekday, `mentions`,
`sentiment`) and `unavailable`.

If the script says the key was rejected, does not include that many days, or has
no requests left, pass that message on to the user. Do not report it as no
attention or no data.

## Read it carefully

- Days are UTC and the data arrives late. Quote `latestDate`; do not call it
  today's or yesterday's value.
- `sentiment` runs from 0 (very bearish) to 100 (very bullish). `null` means
  unknown (for example too few posts that day). It is not 0 and not neutral:
  leave such days out of any average or comparison.
- Stocks and ETFs are usually mentioned far less on weekends. Compare weekdays
  with weekdays and weekends with weekends. Seven days hold only two weekend
  days, which is too few to call a weekend unusual.
- Mentions measure attention, not direction, and none of this is a price or a
  trading signal. Check the reason in price action and news before using it in
  a thesis.
