"""Read, manage and replay stored backtests."""

import logging
from typing import Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from backend.app.core.error_handler import AppException
from backend.app.schemas.backtest import (
    AdvancedHistorySaveRequest,
    BacktestRequest,
    BacktestResponse,
)
from backend.app.services.backtest import runtime as backtest_runtime
from backend.app.services.backtest.market_snapshot import (
    MarketSnapshot,
    restore_snapshot,
    sample_market_data,
)
from src.backtest.history import backtest_history
from src.backtest.provenance import SAMPLE_SOURCE, market_coverage
from src.utils.data_validation import ensure_json_serializable

router = APIRouter()
logger = logging.getLogger(__name__)
_BACKTEST_HISTORY_ERRORS = (AppException, OSError, RuntimeError, TypeError, ValueError)


@router.get("/history", summary="获取回测历史记录")
async def get_backtest_history(
    limit: int = 20,
    offset: int = 0,
    symbol: Optional[str] = None,
    strategy: Optional[str] = None,
    record_type: Optional[str] = None,
    summary_only: bool = False,
):
    """
    获取回测历史记录

    Args:
        limit: 返回记录数量限制 (默认20)
        symbol: 按股票代码过滤
        strategy: 按策略名称过滤
    """
    try:
        stats = backtest_history.get_statistics(
            symbol=symbol, strategy=strategy, record_type=record_type
        )
        history = backtest_history.get_history(
            limit=limit,
            offset=offset,
            symbol=symbol,
            strategy=strategy,
            record_type=record_type,
            summary_only=summary_only,
        )
        return ensure_json_serializable(
            {
                "success": True,
                "data": history,
                "total": stats.get("total_records", len(history)),
                "limit": limit,
                "offset": offset,
            }
        )
    except _BACKTEST_HISTORY_ERRORS as e:
        logger.error(f"Error fetching backtest history: {e}")
        return {"success": False, "error": str(e)}


@router.get("/history/stats", summary="获取回测历史统计")
async def get_backtest_stats(
    symbol: Optional[str] = None, strategy: Optional[str] = None, record_type: Optional[str] = None
):
    """获取回测历史统计信息"""
    try:
        stats = backtest_history.get_statistics(
            symbol=symbol, strategy=strategy, record_type=record_type
        )
        return ensure_json_serializable({"success": True, "data": stats})
    except _BACKTEST_HISTORY_ERRORS as e:
        logger.error(f"Error fetching backtest stats: {e}")
        return {"success": False, "error": str(e)}


@router.get("/history/export", summary="导出回测历史", response_class=Response)
def export_backtest_history():
    return Response(
        content=backtest_history.export_json(),
        media_type="application/json",
        headers={"Content-Disposition": 'attachment; filename="backtest-history.json"'},
    )


@router.get("/history/{record_id}", summary="获取特定回测记录")
async def get_backtest_record(record_id: str):
    """根据ID获取回测记录详情"""
    record = backtest_history.get_by_id(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="Record not found")
    result = record.get("result")
    if isinstance(result, dict) and "market_coverage" not in result:
        coverage = market_coverage(result)
        if coverage is not None:
            result["market_coverage"] = coverage
    return ensure_json_serializable({"success": True, "data": record})


@router.post("/history/{record_id}/replay", response_model=BacktestResponse, summary="复跑历史回测")
def replay_backtest_record(record_id: str, snapshot: MarketSnapshot | None = None):
    record = backtest_history.get_by_id(record_id)
    if not record:
        raise HTTPException(status_code=404, detail="Record not found")
    original_result = record.get("result") or {}
    inputs = original_result.get("replay_inputs")
    if not inputs:
        raise HTTPException(status_code=409, detail="该历史记录未保存复跑所需的输入")

    request = BacktestRequest.model_validate(inputs["request"])
    original_data = inputs["data"]
    replay_source = "provider"
    if snapshot is not None:
        try:
            data = restore_snapshot(snapshot)
        except (ValueError, TypeError, OverflowError, KeyError) as exc:
            raise HTTPException(status_code=422, detail="无法读取行情快照") from exc
        data.attrs.update(
            source=original_data["source"], price_adjustment=original_data["adjustment"]
        )
        replay_source = "snapshot"
    elif original_data["source"] == SAMPLE_SOURCE:
        data = sample_market_data()
        replay_source = "sample"
    else:
        data = backtest_runtime._fetch_backtest_data(
            request.symbol, request.start_date, request.end_date
        )
    current_data = backtest_runtime.describe_backtest_data(data)
    if snapshot is not None and current_data != original_data:
        raise HTTPException(status_code=409, detail="快照与这条回测记录的行情指纹不符")

    current_version = backtest_history.get_code_version()
    original_version = record.get("code_version", "unknown")
    arguments = request.model_dump(exclude={"strategy"})
    results, _ = backtest_runtime.run_backtest_pipeline(
        strategy_name=request.strategy,
        data=data,
        record_inputs=True,
        **arguments,
        **inputs["frictions"],
    )
    # Replay pins the saved rates and disables resolving today's market profile.
    if "ashare_frictions_applied" in original_result:
        results["ashare_frictions_applied"] = original_result["ashare_frictions_applied"]
    return BacktestResponse(
        success=True,
        data={
            "result": results,
            "original_total_return": record["metrics"].get("total_return"),
            "original_data": original_data,
            "current_data": current_data,
            "data_changed": current_data != original_data,
            "replay_source": replay_source,
            "original_code_version": original_version,
            "current_code_version": current_version,
        },
    )


@router.delete("/history/{record_id}", summary="删除回测记录")
async def delete_backtest_record(record_id: str):
    """删除特定回测记录"""
    success = backtest_history.delete(record_id)
    if not success:
        raise HTTPException(status_code=404, detail="Record not found")
    return {"success": True, "message": "Record deleted"}


@router.post("/history/advanced", summary="保存高级实验记录到历史")
async def save_advanced_history_record(request: AdvancedHistorySaveRequest):
    try:
        record_id = backtest_history.save(
            {
                "record_type": request.record_type,
                "title": request.title or "",
                "symbol": request.symbol,
                "strategy": request.strategy,
                "start_date": request.start_date,
                "end_date": request.end_date,
                "parameters": request.parameters,
                "metrics": request.metrics,
                "result": request.result,
            }
        )
        return ensure_json_serializable(
            {
                "success": True,
                "data": {
                    "record_id": record_id,
                },
            }
        )
    except _BACKTEST_HISTORY_ERRORS as e:
        logger.error(f"Error saving advanced history record: {e}", exc_info=True)
        return {"success": False, "error": str(e)}
