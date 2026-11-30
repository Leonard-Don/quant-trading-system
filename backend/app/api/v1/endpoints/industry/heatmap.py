"""Heatmap / snapshot / bootstrap routes for the industry sub-router.

Routes here cover ``/industries/heatmap*`` plus the cold-start
``/bootstrap`` endpoint that warms the heatmap + leader caches.
"""

import logging
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import ValidationError as PydanticValidationError

from backend.app.core.error_handler import AppException
from backend.app.schemas.industry import (
    HeatmapDataItem,
    HeatmapHistoryItem,
    HeatmapHistoryResponse,
    HeatmapResponse,
    IndustryBootstrapResponse,
    IndustryRankResponse,
    LeaderBoardsResponse,
)
from backend.app.services.industry import runtime as industry_runtime

logger = logging.getLogger(__name__)
router = APIRouter()

_INDUSTRY_ENDPOINT_ERRORS = (
    ConnectionError,
    KeyError,
    OSError,
    PydanticValidationError,
    RuntimeError,
    TimeoutError,
    TypeError,
    ValueError,
)
_INDUSTRY_WARMUP_ERRORS = (AppException, *_INDUSTRY_ENDPOINT_ERRORS)


def _get_heatmap_fallback_response(cache_key: str, days: int) -> Optional[HeatmapResponse]:
    stale = industry_runtime._get_stale_endpoint_cache(cache_key)
    if stale is not None:
        logger.warning("Using stale cache for heatmap: %s", cache_key)
        return stale
    history_result = industry_runtime._build_heatmap_response_from_history(days)
    if history_result is not None:
        logger.warning("Using heatmap history snapshot for %s", cache_key)
        industry_runtime._schedule_heatmap_refresh(days)
        return history_result
    return None


@router.get("/industries/heatmap", response_model=HeatmapResponse)
def get_industry_heatmap(
    days: int = Query(5, ge=1, le=90, description="分析周期（天）"),
) -> HeatmapResponse:
    """
    获取行业热力图数据

    返回所有行业的涨跌幅和市值数据，用于渲染热力图可视化。
    """
    cache_key = f"heatmap:v2:{days}"
    try:
        # 端点级缓存
        cached = industry_runtime._get_endpoint_cache(cache_key)
        if cached is not None:
            return cached

        history_result = industry_runtime._build_heatmap_response_from_history(days)
        if history_result is not None:
            industry_runtime._schedule_heatmap_refresh(days)
            return history_result

        return industry_runtime._load_live_heatmap_response(days)
    except HTTPException:
        raise
    except AppException:
        fallback = _get_heatmap_fallback_response(cache_key, days)
        if fallback is not None:
            return fallback
        raise
    except _INDUSTRY_ENDPOINT_ERRORS as exc:
        logger.error("Error getting industry heatmap: %s", exc)
        fallback = _get_heatmap_fallback_response(cache_key, days)
        if fallback is not None:
            return fallback
        raise AppException(
            message=str(exc),
            error_code="INDUSTRY_HEATMAP_FAILED",
            status_code=500,
        ) from exc


@router.get("/industries/heatmap/history", response_model=HeatmapHistoryResponse)
def get_industry_heatmap_history(
    limit: int = Query(10, ge=1, le=50, description="返回快照数量"),
    days: Optional[int] = Query(None, ge=1, le=90, description="按周期过滤"),
) -> HeatmapHistoryResponse:
    """
    获取行业热力图历史快照。

    用于行业热度模块的历史回放。当前返回服务端近期保留的快照窗口。
    """
    industry_runtime._load_heatmap_history_from_disk()
    with industry_runtime._heatmap_history_lock:
        items = list(industry_runtime._heatmap_history)

    if days is not None:
        items = [item for item in items if int(item.get("days", 0) or 0) == days]

    history_items = [
        HeatmapHistoryItem(
            snapshot_id=item.get("snapshot_id", ""),
            days=item.get("days", 0),
            captured_at=item.get("captured_at", ""),
            update_time=item.get("update_time", ""),
            max_value=item.get("max_value", 0),
            min_value=item.get("min_value", 0),
            industries=[
                HeatmapDataItem(**industry_item) for industry_item in item.get("industries", [])
            ],
        )
        for item in items[:limit]
    ]
    return HeatmapHistoryResponse(items=history_items)


@router.get("/bootstrap", response_model=IndustryBootstrapResponse)
def get_industry_bootstrap(
    days: int = Query(5, ge=1, le=90, description="热力图与默认热度排序使用的周期"),
    ranking_top_n: int = Query(50, ge=1, le=100, description="预热排行榜条数"),
    leader_top_n: int = Query(20, ge=1, le=100, description="预热龙头股总条数"),
    top_industries: int = Query(5, ge=1, le=20, description="龙头股从前N个热门行业中选取"),
    per_industry: int = Query(5, ge=1, le=20, description="每个行业选取的龙头数量"),
) -> IndustryBootstrapResponse:
    cache_key = f"industry_bootstrap:v2:{days}:{ranking_top_n}:{leader_top_n}:{top_industries}:{per_industry}"
    cached = industry_runtime._get_endpoint_cache(cache_key)
    if cached is not None:
        return industry_runtime._hydrate_bootstrap_with_cached_leaders(
            cached,
            cache_key,
            leader_top_n,
            top_industries,
            per_industry,
        )

    errors: dict[str, str] = {}
    try:
        analyzer = industry_runtime.get_industry_analyzer()
        heatmap_data = analyzer.get_industry_heatmap_data(days=days)
        heatmap = industry_runtime._serialize_heatmap_response(heatmap_data)
        if heatmap.industries:
            industry_runtime._set_endpoint_cache(f"heatmap:v2:{days}", heatmap)
            industry_runtime._append_heatmap_history(days, heatmap)

        ranking_rows: list[dict[str, Any]] = []
        hot_industries: list[IndustryRankResponse] = []
        try:
            ranking_rows = analyzer.rank_industries(
                top_n=max(ranking_top_n, top_industries),
                sort_by="total_score",
                ascending=False,
                lookback_days=days,
            )
            hot_industries = industry_runtime._build_hot_industry_rank_responses(
                analyzer, ranking_rows[:ranking_top_n]
            )
        except _INDUSTRY_WARMUP_ERRORS as exc:
            logger.warning("Industry bootstrap ranking warmup failed: %s", exc)
            errors["ranking"] = "行业排行榜预热失败"

        leader_payload = LeaderBoardsResponse()
        try:
            leader_source_rows = ranking_rows[: max(top_industries, 0)] if ranking_rows else None
            leader_source_names = {
                row.get("industry_name")
                for row in (leader_source_rows or [])
                if row.get("industry_name")
            } or None
            bootstrapped_leaders = industry_runtime._get_bootstrap_leader_payload(
                top_n=leader_top_n,
                top_industries=top_industries,
                per_industry=per_industry,
                analyzer=analyzer,
                hot_industries=leader_source_rows,
                top_industry_names=leader_source_names,
            )
            if bootstrapped_leaders is not None:
                leader_payload = bootstrapped_leaders
            if leader_payload.errors:
                errors.update(
                    {f"leaders_{key}": value for key, value in leader_payload.errors.items()}
                )
        except _INDUSTRY_WARMUP_ERRORS as exc:
            logger.warning("Industry bootstrap leader warmup failed: %s", exc)
            errors["leaders"] = "龙头股榜单预热失败"

        payload = IndustryBootstrapResponse(
            days=days,
            ranking_top_n=ranking_top_n,
            ranking_type="gainers",
            ranking_sort_by="total_score",
            ranking_order="desc",
            heatmap=heatmap,
            hot_industries=hot_industries,
            leaders=leader_payload,
            errors=errors,
        )
        if payload.heatmap.industries:
            industry_runtime._set_endpoint_cache(cache_key, payload)
        return industry_runtime._hydrate_bootstrap_with_cached_leaders(
            payload,
            cache_key,
            leader_top_n,
            top_industries,
            per_industry,
        )
    except HTTPException:
        raise
    except AppException:
        stale = industry_runtime._get_stale_endpoint_cache(cache_key)
        if stale is not None:
            logger.warning("Using stale cache for industry bootstrap: %s", cache_key)
            return stale
        raise
    except _INDUSTRY_ENDPOINT_ERRORS as exc:
        logger.error("Error building industry bootstrap payload: %s", exc)
        stale = industry_runtime._get_stale_endpoint_cache(cache_key)
        if stale is not None:
            logger.warning("Using stale cache for industry bootstrap: %s", cache_key)
            return stale
        raise AppException(
            message=str(exc),
            error_code="INDUSTRY_BOOTSTRAP_FAILED",
            status_code=500,
        ) from exc
