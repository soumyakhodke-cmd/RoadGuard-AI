"""Initial report schemas with basic field and coordinate validation."""

import base64
import binascii
from datetime import datetime, timezone
import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.config import settings


class ReportCreate(BaseModel):
    damage_type: Literal["Pothole", "Crack"]
    confidence: float | None = Field(default=None, ge=0, le=1)
    severity: Literal["Minor", "Moderate", "Severe"] = "Minor"
    status: str = Field(default="Open", min_length=1, max_length=30)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    location_accuracy_m: float | None = Field(default=None, ge=0, le=10000)
    location_timestamp: datetime | None = None
    detection_timestamp: datetime | None = None
    segmentation_polygon: list[list[float]] | None = Field(default=None, max_length=4096)
    auto_generated: bool = False
    idempotency_key: str | None = Field(default=None, min_length=16, max_length=64, pattern=r"^[a-fA-F0-9-]+$")
    image_reference: str | None = Field(default=None, max_length=500)
    annotated_image_data: str | None = Field(default=None, max_length=14_000_000)
    annotated_image_media_type: Literal["image/png"] = "image/png"

    @field_validator("annotated_image_data")
    @classmethod
    def validate_annotated_image(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            image_bytes = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("annotated_image_data must be valid base64") from exc
        if not image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("annotated image must be a PNG")
        if len(image_bytes) > 10 * 1024 * 1024:
            raise ValueError("annotated image exceeds the 10 MB limit")
        return value

    @field_validator("damage_type", mode="before")
    @classmethod
    def normalize_damage_type(cls, value: object) -> object:
        if isinstance(value, str):
            return {"pothole": "Pothole", "crack": "Crack"}.get(value.strip().lower(), value)
        return value

    @field_validator("severity", mode="before")
    @classmethod
    def normalize_severity(cls, value: object) -> object:
        if isinstance(value, str):
            return {"minor": "Minor", "moderate": "Moderate", "severe": "Severe"}.get(value.strip().lower(), value)
        return value

    @field_validator("status")
    @classmethod
    def clean_status(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("status must not be blank")
        return cleaned

    @field_validator("location_timestamp", "detection_timestamp")
    @classmethod
    def timestamps_are_utc(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    @field_validator("segmentation_polygon")
    @classmethod
    def polygon_has_valid_vertices(cls, value: list[list[float]] | None) -> list[list[float]] | None:
        if value is None:
            return None
        if len(value) < 3 or any(
            len(vertex) != 2 or not all(math.isfinite(coordinate) and coordinate >= 0 for coordinate in vertex)
            for vertex in value
        ):
            raise ValueError("segmentation_polygon must contain at least three valid non-negative x/y points")
        return value

    @model_validator(mode="after")
    def coordinates_must_be_paired(self) -> "ReportCreate":
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        if self.latitude is None and any((self.location_accuracy_m is not None, self.location_timestamp is not None)):
            raise ValueError("location accuracy and timestamp require latitude and longitude")
        is_confirmed_camera_detection = self.detection_timestamp is not None or self.segmentation_polygon is not None
        if is_confirmed_camera_detection and not self.auto_generated:
            if self.latitude is None or self.longitude is None:
                raise ValueError("confirmed camera reports require latitude and longitude")
            if self.location_accuracy_m is None or self.location_timestamp is None:
                raise ValueError("confirmed camera reports require GPS accuracy and timestamp")
            location_age = (datetime.now(timezone.utc) - self.location_timestamp).total_seconds()
            if not -5 <= location_age <= settings.auto_report_gps_max_age_seconds:
                raise ValueError("confirmed camera report location is stale or from the future")
            if self.location_accuracy_m > settings.auto_report_gps_max_accuracy_m:
                raise ValueError("confirmed camera report location accuracy is insufficient")
        if self.auto_generated:
            if self.latitude is None or self.confidence is None or self.segmentation_polygon is None:
                raise ValueError("automatic reports require a location, confidence and segmentation polygon")
            if self.idempotency_key is None:
                raise ValueError("automatic reports require an idempotency key")
            if self.location_accuracy_m is None or self.location_timestamp is None or self.detection_timestamp is None:
                raise ValueError("automatic reports require accurate location and detection timestamps")
            if self.confidence < settings.auto_report_min_confidence:
                raise ValueError("automatic report confidence is below the configured threshold")
            now = datetime.now(timezone.utc)
            location_age = (now - self.location_timestamp).total_seconds()
            detection_age = (now - self.detection_timestamp).total_seconds()
            if not -5 <= location_age <= settings.auto_report_gps_max_age_seconds:
                raise ValueError("automatic report location is stale or from the future")
            if self.location_accuracy_m > settings.auto_report_gps_max_accuracy_m:
                raise ValueError("automatic report location accuracy is insufficient")
            if not -5 <= detection_age <= settings.auto_report_detection_max_age_seconds:
                raise ValueError("automatic report detection is stale or from the future")
        return self


class ReportRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    damage_type: str
    confidence: float | None
    severity: str
    latitude: float | None
    longitude: float | None
    location_accuracy_m: float | None = None
    location_timestamp: datetime | None = None
    detection_timestamp: datetime | None = None
    segmentation_polygon: list[list[float]] | None = None
    auto_generated: bool = False
    created_at: datetime
    image_reference: str | None
    status: str
