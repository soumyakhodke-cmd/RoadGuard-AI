"""Health and integration status endpoints."""

from fastapi import APIRouter

from app.config import settings

router = APIRouter(tags=["system"])


@router.get("/health")
def health_check() -> dict[str, str]:
    """Return a lightweight service health response."""
    return {"status": "ok", "application": settings.app_name}

\n