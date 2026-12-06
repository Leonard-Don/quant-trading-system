"""Route-surface registry for backend endpoints without direct frontend entry.

This file is intentionally small and explicit: every public backend route that
has no production frontend call site must be classified here so future audits do
not confuse API-only / compatibility surfaces with accidental dead code.
"""

from __future__ import annotations

from typing import Final, TypedDict


class RouteSurfaceRow(TypedDict):
    status: str
    owner: str
    entry_strategy: str
    removal_condition: str


ROUTE_SURFACE_REGISTRY: Final[dict[str, RouteSurfaceRow]] = {
    "GET /backtest/history/export": {
        "status": "api_only",
        "owner": "backtest history",
        "entry_strategy": "Export a portable JSON snapshot for users and automation.",
        "removal_condition": "Remove after a replacement export format and migration path are available.",
    },
    "POST /analysis/comprehensive": {
        "status": "api_only",
        "owner": "analysis API compatibility",
        "entry_strategy": "Keep as API-only aggregate for notebooks/scripts; new UI should compose the narrower analysis endpoints already used by frontend panels.",
        "removal_condition": "Remove only after no external notebook/script depends on the aggregate comprehensive-analysis payload.",
    },
    "POST /backtest/report/base64": {
        "status": "api_only",
        "owner": "report export automation",
        "entry_strategy": "Keep for automation/download clients that need an embeddable base64 report; UI flows should prefer rendered dashboard/export utilities.",
        "removal_condition": "Remove after report export automation migrates to file/download endpoints or frontend export utilities.",
    },
    **{
        f"POST /backtest/{path}{suffix}": {
            "status": "api_only",
            "owner": "advanced backtest API",
            "entry_strategy": "Keep the direct and queued endpoints for API clients running advanced backtest studies.",
            "removal_condition": "Remove only after verifying that API clients no longer use the endpoint.",
        }
        for path in ("compare/significance", "impact-analysis", "monte-carlo", "multi-period")
        for suffix in ("", "/async")
    },
    "GET /infrastructure/status": {
        "status": "api_only",
        "owner": "infrastructure operations",
        "entry_strategy": "Keep the status endpoint for operations clients.",
        "removal_condition": "Remove after verifying that operations clients and probes no longer use the endpoint.",
    },
    "GET /market-data/sources/health": {
        "status": "api_only",
        "owner": "market-data operations",
        "entry_strategy": "Keep as ops/admin diagnostics; do not add to user-facing trading panels unless an admin health surface is explicitly built.",
        "removal_condition": "Remove after market-data provider health is represented in infrastructure diagnostics or external monitoring.",
    },
    "GET /system/status": {
        "status": "deprecated_compat",
        "owner": "legacy system dashboard compatibility",
        "entry_strategy": "Do not wire to new UI; prefer infrastructure diagnostics and health checks for active operations surfaces.",
        "removal_condition": "Remove after saved dashboards and probes migrate to infrastructure health/diagnostics routes.",
    },
    "GET /system/performance": {
        "status": "deprecated_compat",
        "owner": "legacy system dashboard compatibility",
        "entry_strategy": "Do not wire to new UI; prefer infrastructure diagnostics and telemetry-specific monitoring.",
        "removal_condition": "Remove after saved dashboards and probes migrate to infrastructure health/diagnostics routes.",
    },
    "GET /system/health-check": {
        "status": "deprecated_compat",
        "owner": "legacy system dashboard compatibility",
        "entry_strategy": "Do not wire to new UI; prefer infrastructure health checks for active operations surfaces.",
        "removal_condition": "Remove after saved probes migrate to infrastructure health/diagnostics routes.",
    },
    "GET /system/metrics": {
        "status": "deprecated_compat",
        "owner": "legacy system dashboard compatibility",
        "entry_strategy": "Do not wire to new UI; prefer infrastructure telemetry or external monitoring for metrics views.",
        "removal_condition": "Remove after saved dashboards and probes migrate to infrastructure telemetry/monitoring.",
    },
    "GET /system/dependencies": {
        "status": "deprecated_compat",
        "owner": "legacy system dashboard compatibility",
        "entry_strategy": "Do not wire to new UI; prefer infrastructure diagnostics for dependency status.",
        "removal_condition": "Remove after saved probes migrate to infrastructure diagnostics routes.",
    },
}
