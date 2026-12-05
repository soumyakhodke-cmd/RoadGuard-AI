"""Initial report schemas with basic field and coordinate validation."""

import base64
import binascii
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ReportCreate(BaseModel):
    damage_type: Literal["Pothole", "Crack"]
    confidence: float | None = Field(default=None, ge=0, le=1)
    severity: Literal["Minor", "Moderate", "Severe"] = "Minor"
    status: str = Field(default="Open", min_length=1, max_length=30)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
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

    @model_validator(mode="after")
    def coordinates_must_be_paired(self) -> "ReportCreate":
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        return self


class ReportRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    damage_type: str
    confidence: float | None
    severity: str
    latitude: float | None
    longitude: float | None
    created_at: datetime
    image_reference: str | None
    status: str
