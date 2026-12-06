"""Request-independent response schemas for image inference."""

from typing import Literal

from pydantic import BaseModel, Field


class DetectionBox(BaseModel):
    """Bounding box in source-image pixel coordinates (x1, y1, x2, y2)."""

    x1: float
    y1: float
    x2: float
    y2: float


class Detection(BaseModel):
    class_id: Literal[0, 1]
    class_name: Literal["pothole", "crack"]
    confidence: float = Field(ge=0, le=1)
    severity: Literal["Minor", "Moderate", "Severe"]
    mask_area_ratio: float = Field(ge=0, le=1, description="Fraction of source-image pixels covered by this segmentation mask.")
    bounding_box: DetectionBox
    segmentation_polygon: list[list[float]] = Field(
        description="Polygon vertices in source-image pixel coordinates. Empty when no mask is available."
    )


class AnnotatedImage(BaseModel):
    media_type: Literal["image/png"] = "image/png"
    data: str = Field(description="Base64-encoded PNG bytes, without a data-URL prefix; empty when omitted for live polygon inference.")


class InferenceResponse(BaseModel):
    detection_count: int = Field(ge=0)
    detections: list[Detection]
    annotated_image: AnnotatedImage


class ModelStatus(BaseModel):
    status: Literal["available", "unavailable"]
    integrated: bool
    available: bool
    model_path: str
    classes: dict[str, str]
    message: str
