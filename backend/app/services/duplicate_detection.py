"""Configurable prototype duplicate detection for GPS-located reports."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Report
from app.schemas.report import ReportCreate
from app.utils.geo import distance_metres


def find_duplicate(db: Session, report_data: ReportCreate) -> Report | None:
    """Find a same-category report within configured time and distance thresholds."""
    if report_data.latitude is None or report_data.longitude is None:
        return None

    cutoff = datetime.now(timezone.utc) - timedelta(seconds=settings.duplicate_window_seconds)
    candidates = db.scalars(
        select(Report).where(
            Report.damage_type == report_data.damage_type,
            Report.created_at >= cutoff,
            Report.latitude.is_not(None),
            Report.longitude.is_not(None),
        )
    ).all()
    for candidate in candidates:
        if distance_metres(
            report_data.latitude,
            report_data.longitude,
            candidate.latitude,
            candidate.longitude,
        ) <= settings.duplicate_distance_metres:
            return candidate
    return None
