from __future__ import annotations

from functools import cache
from pathlib import Path
from typing import Any

from fastapi import FastAPI

from backend.app.api.v1.api import api_router
from backend.app.api.v1.route_surface_registry import ROUTE_SURFACE_REGISTRY

ROOT = Path(__file__).resolve().parents[2]
FRONTEND_SRC = ROOT / "frontend/src"

HTTP_METHODS = {"get", "post", "put", "delete", "patch"}
ALLOWED_STATUSES = {"frontend_entry", "deprecated_compat", "api_only", "internal_support"}


@cache
def _routes() -> list[dict[str, Any]]:
    app = FastAPI()
    app.include_router(api_router)
    return [
        {
            "key": f"{method.upper()} {path}",
            "path": path,
            "deprecated": operation.get("deprecated", False),
        }
        for path, methods in app.openapi()["paths"].items()
        for method, operation in methods.items()
        if method in HTTP_METHODS
    ]


def _frontend_text() -> str:
    chunks: list[str] = []
    for path in FRONTEND_SRC.rglob("*"):
        if path.suffix not in {".js", ".jsx", ".ts", ".tsx"}:
            continue
        if "__tests__" in path.parts or path.name.endswith(
            (".test.js", ".test.jsx", ".spec.js", ".spec.jsx")
        ):
            continue
        chunks.append(path.read_text(encoding="utf-8", errors="ignore"))
    return "\n".join(chunks)


def _route_has_frontend_entry(route: dict[str, Any], frontend_text: str) -> bool:
    path = route["path"]
    static_prefix = path.split("{")[0].rstrip("/")
    candidates = {path, static_prefix}
    return any(candidate and candidate in frontend_text for candidate in candidates)


def test_public_backend_routes_without_frontend_entry_are_classified():
    frontend_text = _frontend_text()
    orphan_route_keys = {
        route["key"] for route in _routes() if not _route_has_frontend_entry(route, frontend_text)
    }

    assert orphan_route_keys <= set(ROUTE_SURFACE_REGISTRY)

    for route_key in orphan_route_keys:
        row = ROUTE_SURFACE_REGISTRY[route_key]
        assert row["status"] in ALLOWED_STATUSES
        assert row["owner"]
        assert row["entry_strategy"]
        assert row["removal_condition"]


def test_deprecated_routes_have_compatibility_exit_plan():
    frontend_text = _frontend_text()
    deprecated_without_frontend = {
        route["key"]
        for route in _routes()
        if route["deprecated"] and not _route_has_frontend_entry(route, frontend_text)
    }

    assert deprecated_without_frontend
    for route_key in deprecated_without_frontend:
        row = ROUTE_SURFACE_REGISTRY[route_key]
        assert row["status"] == "deprecated_compat"
        assert row["removal_condition"] != "keep indefinitely"


def test_route_surface_registry_has_no_stale_entries():
    route_keys = {route["key"] for route in _routes()}
    assert set(ROUTE_SURFACE_REGISTRY) <= route_keys
