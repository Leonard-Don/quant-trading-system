"""HTTP routers for the industry API.

The layering charter is documented in ``docs/architecture/industry-layering.md``.
"""

from fastapi import APIRouter

from . import heatmap, leaders, rotation

router = APIRouter()
router.include_router(heatmap.router)
router.include_router(leaders.router)
router.include_router(rotation.router)
