"""Data provenance used by backtest history and reports."""

from typing import Any

SAMPLE_SOURCE = "synthetic_demo"


def market_source_label(result: dict[str, Any]) -> str:
    replay = result.get("replay_inputs")
    data = replay.get("data") if isinstance(replay, dict) else None
    source = data.get("source") if isinstance(data, dict) else None
    if source == SAMPLE_SOURCE:
        return "离线合成样本 (synthetic_demo)"
    return source if isinstance(source, str) and source and source != "unknown" else "未记录"
