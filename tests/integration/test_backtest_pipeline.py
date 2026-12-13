"""End-to-end pipeline test: ``DataManager`` → ``Strategy`` → ``Backtester``.

Validates that the three modules' interfaces fit together — DataManager's
output shape matches what Strategy.generate_signals expects, and that in
turn matches what Backtester.run consumes. No network, no provider SDKs.

This complements ``test_backtest_perf.py`` (which only exercises the
Backtester+Strategy boundary with pre-built DataFrames) and the per-provider
unit tests (which never touch the backtester).
"""

from __future__ import annotations

import math

import numpy as np
import pandas as pd
import pytest

from src.backtest.backtester import Backtester
from src.data.data_manager import DataManager
from src.strategy.strategies import MovingAverageCrossover

# ---------------------------------------------------------------------------
# Synthetic data
# ---------------------------------------------------------------------------


def _synthetic_ohlcv(periods: int = 252, seed: int = 42) -> pd.DataFrame:
    """Reproducible OHLCV with realistic noise. Mirrors test_backtest_perf style."""
    rng = np.random.default_rng(seed)
    dates = pd.date_range("2024-01-01", periods=periods, freq="B")
    returns = rng.normal(0.0005, 0.018, size=periods)
    close = 100.0 * np.cumprod(1.0 + returns)
    high = close * (1.0 + np.abs(rng.normal(0.002, 0.001, size=periods)))
    low = close * (1.0 - np.abs(rng.normal(0.002, 0.001, size=periods)))
    open_ = close * (1.0 + rng.normal(0.0, 0.001, size=periods))
    volume = rng.integers(1_000_000, 10_000_000, size=periods)
    df = pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=dates,
    )
    df["high"] = np.maximum(df["high"], df[["open", "close"]].max(axis=1))
    df["low"] = np.minimum(df["low"], df[["open", "close"]].min(axis=1))
    return df


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture
def patched_data_manager(monkeypatch):
    """A ``DataManager`` whose Yahoo fallback path is short-circuited to
    return synthetic OHLCV. We turn off the provider factory so the public
    ``get_historical_data`` contract is exercised through the legacy path
    (which is always enabled regardless of provider configuration).

    NOTE: This monkeypatches a private method (``_fetch_yahoo_historical_data``).
    If that method is renamed, this test will break loudly, which is the
    desired behavior — it documents the integration contract.
    """
    dm = DataManager(use_provider_factory=False)
    df = _synthetic_ohlcv()

    def _fake_fetch(symbol, start_date=None, end_date=None, interval="1d", period=None):
        return df.copy()

    monkeypatch.setattr(dm, "_fetch_yahoo_historical_data", _fake_fetch)
    return dm, df


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


def test_data_manager_emits_normalized_ohlcv(patched_data_manager):
    dm, _ = patched_data_manager

    df = dm.get_historical_data("TEST")

    assert not df.empty
    # Lowercase canonical columns the rest of the stack relies on
    for col in ("open", "high", "low", "close", "volume"):
        assert col in df.columns, f"missing required column: {col}"
    assert df.index.is_monotonic_increasing


@pytest.mark.parametrize("symbol", ["TEST", "600000.SS"])
def test_replay_checks_market_data_and_reuses_execution_settings(monkeypatch, tmp_path, symbol):
    from fastapi import HTTPException

    from backend.app.api.v1.endpoints import backtest, backtest_history
    from backend.app.schemas.backtest import BacktestRequest
    from src.backtest.history import BacktestHistory

    frame = _synthetic_ohlcv()
    frame.attrs["source"] = "offline_fixture"
    history = BacktestHistory(tmp_path)
    monkeypatch.setattr(backtest, "backtest_history", history)
    monkeypatch.setattr(backtest_history, "backtest_history", history)
    monkeypatch.setattr(backtest.data_manager, "get_historical_data", lambda **_: frame.copy())

    original = backtest.run_backtest(
        BacktestRequest(
            symbol=symbol,
            strategy="buy_and_hold",
            commission=0.004,
            execution_lag=2,
            initial_capital=25_000,
            max_holding_days=20,
        )
    )
    assert original.success, original.error
    record_id = original.data["history_record_id"]
    saved = BacktestHistory(tmp_path).get_by_id(record_id)["result"]["replay_inputs"]
    assert saved["request"]["start_date"]
    assert saved["request"]["end_date"]
    assert saved["data"]["source"] == "offline_fixture"

    replay = backtest_history.replay_backtest_record(record_id).data
    assert replay["data_changed"] is False
    assert replay["result"]["total_return"] == pytest.approx(replay["original_total_return"])
    assert replay["result"]["execution_lag"] == 2
    assert replay["result"]["commission"] == 0.004
    assert original.data["ashare_frictions_applied"] is (symbol == "600000.SS")
    for field in (
        "ashare_frictions_applied",
        "stamp_duty_rate",
        "transfer_fee_rate",
        "enforce_t_plus_1",
        "price_limit_pct",
    ):
        assert replay["result"][field] == original.data[field]

    frame.iloc[-1, frame.columns.get_loc("volume")] += 500
    assert backtest_history.replay_backtest_record(record_id).data["data_changed"] is True
    assert len(history.get_history()) == 1

    legacy_id = history.save({"symbol": "TEST"})
    with pytest.raises(HTTPException) as error:
        backtest_history.replay_backtest_record(legacy_id)
    assert error.value.status_code == 409


def test_portable_snapshot_replays_original_fills_and_equity(monkeypatch, tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from backend.app.api.v1.endpoints import backtest, backtest_history
    from src.backtest.history import BacktestHistory

    frame = _synthetic_ohlcv().tz_localize("America/New_York")
    frame["returns"] = frame["close"].pct_change()
    frame.attrs.update(source="offline_fixture", price_adjustment="fixture_adjusted")
    history = BacktestHistory(tmp_path)
    monkeypatch.setattr(backtest, "backtest_history", history)
    monkeypatch.setattr(backtest_history, "backtest_history", history)
    monkeypatch.setattr(backtest.data_manager, "get_historical_data", lambda **_: frame.copy())
    app = FastAPI()
    app.include_router(backtest.router, prefix="/backtest")
    client = TestClient(app)
    response = client.post(
        "/backtest/?capture_snapshot=true",
        json={
            "symbol": "600000.SS",
            "strategy": "buy_and_hold",
            "execution_lag": 2,
            "start_date": "2020-01-01",
            "end_date": "2025-12-31",
        },
    )
    assert response.json()["success"], response.text
    original = response.json()["data"]
    record_id = original["history_record_id"]
    coverage = {
        "first_date": frame.index[0].date().isoformat(),
        "last_date": frame.index[-1].date().isoformat(),
        "rows": len(frame),
        "adjustment": "fixture_adjusted",
        "has_edge_gap": True,
    }
    assert original["market_coverage"] == coverage
    saved = client.get(f"/backtest/history/{record_id}").json()["data"]
    assert (saved["start_date"], saved["end_date"]) == ("2020-01-01", "2025-12-31")
    assert saved["result"]["market_coverage"] == coverage
    assert "market_snapshot" not in history.get_by_id(record_id)["result"]
    snapshot = original["market_snapshot"]
    url = f"/backtest/history/{record_id}/replay"

    frame["close"] *= 0.99
    assert client.post(url).json()["data"]["data_changed"] is True

    def fail_provider(**_):
        pytest.fail("Snapshot replay must not call the market-data provider")

    monkeypatch.setattr(backtest.data_manager, "get_historical_data", fail_provider)
    replay = client.post(url, json=snapshot).json()["data"]
    assert replay["replay_source"] == "snapshot"
    assert not replay["data_changed"]
    assert replay["result"]["market_coverage"] == coverage
    assert original["trades"]
    assert replay["result"]["trades"] == original["trades"]
    assert replay["result"]["portfolio_history"] == original["portfolio_history"]
    snapshot["columns"][0]["values"][0] = "1.0"
    assert client.post(url, json=snapshot).status_code == 409

    response = client.post(
        "/backtest/?sample=true", json={"symbol": "DEMO", "strategy": "buy_and_hold"}
    )
    sample = response.json()["data"]
    assert sample["replay_inputs"]["data"]["source"] == "synthetic_demo"
    listing = client.get("/backtest/history?summary_only=true").json()
    assert listing["total"] == 2
    assert (
        next(row for row in listing["data"] if row["symbol"] == "DEMO")["data_source"]
        == "synthetic_demo"
    )
    stats = client.get("/backtest/history/stats").json()["data"]
    assert (stats["total_records"], stats["sample_records"], stats["research_records"]) == (2, 1, 1)
    assert stats["avg_return"] == pytest.approx(original["total_return"])
    history.save({"record_type": "walk_forward", "metrics": {"total_return": 0.1}})
    assert client.get("/backtest/history/stats").json()["data"]["avg_return"] is None
    walk_stats = client.get("/backtest/history/stats?record_type=walk_forward").json()["data"]
    assert walk_stats["avg_return"] == pytest.approx(0.1)
    assert client.get("/backtest/history/stats?symbol=DEMO").json()["data"]["research_records"] == 0
    assert (
        client.post(f"/backtest/history/{sample['history_record_id']}/replay").json()["data"][
            "replay_source"
        ]
        == "sample"
    )


def test_pipeline_runs_end_to_end(patched_data_manager):
    dm, raw_df = patched_data_manager

    df = dm.get_historical_data("TEST")
    assert len(df) == len(raw_df)

    backtester = Backtester(initial_capital=10_000, commission=0.001, slippage=0.001)
    strategy = MovingAverageCrossover(fast_period=10, slow_period=30)

    result = backtester.run(strategy, df)

    # Result envelope contract — these are what the API layer and
    # frontend report rendering depend on.
    for key in (
        "total_return",
        "annualized_return",
        "sharpe_ratio",
        "max_drawdown",
        "trades",
        "portfolio",
        "execution_costs",
        "execution_diagnostics",
    ):
        assert key in result, f"missing key in backtest result: {key}"

    assert math.isfinite(result["total_return"])
    assert math.isfinite(result["max_drawdown"])
    # Sharpe can be NaN on a flat-return run, but on this seed it should be finite.
    assert math.isfinite(result["sharpe_ratio"])

    # max_drawdown is reported as a non-negative magnitude (e.g. 0.20 for a 20% drawdown).
    assert result["max_drawdown"] >= 0

    assert isinstance(result["trades"], list)
    assert isinstance(result["portfolio"], pd.DataFrame)
    assert "total" in result["portfolio"].columns


def test_pipeline_handles_empty_data_gracefully(monkeypatch):
    """If the data layer hands back an empty frame, the backtester must
    not crash; it should return an empty dict per its documented contract."""
    dm = DataManager(use_provider_factory=False)
    monkeypatch.setattr(
        dm,
        "_fetch_yahoo_historical_data",
        lambda *args, **kwargs: pd.DataFrame(),
    )

    df = dm.get_historical_data("EMPTY")
    assert df.empty

    backtester = Backtester(initial_capital=10_000)
    strategy = MovingAverageCrossover(fast_period=10, slow_period=30)
    result = backtester.run(strategy, df)

    assert result == {}
