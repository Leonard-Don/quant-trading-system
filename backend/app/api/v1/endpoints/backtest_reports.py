"""Generate downloadable backtest reports."""

import base64
import logging
from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from backend.app.core.error_handler import AppException
from backend.app.services.backtest import runtime as backtest_runtime
from src.utils.data_validation import ensure_json_serializable, normalize_backtest_results

router = APIRouter()
logger = logging.getLogger(__name__)
_BACKTEST_REPORT_ERRORS = (AppException, OSError, RuntimeError, TypeError, ValueError)


class ReportRequest(BaseModel):
    """报告生成请求"""

    symbol: str
    strategy: str
    backtest_result: Optional[dict[str, Any]] = None
    parameters: Optional[dict[str, Any]] = None
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    initial_capital: float = 10000
    commission: float = 0.001
    slippage: float = 0.001


def _build_report_pdf(request: ReportRequest) -> tuple[bytes, str]:
    """Generate report bytes and filename through a single shared path."""
    from src.reporting import pdf_generator

    backtest_result = request.backtest_result

    if not backtest_result:
        backtest_result, _ = backtest_runtime.run_backtest_pipeline(
            symbol=request.symbol,
            strategy_name=request.strategy,
            parameters=request.parameters,
            start_date=request.start_date,
            end_date=request.end_date,
            initial_capital=request.initial_capital,
            commission=request.commission,
            slippage=request.slippage,
            record_inputs=True,
        )
    else:
        backtest_result = ensure_json_serializable(normalize_backtest_results(backtest_result))

    pdf_content = pdf_generator.generate_backtest_report(
        backtest_result=backtest_result,
        symbol=request.symbol,
        strategy=request.strategy,
        parameters=request.parameters,
    )
    filename = (
        f"backtest_report_{request.symbol}_{request.strategy}_"
        f"{datetime.now().strftime('%Y%m%d')}.pdf"
    )
    return pdf_content, filename


@router.post("/report", summary="生成回测报告 PDF")
async def generate_report(request: ReportRequest):
    """
    生成策略回测报告 PDF

    如果提供了 backtest_result，则直接使用；
    否则会先运行回测再生成报告。
    """
    try:
        pdf_content, filename = _build_report_pdf(request)

        return Response(
            content=pdf_content,
            media_type="application/pdf",
            headers={"Content-Disposition": f"attachment; filename={filename}"},
        )

    except HTTPException:
        raise
    except _BACKTEST_REPORT_ERRORS as e:
        logger.error(f"Error generating report: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/report/base64", summary="生成回测报告 (Base64)")
async def generate_report_base64(request: ReportRequest):
    """
    生成策略回测报告并返回 Base64 编码
    适用于前端直接下载
    """
    try:
        pdf_content, filename = _build_report_pdf(request)
        pdf_base64 = base64.b64encode(pdf_content).decode("utf-8")

        return {
            "success": True,
            "data": {
                "pdf_base64": pdf_base64,
                "filename": filename,
                "content_type": "application/pdf",
            },
        }

    except HTTPException:
        raise
    except _BACKTEST_REPORT_ERRORS as e:
        logger.error(f"Error generating report: {e}", exc_info=True)
        return {"success": False, "error": str(e)}
