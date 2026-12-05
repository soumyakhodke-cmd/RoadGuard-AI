"""Dashboard statistics response schema."""

from pydantic import BaseModel


class DashboardStats(BaseModel):
    total_reports: int
    pothole_count: int
    crack_count: int
    minor_count: int
    moderate_count: int
    severe_count: int
    recent_report_count: int
    recent_window_hours: int
