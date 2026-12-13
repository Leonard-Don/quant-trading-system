"""Data provenance used by backtest history and reports."""

from datetime import datetime
from typing import Any

SAMPLE_SOURCE = "synthetic_demo"


def _market_data(result: dict[str, Any]) -> dict[str, Any]:
    replay = result.get("replay_inputs")
    data = replay.get("data") if isinstance(replay, dict) else None
    return data if isinstance(data, dict) else {}


def market_source_label(result: dict[str, Any]) -> str:
    source = _market_data(result).get("source")
    if source == SAMPLE_SOURCE:
        return "离线合成样本 (synthetic_demo)"
    return source if isinstance(source, str) and source and source != "unknown" else "未记录"


def market_coverage(result: dict[str, Any]) -> dict[str, Any] | None:
    """Report the delivered date range without assuming an exchange calendar."""
    data = _market_data(result)
    if not data.get("rows") or not data.get("first_bar") or not data.get("last_bar"):
        return None
    request = result["replay_inputs"].get("request")
    request = request if isinstance(request, dict) else {}
    try:
        first = datetime.fromisoformat(data["first_bar"]).date()
        last = datetime.fromisoformat(data["last_bar"]).date()
        start = (
            datetime.fromisoformat(request["start_date"]).date()
            if request.get("start_date")
            else first
        )
        end = (
            datetime.fromisoformat(request["end_date"]).date() if request.get("end_date") else last
        )
    except (ValueError, TypeError):
        return None
    return {
        "first_date": first.isoformat(),
        "last_date": last.isoformat(),
        "rows": data["rows"],
        "adjustment": data.get("adjustment") or "unknown",
        "has_edge_gap": first > start or last < end,
    }
