"""Validation tests for initial report input schema."""

import pytest
from pydantic import ValidationError

from app.schemas.report import ReportCreate


def test_report_accepts_valid_paired_coordinates() -> None:
    report = ReportCreate(damage_type="Pothole", latitude=19.07, longitude=72.87)

    assert report.damage_type == "Pothole"
    assert report.latitude == 19.07


@pytest.mark.parametrize(
    "values",
    [
        {"damage_type": "Pothole", "latitude": 91, "longitude": 72},
        {"damage_type": "Crack", "latitude": 19},
        {"damage_type": "Unknown"},
    ],
)
def test_report_rejects_invalid_location_or_category(values: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        ReportCreate(**values)
