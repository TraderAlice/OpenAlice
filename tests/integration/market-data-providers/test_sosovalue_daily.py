"""Run with python3 tests/integration/market-data-providers/test_sosovalue_daily.py."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[3] / "default/skills/market-data/scripts/sosovalue_daily.py"
START = 1735689600  # 2025-01-01 00:00 UTC
DAY = 86400


class DailySnapshotTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.workspace = Path(directory.name)
        feeds = self.workspace / "datafeeds"
        feeds.mkdir()
        self.script = shutil.copy(SCRIPT, feeds)
        self.snapshot = feeds / "AAPL.US.1d.json"
        self.bar = dict(trade_date="2025-01-02", open="9", high="11", low="8", close="10", volume="3.25")

    def request(self, method="getBars", **changes):
        params = {"symbol": "AAPL.US", "resolution": "1D", "from": START, "to": START + 5 * DAY}
        request = {"protocol": 1, "method": method, "params": {**params, **changes}}
        result = subprocess.run(
            [sys.executable, self.script], input=json.dumps(request) + "\n", cwd=self.workspace,
            text=True, capture_output=True, check=True, timeout=5,
        )
        self.assertEqual(result.stderr, "")
        return json.loads(result.stdout)

    def save(self, *rows, **extra):
        page = {"code": 0, "data": {"candles": rows}, **extra}
        self.snapshot.write_text(json.dumps(page), encoding="utf-8")

    def test_capabilities_and_missing_file(self):
        self.assertEqual(self.request("getConfig")["data"]["supported_resolutions"], ["1D"])
        self.assertTrue(self.request("getQuotes")["unsupported"])
        self.assertFalse(self.request()["ok"])

    def test_symbol_advertises_only_daily_us_equity_sessions(self):
        info = self.request("resolveSymbol")["data"]
        self.assertEqual(info["supported_resolutions"], ["1D"])
        self.assertEqual(info["timezone"], "America/New_York")
        self.assertEqual(info["session"], "0930-1600")
        self.assertFalse(self.request("resolveSymbol", symbol="AAPL.L")["ok"])

    def test_final_sessions_sorted_and_limited_after_inclusive_filtering(self):
        self.save(dict(self.bar, trade_date="2025-01-06", provisional=True),
                  dict(self.bar, trade_date="2025-01-03"), self.bar)
        bars = self.request()["data"]["bars"]
        self.assertEqual([b["time"] for b in bars], [(START + DAY) * 1000, (START + 2 * DAY) * 1000])
        self.assertEqual(bars[0]["volume"], 3.25)
        self.assertEqual(self.request(countBack=1)["data"]["bars"], bars[-1:])
        window = {"from": START + DAY, "to": START + DAY}
        self.assertEqual(self.request(**window)["data"]["bars"], bars[:1])
        self.assertEqual(self.request(explicitEndDate="2025-01-02")["data"]["bars"], bars[:1])
        self.assertEqual(self.request(explicitStartDate="2025-01-06")["data"], {"bars": [], "noData": True})

    def test_invalid_snapshots_are_not_empty_successes(self):
        for change in (
            {"low": "10"}, {"volume": "-1"}, {"close": "NaN"},
            {"trade_date": "invalid"}, {"provisional": "true"},
        ):
            with self.subTest(change=change):
                self.save(dict(self.bar, **change))
                self.assertFalse(self.request()["ok"])
        self.save(self.bar, self.bar)
        self.assertFalse(self.request()["ok"])
        self.save(self.bar, warnings=["coverage"])
        self.assertFalse(self.request()["ok"])
        self.save(code=1, message="private detail")
        result = self.request()
        self.assertFalse(result["ok"])
        self.assertNotIn("private detail", result["error"])

    def test_only_requested_daily_instrument(self):
        self.save(self.bar)
        for change in ({"resolution": "60"}, {"symbol": "MSFT.US"}, {"symbol": "../AAPL.US"}):
            with self.subTest(change=change):
                self.assertFalse(self.request(**change)["ok"])
        self.save(data={"candles": [self.bar], "full_symbol": "MSFT.US"})
        self.assertFalse(self.request()["ok"])
        self.save(data={"candles": [self.bar], "interval": "1h"})
        self.assertFalse(self.request()["ok"])


if __name__ == "__main__":
    unittest.main()
