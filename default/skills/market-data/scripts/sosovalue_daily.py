"""OpenAlice Stdio JSON v1 example for local SoSoValue US daily snapshots."""

import json
import math
import re
import sys
from datetime import date
from pathlib import Path


def midnight(day):
    """A daily time anchor, in UTC seconds, independent of the host timezone."""
    session = date.fromisoformat(day)
    if session.isoformat() != day:
        raise ValueError
    return (session - date(1970, 1, 1)).days * 86400


def get_bars(params):
    symbol = params["symbol"]
    if params["resolution"] != "1D":
        return {"ok": False, "error": "Daily snapshots only support resolution 1D"}

    path = Path(__file__).with_name(f"{symbol}.1d.json")
    page = json.loads(path.read_text(encoding="utf-8"))
    if str(page["code"]) != "0" or page.get("warnings"):
        return {"ok": False, "error": "Check the snapshot for API errors or coverage warnings"}
    data = page["data"]
    if data.get("interval", "1d") != "1d" or data.get("full_symbol", symbol) != symbol:
        return {"ok": False, "error": "Snapshot symbol or interval mismatch"}
    if not isinstance(data["candles"], list):
        raise ValueError

    start, end = params["from"], params["to"]
    if params.get("explicitStartDate"):
        start = midnight(params["explicitStartDate"])
    if params.get("explicitEndDate"):
        end = midnight(params["explicitEndDate"])
    count = params.get("countBack")
    if type(start) is not int or type(end) is not int or start > end:
        raise ValueError
    if count is not None and (type(count) is not int or count <= 0):
        raise ValueError

    by_time = {}
    for row in data["candles"]:
        if not isinstance(row.get("provisional", False), bool):
            raise ValueError
        if row.get("provisional"):
            continue
        stamp = midnight(row["trade_date"])
        if not start <= stamp <= end:
            continue
        if stamp in by_time:
            return {"ok": False, "error": "Multiple final bars for one session. Check the interval"}
        values = {}
        for key in ("open", "high", "low", "close", "volume"):
            if not isinstance(row[key], str):
                raise ValueError
            values[key] = float(row[key])
            if not math.isfinite(values[key]):
                raise ValueError
        if values["volume"] < 0 or not all(
            0 < values["low"] <= values[key] <= values["high"] for key in ("open", "close")
        ):
            raise ValueError
        by_time[stamp] = {"time": stamp * 1000, "date": row["trade_date"], **values}

    bars = [by_time[t] for t in sorted(by_time)]
    if count is not None:
        bars = bars[-count:]
    return {"ok": True, "data": {"bars": bars, "noData": not bars}}


def handle(request):
    if request["protocol"] != 1:
        return {"ok": False, "error": "Expected protocol 1"}
    if request["method"] == "getConfig":
        return {"ok": True, "data": {
            "supported_resolutions": ["1D"], "supports_search": False,
            "supports_quotes": False, "supports_depth": False,
        }}
    if request["method"] in ("resolveSymbol", "getBars"):
        params = request["params"]
        if not re.fullmatch(r"[A-Z0-9_-]+(?:\.[A-Z0-9_-]+)*\.US", params["symbol"]):
            return {"ok": False, "error": "Expected a US symbol such as AAPL.US"}
        if request["method"] == "resolveSymbol":
            # The host otherwise advertises all resolutions for a custom script.
            return {"ok": True, "data": {
                "name": params["symbol"], "type": "stock", "supported_resolutions": ["1D"],
                "timezone": "America/New_York", "session": "0930-1600",
            }}
        return get_bars(params)
    return {"ok": False, "error": "unsupported", "unsupported": True}


if __name__ == "__main__":
    try:
        response = handle(json.load(sys.stdin))
    except OSError:
        response = {"ok": False, "error": "Cannot read the <symbol>.1d.json file beside this script"}
    except (AttributeError, KeyError, TypeError, ValueError, OverflowError):
        response = {"ok": False, "error": "Invalid request or daily OHLCV snapshot"}
    print(json.dumps(response, allow_nan=False))
