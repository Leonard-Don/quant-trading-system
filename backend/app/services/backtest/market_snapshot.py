"""Portable snapshots of the normalized bars passed to a single backtest."""

from typing import Annotated, Literal

import numpy as np
import pandas as pd
from pydantic import BaseModel, Field, StringConstraints

from src.backtest.provenance import SAMPLE_SOURCE

MAX_BARS = 25_000
MAX_COLUMNS = 32
_Cell = Annotated[str, StringConstraints(max_length=100)]
_DType = Literal["float64", "float32", "int64", "int32", "uint64", "uint32", "bool", "object"]


class SnapshotColumn(BaseModel):
    name: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    dtype: _DType
    values: list[_Cell | None] = Field(max_length=MAX_BARS)


class MarketSnapshot(BaseModel):
    version: Literal[1]
    unit: Literal["s", "ms", "us", "ns"]
    timezone: _Cell | None
    index_name: _Cell | None
    # Epoch values are decimal strings so a JavaScript reader can round-trip int64.
    dates: list[Annotated[str, StringConstraints(pattern=r"^-?[0-9]{1,19}$")]] = Field(
        min_length=1, max_length=MAX_BARS
    )
    columns: list[SnapshotColumn] = Field(min_length=1, max_length=MAX_COLUMNS)


def make_snapshot(data: pd.DataFrame) -> MarketSnapshot:
    index = data.index
    if (
        not isinstance(index, pd.DatetimeIndex)
        or index.hasnans
        or not data.columns.is_unique
        or len(data) > MAX_BARS
        or len(data.columns) > MAX_COLUMNS
    ):
        raise ValueError("当前行情不支持导出快照")
    columns = []
    for name, series in data.items():
        if str(series.dtype) == "object" and not all(
            isinstance(value, str) for value in series.dropna()
        ):
            raise ValueError("快照仅支持数值、布尔值和文本列")
        values = [None if pd.isna(value) else str(value) for value in series]
        columns.append(SnapshotColumn(name=name, dtype=str(series.dtype), values=values))
    return MarketSnapshot(
        version=1,
        unit=index.unit,
        timezone=str(index.tz) if index.tz is not None else None,
        index_name=index.name,
        dates=[str(value) for value in index.asi8],
        columns=columns,
    )


def restore_snapshot(snapshot: MarketSnapshot) -> pd.DataFrame:
    names = [col.name for col in snapshot.columns]
    if len(set(names)) != len(names) or any(
        len(col.values) != len(snapshot.dates) for col in snapshot.columns
    ):
        raise ValueError("快照中的列重复或行数不一致")
    epochs = np.asarray(snapshot.dates, dtype="int64").astype(f"datetime64[{snapshot.unit}]")
    index = pd.DatetimeIndex(epochs, name=snapshot.index_name)
    if snapshot.timezone is not None:
        index = index.tz_localize("UTC").tz_convert(snapshot.timezone)

    data = {}
    for col in snapshot.columns:
        if col.dtype == "bool":
            if any(value not in {"True", "False"} for value in col.values):
                raise ValueError("快照包含无效布尔值")
            data[col.name] = np.asarray([value == "True" for value in col.values])
        else:
            data[col.name] = np.asarray(col.values, dtype=col.dtype)
    return pd.DataFrame(data, index=index)


def sample_market_data() -> pd.DataFrame:
    index = pd.bdate_range("2024-01-02", periods=96, name="date")
    day = np.arange(len(index))
    close = 100.0 + day * 0.25 + (day % 12 - 6) * 0.35
    data = pd.DataFrame(
        {
            "open": close - 0.15,
            "high": close + 0.50,
            "low": close - 0.50,
            "close": close,
            "volume": 100_000 + (day % 11) * 1_000,
        },
        index=index,
    )
    data.attrs.update(source=SAMPLE_SOURCE, price_adjustment="synthetic")
    return data
