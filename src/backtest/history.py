"""
回测历史记录服务
保存和管理回测结果历史
"""

import json
import logging
import sqlite3
import subprocess
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any, Optional
from uuid import uuid4

from src.backtest.provenance import SAMPLE_SOURCE
from src.utils.config import PROJECT_ROOT
from src.utils.data_validation import ensure_json_serializable, normalize_backtest_results

logger = logging.getLogger(__name__)

SUMMARY_METRIC_FIELDS = [
    "total_return",
    "annualized_return",
    "sharpe_ratio",
    "max_drawdown",
    "win_rate",
    "num_trades",
    "total_trades",
    "final_value",
    "sortino_ratio",
    "volatility",
    "var_95",
    "calmar_ratio",
    "net_profit",
    "profit_factor",
    "recovery_factor",
    "expectancy",
    "avg_win",
    "avg_loss",
    "total_profit",
    "total_loss",
    "loss_rate",
    "avg_holding_days",
    "total_completed_trades",
    "has_open_position",
    "total_tasks",
    "successful",
    "average_return",
    "average_sharpe",
    "ranking_metric",
    "n_windows",
    "return_std",
    "positive_windows",
    "negative_windows",
    "train_period",
    "test_period",
    "step_size",
]


class BacktestHistory:
    """回测历史管理器"""

    def __init__(self, storage_path: str | Path | None = None, max_records: int = 100):
        """
        初始化回测历史管理器

        Args:
            storage_path: 存储路径，默认为项目根目录下的 data/backtest_history
            max_records: 最大保存记录数
        """
        if storage_path is None:
            # 使用项目根目录
            storage_path = PROJECT_ROOT / "data" / "backtest_history"

        self.storage_path = Path(storage_path)
        self.storage_path.mkdir(parents=True, exist_ok=True)
        self.history_file = self.storage_path / "history.json"
        self.sqlite_file = self.storage_path / "history.sqlite3"
        self.max_records = max_records
        self._load_history()

    @staticmethod
    def _build_summary_metrics(metrics: dict[str, Any]) -> dict[str, Any]:
        summary = {}

        def numeric(*keys: str) -> Any:
            # ``dict.get(key, 0)`` only falls back to 0 when the key is missing;
            # an explicit ``None`` (from older snapshots sanitised via
            # ``clean_data_for_json``, or batch payloads without computed
            # returns) would otherwise leak through and crash downstream
            # accumulators like ``get_statistics``.
            for key in keys:
                value = metrics.get(key)
                if value is not None:
                    return value
            return 0

        for field in SUMMARY_METRIC_FIELDS:
            if field == "total_trades":
                summary[field] = numeric("total_trades", "num_trades")
            elif field == "has_open_position":
                summary[field] = bool(metrics.get(field, False))
            else:
                summary[field] = numeric(field)

        return ensure_json_serializable(summary)

    @staticmethod
    def _merge_metric_sources(result: dict[str, Any]) -> dict[str, Any]:
        return {
            **(result.get("performance_metrics") or {}),
            **(result.get("metrics") or {}),
            **result,
        }

    @staticmethod
    def _build_record_summary(record: dict[str, Any]) -> dict[str, Any]:
        return ensure_json_serializable(
            {
                "id": record.get("id"),
                "timestamp": record.get("timestamp"),
                "record_type": record.get("record_type", "backtest"),
                "title": record.get("title", ""),
                "code_version": record.get("code_version", "unknown"),
                "strategy_version": record.get(
                    "strategy_version", record.get("code_version", "unknown")
                ),
                "symbol": record.get("symbol", "Unknown"),
                "strategy": record.get("strategy", "Unknown"),
                "start_date": record.get("start_date", ""),
                "end_date": record.get("end_date", ""),
                "metrics": record.get("metrics", {}),
                "data_source": record.get("data_source"),
                "summary_only": True,
            }
        )

    @staticmethod
    def get_code_version() -> str:
        try:
            completed = subprocess.run(
                ["git", "rev-parse", "--short", "HEAD"],
                cwd=str(PROJECT_ROOT),
                capture_output=True,
                text=True,
                check=True,
            )
            return completed.stdout.strip() or "unknown"
        except Exception:
            return "unknown"

    def _load_history(self):
        """Migrate or repair existing records once in the SQLite transaction."""
        try:
            self._ensure_database()
            with closing(sqlite3.connect(self.sqlite_file)) as connection, connection:
                connection.execute("BEGIN IMMEDIATE")
                if connection.execute("PRAGMA user_version").fetchone()[0] >= 1:
                    return
                records = self._load_from_database(connection)
                imported = not records and self.history_file.exists()
                if imported:
                    with self.history_file.open(encoding="utf-8") as source:
                        data = json.load(source)
                    records = data if isinstance(data, list) else data.get("history", [])
                repaired, changed = self._repair_records(records)
                if imported or changed:
                    self._write_records(connection, repaired)
                connection.execute("PRAGMA user_version = 1")
        except Exception as e:
            logger.warning(f"Failed to load history: {e}")

    def _ensure_database(self):
        with closing(sqlite3.connect(self.sqlite_file)) as connection, connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS backtest_history (
                    id TEXT PRIMARY KEY,
                    timestamp TEXT NOT NULL,
                    record_type TEXT,
                    title TEXT,
                    code_version TEXT,
                    strategy_version TEXT,
                    symbol TEXT,
                    strategy TEXT,
                    start_date TEXT,
                    end_date TEXT,
                    parameters_json TEXT,
                    metrics_json TEXT,
                    result_json TEXT
                )
                """
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS idx_backtest_history_timestamp ON backtest_history(timestamp DESC)"
            )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS idx_backtest_history_filters ON backtest_history(record_type, symbol, strategy)"
            )
            connection.commit()

    def _load_from_database(
        self,
        connection: sqlite3.Connection,
        *,
        include_result: bool = True,
        record_id: str | None = None,
    ) -> list[dict[str, Any]]:
        rows = connection.execute(
            """
            SELECT id, timestamp, record_type, title, code_version, strategy_version,
                   symbol, strategy, start_date, end_date, parameters_json, metrics_json,
                   CASE WHEN :include_result THEN result_json END,
                   CASE WHEN json_valid(result_json)
                        THEN json_extract(result_json, '$.replay_inputs.data.source') END
            FROM backtest_history
            WHERE :record_id IS NULL OR id = :record_id
            ORDER BY timestamp DESC, rowid DESC
            """,
            {"record_id": record_id, "include_result": include_result},
        ).fetchall()

        records = []
        for row in rows:
            records.append(
                {
                    "id": row[0],
                    "timestamp": row[1],
                    "record_type": row[2],
                    "title": row[3],
                    "code_version": row[4],
                    "strategy_version": row[5],
                    "symbol": row[6],
                    "strategy": row[7],
                    "start_date": row[8],
                    "end_date": row[9],
                    "parameters": json.loads(row[10]) if row[10] else {},
                    "metrics": json.loads(row[11]) if row[11] else {},
                    "result": json.loads(row[12]) if row[12] else {},
                    "data_source": row[13],
                }
            )

        return records

    def _repair_records(self, records: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
        repaired = []
        changed = False
        for record in records:
            normalized_record = dict(record)
            normalized_record.setdefault("record_type", "backtest")
            normalized_record.setdefault("title", "")
            normalized_record.setdefault("code_version", "unknown")
            normalized_record.setdefault(
                "strategy_version", normalized_record.get("code_version", "unknown")
            )
            original_result = record.get("result")
            if isinstance(original_result, dict):
                if normalized_record.get("record_type") == "backtest":
                    normalized_result = ensure_json_serializable(
                        normalize_backtest_results(original_result)
                    )
                else:
                    normalized_result = ensure_json_serializable(original_result)
                if normalized_result != original_result:
                    changed = True
                normalized_record["result"] = normalized_result

                if normalized_record.get("record_type") == "backtest":
                    metrics = self._merge_metric_sources(normalized_result)
                else:
                    metrics = {
                        **self._merge_metric_sources(normalized_result),
                        **(normalized_record.get("metrics") or {}),
                    }
                normalized_metrics = self._build_summary_metrics(metrics)
                if normalized_metrics != record.get("metrics"):
                    changed = True
                normalized_record["metrics"] = normalized_metrics

            repaired.append(normalized_record)
        return repaired, changed

    @staticmethod
    def _write_records(connection: sqlite3.Connection, records: list[dict[str, Any]]) -> None:
        connection.executemany(
            """
            INSERT INTO backtest_history (
                id, timestamp, record_type, title, code_version, strategy_version,
                symbol, strategy, start_date, end_date,
                parameters_json, metrics_json, result_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                record_type=excluded.record_type, title=excluded.title,
                code_version=excluded.code_version, strategy_version=excluded.strategy_version,
                parameters_json=excluded.parameters_json, metrics_json=excluded.metrics_json,
                result_json=excluded.result_json
            """,
            [
                (
                    record.get("id"),
                    record.get("timestamp"),
                    record.get("record_type", "backtest"),
                    record.get("title", ""),
                    record.get("code_version", "unknown"),
                    record.get("strategy_version", record.get("code_version", "unknown")),
                    record.get("symbol", "Unknown"),
                    record.get("strategy", "Unknown"),
                    record.get("start_date", ""),
                    record.get("end_date", ""),
                    json.dumps(record.get("parameters", {}), ensure_ascii=False),
                    json.dumps(record.get("metrics", {}), ensure_ascii=False),
                    json.dumps(record.get("result", {}), ensure_ascii=False),
                )
                for record in records
            ],
        )

    def save(self, result: dict[str, Any]) -> str:
        """
        保存回测结果

        Args:
            result: 回测结果字典

        Returns:
            记录ID
        """
        record_type = result.get("record_type", "backtest")
        if record_type == "backtest":
            result = normalize_backtest_results(result)
        result = ensure_json_serializable(result)
        record_id = f"bt_{uuid4().hex}"
        code_version = result.get("code_version") or self.get_code_version()
        record = {
            "id": record_id,
            "timestamp": datetime.now().isoformat(),
            "record_type": record_type,
            "title": result.get("title", ""),
            "code_version": code_version,
            "strategy_version": result.get("strategy_version") or code_version,
            "symbol": result.get("symbol", "Unknown"),
            "strategy": result.get("strategy", "Unknown"),
            "start_date": result.get("start_date", ""),
            "end_date": result.get("end_date", ""),
            "parameters": result.get("parameters", {}),
            "metrics": self._build_summary_metrics(self._merge_metric_sources(result)),
            "result": result.get("result") or result.get("backtest_result") or result,
        }
        with closing(sqlite3.connect(self.sqlite_file)) as connection, connection:
            self._write_records(connection, [record])
            connection.execute(
                """
                DELETE FROM backtest_history WHERE rowid IN (
                    SELECT rowid FROM backtest_history ORDER BY timestamp DESC, rowid DESC
                    LIMIT -1 OFFSET ?
                )
                """,
                (self.max_records,),
            )
        logger.info(f"Saved backtest record: {record_id}")
        return record_id

    def _filter_history(
        self, symbol=None, strategy=None, record_type=None, *, include_result=True
    ) -> list[dict]:
        """Return filtered history records without pagination."""
        with closing(sqlite3.connect(self.sqlite_file)) as connection:
            filtered = self._load_from_database(connection, include_result=include_result)

        if symbol:
            filtered = [
                record for record in filtered if record.get("symbol", "").upper() == symbol.upper()
            ]

        if strategy:
            filtered = [
                record
                for record in filtered
                if record.get("strategy", "").lower() == strategy.lower()
            ]

        if record_type:
            filtered = [
                record
                for record in filtered
                if record.get("record_type", "backtest").lower() == record_type.lower()
            ]

        return filtered

    def get_history(
        self,
        limit: int | None = 20,
        symbol: str | None = None,
        strategy: str | None = None,
        record_type: str | None = None,
        offset: int = 0,
        summary_only: bool = False,
    ) -> list[dict]:
        """
        获取历史记录

        Args:
            limit: 返回记录数量限制
            symbol: 按股票代码过滤
            strategy: 按策略名称过滤

        Returns:
            历史记录列表
        """
        filtered = self._filter_history(
            symbol=symbol,
            strategy=strategy,
            record_type=record_type,
            include_result=not summary_only,
        )
        start = max(offset, 0)
        end = start + limit if limit is not None else None
        page = filtered[start:end]
        if summary_only:
            return [self._build_record_summary(record) for record in page]
        return page

    def get_by_id(self, record_id: str) -> Optional[dict]:
        """
        根据ID获取记录

        Args:
            record_id: 记录ID

        Returns:
            记录详情或 None
        """
        with closing(sqlite3.connect(self.sqlite_file)) as connection:
            records = self._load_from_database(connection, record_id=record_id)
        return records[0] if records else None

    def delete(self, record_id: str) -> bool:
        """Delete one history record."""
        with closing(sqlite3.connect(self.sqlite_file)) as connection, connection:
            cursor = connection.execute("DELETE FROM backtest_history WHERE id = ?", (record_id,))
        return cursor.rowcount > 0

    def clear(self):
        """清空所有历史记录"""
        with closing(sqlite3.connect(self.sqlite_file)) as connection, connection:
            connection.execute("DELETE FROM backtest_history")

    def export_json(self) -> str:
        """Export a snapshot in the same format accepted by the legacy importer."""
        return json.dumps(self.get_history(limit=None), ensure_ascii=False, indent=2)

    def get_statistics(
        self, symbol: str | None = None, strategy: str | None = None, record_type: str | None = None
    ) -> dict[str, Any]:
        """
        获取历史统计信息

        Returns:
            统计信息字典
        """
        filtered_history = self._filter_history(
            symbol=symbol, strategy=strategy, record_type=record_type, include_result=False
        )

        research = [record for record in filtered_history if record["data_source"] != SAMPLE_SOURCE]
        strategies = {}
        symbols = {}
        record_types = {}
        total_return = 0

        for record in research:
            strategy = record.get("strategy", "Unknown")
            symbol = record.get("symbol", "Unknown")
            record_type = record.get("record_type", "backtest")

            strategies[strategy] = strategies.get(strategy, 0) + 1
            symbols[symbol] = symbols.get(symbol, 0) + 1
            total_return += record.get("metrics", {}).get("total_return", 0)
            record_types[record_type] = record_types.get(record_type, 0) + 1

        return {
            "total_records": len(filtered_history),
            "sample_records": len(filtered_history) - len(research),
            "research_records": len(research),
            "strategies": strategies,
            "symbols": symbols,
            "record_types": record_types,
            "avg_return": total_return / len(research) if len(record_types) == 1 else None,
            "strategy_count": len(strategies),
            "latest_record_at": filtered_history[0].get("timestamp") if filtered_history else None,
            "most_tested_symbol": max(symbols, key=symbols.get) if symbols else None,
            "most_used_strategy": max(strategies, key=strategies.get) if strategies else None,
        }


# 全局实例
backtest_history = BacktestHistory()
