"""Database operations and business logic for road damage reports."""

from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import settings
from app.models import Report
from app.schemas.report import ReportCreate
from app.schemas.stats import DashboardStats
from app.services.duplicate_detection import find_duplicate
from app.services.image_storage import remove_report_image, save_annotated_image


class DuplicateReportError(Exception):
    """Raised when a report matches the configured duplicate rule."""

    def __init__(self, existing_report_id: str) -> None:
        self.existing_report_id = existing_report_id
        super().__init__("A matching report already exists.")


def create_report(db: Session, report_data: ReportCreate) -> tuple[Report, bool]:
    """Create once under a write lock; return the stored row and whether it is new."""
    annotated_image = report_data.annotated_image_data
    report_fields = report_data.model_dump(exclude={"annotated_image_data", "annotated_image_media_type"})
    image_path: Path | None = None
    try:
        if db.bind is not None and db.bind.dialect.name == "sqlite":
            # Serialize duplicate lookup + insert across SQLite connections.
            db.connection().exec_driver_sql("BEGIN IMMEDIATE")
        else:
            db.begin()

        if report_data.idempotency_key:
            existing = db.scalar(select(Report).where(Report.idempotency_key == report_data.idempotency_key))
            if existing is not None:
                db.commit()
                return existing, False

        duplicate = find_duplicate(db, report_data)
        if duplicate is not None:
            raise DuplicateReportError(duplicate.id)

        report = Report(**report_fields)
        db.add(report)
        db.flush()
        if annotated_image:
            image_path, report.image_reference = save_annotated_image(report.id, annotated_image)
        db.commit()
        db.refresh(report)
        return report, True
    except DuplicateReportError:
        db.rollback()
        raise
    except IntegrityError:
        db.rollback()
        if report_data.idempotency_key:
            existing = db.scalar(select(Report).where(Report.idempotency_key == report_data.idempotency_key))
            if existing is not None:
                return existing, False
        remove_report_image(image_path)
        raise
    except Exception:
        db.rollback()
        remove_report_image(image_path)
        raise


def get_report(db: Session, report_id: str) -> Report | None:
    return db.get(Report, report_id)


def list_reports(
    db: Session,
    *,
    damage_type: str | None = None,
    severity: str | None = None,
    status: str | None = None,
    start_date: datetime | None = None,
    end_date: datetime | None = None,
    limit: int | None = None,
) -> list[Report]:
    statement = select(Report)
    if damage_type:
        statement = statement.where(Report.damage_type == damage_type)
    if severity:
        statement = statement.where(Report.severity == severity)
    if status:
        statement = statement.where(func.lower(Report.status) == status.lower())
    if start_date:
        statement = statement.where(Report.created_at >= start_date)
    if end_date:
        statement = statement.where(Report.created_at <= end_date)
    statement = statement.order_by(Report.created_at.desc())
    if limit is not None:
        statement = statement.limit(limit)
    return list(db.scalars(statement).all())


def get_dashboard_stats(db: Session) -> DashboardStats:
    recent_cutoff = datetime.now(timezone.utc) - timedelta(hours=settings.recent_window_hours)
    total = db.scalar(select(func.count()).select_from(Report)) or 0
    recent_count = db.scalar(
        select(func.count()).select_from(Report).where(Report.created_at >= recent_cutoff)
    ) or 0
    counts = {
        value: db.scalar(select(func.count()).select_from(Report).where(func.lower(Report.damage_type) == value.lower())) or 0
        for value in ("Pothole", "Crack")
    }
    severities = {
        value: db.scalar(select(func.count()).select_from(Report).where(func.lower(Report.severity) == value.lower())) or 0
        for value in ("Minor", "Moderate", "Severe")
    }
    return DashboardStats(
        total_reports=total,
        pothole_count=counts["Pothole"],
        crack_count=counts["Crack"],
        minor_count=severities["Minor"],
        moderate_count=severities["Moderate"],
        severe_count=severities["Severe"],
        recent_report_count=recent_count,
        recent_window_hours=settings.recent_window_hours,
    )
