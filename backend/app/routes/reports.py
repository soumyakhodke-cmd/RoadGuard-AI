"""Report management and dashboard API routes."""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Report
from app.schemas.report import ReportCreate, ReportRead
from app.schemas.stats import DashboardStats
from app.services.report_service import (
    DuplicateReportError,
    create_report,
    get_dashboard_stats,
    get_report,
    list_reports,
)
from app.services.websocket_manager import report_connections

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])
DbSession = Annotated[Session, Depends(get_db)]


def normalize_category(value: str | None) -> str | None:
    if value is None:
        return None
    return {"pothole": "Pothole", "crack": "Crack"}[value.lower()]


def normalize_severity(value: str | None) -> str | None:
    if value is None:
        return None
    return {"minor": "Minor", "moderate": "Moderate", "severe": "Severe"}[value.lower()]


@router.post("", response_model=ReportRead, status_code=status.HTTP_201_CREATED)
async def create_report_endpoint(payload: ReportCreate, db: DbSession):
    try:
        report, created = await run_in_threadpool(create_report, db, payload)
    except DuplicateReportError as exc:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "duplicate": True,
                "message": "Report matches an existing report within the configured distance and time window.",
                "existing_report_id": exc.existing_report_id,
            },
        )
    report_json = jsonable_encoder(ReportRead.model_validate(report))
    if not created:
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=report_json,
            headers={"Idempotent-Replay": "true"},
        )
    await report_connections.broadcast({"event": "report_created", "report": report_json})
    return report


@router.get("/stats", response_model=DashboardStats)
def dashboard_stats(db: DbSession) -> DashboardStats:
    return get_dashboard_stats(db)


@router.get("/recent", response_model=list[ReportRead])
def recent_reports(
    db: DbSession,
    limit: int = Query(default=10, ge=1, le=100),
) -> list[Report]:
    return list_reports(db, limit=limit)


@router.get("", response_model=list[ReportRead])
def reports(
    db: DbSession,
    damage_type: Literal["pothole", "crack"] | None = None,
    severity: Literal["minor", "moderate", "severe"] | None = None,
    status_filter: str | None = Query(default=None, alias="status", min_length=1, max_length=30),
    start_date: datetime | None = None,
    end_date: datetime | None = None,
) -> list[Report]:
    if start_date and end_date and start_date > end_date:
        raise HTTPException(status_code=422, detail="start_date must be before or equal to end_date")
    return list_reports(
        db,
        damage_type=normalize_category(damage_type),
        severity=normalize_severity(severity),
        status=status_filter,
        start_date=start_date,
        end_date=end_date,
    )


@router.get("/{report_id}", response_model=ReportRead)
def report_by_id(report_id: str, db: DbSession) -> Report:
    report = get_report(db, report_id)
    if report is None:
        raise HTTPException(status_code=404, detail="Report not found")
    return report
