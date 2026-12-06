"""Load and run the configured local YOLOv8 segmentation model."""

import base64
import json
import logging
import math
from pathlib import Path
from threading import Lock
from time import perf_counter
from typing import Any

import cv2
import numpy as np

from app.config import settings
from app.schemas.inference import (
    AnnotatedImage,
    Detection,
    DetectionBox,
    InferenceResponse,
    ModelStatus,
)


CLASS_NAMES = {0: "pothole", 1: "crack"}
logger = logging.getLogger(__name__)


def valid_segmentation_polygon(points: Any, width: int, height: int) -> list[list[float]] | None:
    """Normalize a non-degenerate polygon whose vertices fit the source frame."""
    try:
        polygon = np.asarray(points, dtype=np.float64)
    except (TypeError, ValueError):
        return None
    if polygon.ndim != 2 or polygon.shape[0] < 3 or polygon.shape[1] != 2:
        return None
    if not np.isfinite(polygon).all():
        return None
    if (polygon[:, 0] < 0).any() or (polygon[:, 0] > width).any():
        return None
    if (polygon[:, 1] < 0).any() or (polygon[:, 1] > height).any():
        return None
    if cv2.contourArea(polygon.astype(np.float32)) <= 0:
        return None
    return polygon.tolist()


def estimate_severity(mask_area_ratio: float) -> str:
    """Estimate severity from segmentation area, not physical road depth."""
    if mask_area_ratio < 0.02:
        return "Minor"
    if mask_area_ratio <= 0.08:
        return "Moderate"
    return "Severe"


def calculate_mask_area_ratio(mask: Any) -> float:
    """Return the fraction of source-image mask pixels marked as foreground."""
    height, width = mask.shape[-2:]
    if height <= 0 or width <= 0:
        raise ValueError("Segmentation mask must have positive dimensions.")
    return float((mask > 0.5).sum().item()) / (height * width)


class ModelUnavailableError(RuntimeError):
    """Raised when the model checkpoint or runtime is not available."""


class ImageInferenceError(RuntimeError):
    """Raised when model inference fails for a valid decoded image."""


class InferenceBusyError(RuntimeError):
    """Raised instead of queueing more work while the single model is busy."""


class RoadDamageModel:
    """A model holder created once for an application lifespan."""

    def __init__(self, model_path: Path | None = None) -> None:
        self.model_path = model_path or settings.model_path
        self.model: Any | None = None
        self.load_error: str | None = None
        self._inference_lock = Lock()

    def load(self) -> None:
        """Load the local checkpoint once; keep the API available if loading fails."""
        if self.model is not None or self.load_error is not None:
            return
        if not self.model_path.is_file():
            self.load_error = f"Model checkpoint was not found at {self.model_path}."
            return
        try:
            from ultralytics import YOLO

            self.model = YOLO(str(self.model_path))
        except Exception as exc:  # startup must still expose health/status on load failure
            self.load_error = f"Model could not be loaded ({type(exc).__name__})."

    def status(self) -> ModelStatus:
        available = self.model is not None
        if available:
            message = "The local YOLOv8 segmentation model is loaded and ready."
        else:
            message = self.load_error or "The model has not been loaded."
        return ModelStatus(
            status="available" if available else "unavailable",
            integrated=self.model_path.is_file(),
            available=available,
            model_path=str(self.model_path),
            classes={str(class_id): name for class_id, name in CLASS_NAMES.items()},
            message=message,
        )

    def predict(self, image: np.ndarray) -> InferenceResponse:
        response, _ = self.predict_with_timings(image)
        return response

    def predict_with_timings(
        self,
        image: np.ndarray,
        *,
        include_annotated_image: bool = True,
    ) -> tuple[InferenceResponse, dict[str, float]]:
        if self.model is None:
            raise ModelUnavailableError("The segmentation model is unavailable.")
        if not self._inference_lock.acquire(blocking=False):
            raise InferenceBusyError("The image checker is busy.")
        try:
            return self._predict_unlocked(image, include_annotated_image=include_annotated_image)
        finally:
            self._inference_lock.release()

    def _predict_unlocked(
        self,
        image: np.ndarray,
        *,
        include_annotated_image: bool = True,
    ) -> tuple[InferenceResponse, dict[str, float]]:
        try:
            # retina_masks returns masks at source-image dimensions, making the
            # pixel-area fraction comparable to the actual input image.
            # Keep Ultralytics' class-aware NMS explicit. The lower class
            # threshold is used for model output; each class is filtered below.
            confidence_floor = min(
                settings.pothole_confidence_threshold,
                settings.crack_confidence_threshold,
            )
            inference_started = perf_counter()
            result = self.model.predict(
                source=image,
                verbose=False,
                retina_masks=True,
                conf=confidence_floor,
                iou=settings.nms_iou_threshold,
                agnostic_nms=False,
            )[0]
            inference_ms = (perf_counter() - inference_started) * 1000
            postprocess_started = perf_counter()
            detections: list[Detection] = []
            boxes = result.boxes
            polygons = result.masks.xy if result.masks is not None else []
            masks = result.masks.data if result.masks is not None else None
            accepted_indices: list[int] = []
            diagnostic_entries: list[dict[str, Any]] = []
            diagnostics_enabled = settings.inference_diagnostics_enabled
            height, width = image.shape[:2]
            for index, box in enumerate(boxes):
                class_id = int(box.cls.item())
                confidence = float(box.conf.item())
                diagnostic_entry: dict[str, Any] | None = None
                if diagnostics_enabled:
                    diagnostic_entry = {
                        "class_id": class_id,
                        "class_name": CLASS_NAMES.get(class_id, "unknown"),
                        "confidence": confidence if math.isfinite(confidence) else None,
                        "mask_area_ratio": None,
                        "filter_reason": None,
                    }
                    if masks is not None and index < len(masks):
                        candidate_mask = masks[index]
                        if tuple(candidate_mask.shape[-2:]) == tuple(image.shape[:2]):
                            candidate_area_ratio = calculate_mask_area_ratio(candidate_mask)
                            diagnostic_entry["mask_area_ratio"] = (
                                candidate_area_ratio if math.isfinite(candidate_area_ratio) else None
                            )
                    diagnostic_entries.append(diagnostic_entry)
                if class_id not in CLASS_NAMES:
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "unsupported_class"
                    continue
                threshold = (
                    settings.pothole_confidence_threshold
                    if class_id == 0
                    else settings.crack_confidence_threshold
                )
                if not math.isfinite(confidence) or confidence < threshold:
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "invalid_confidence" if not math.isfinite(confidence) else "below_class_confidence_threshold"
                    continue
                coordinates = box.xyxy[0].detach().cpu().tolist()
                if len(coordinates) != 4 or not all(math.isfinite(float(value)) for value in coordinates):
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "invalid_bounding_box"
                    continue
                x1, y1, x2, y2 = (float(value) for value in coordinates)
                if x1 < 0 or y1 < 0 or x2 > width or y2 > height or x2 <= x1 or y2 <= y1:
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "bounding_box_outside_image"
                    continue
                if index >= len(polygons) or masks is None or index >= len(masks):
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "segmentation_mask_missing"
                    continue
                polygon = valid_segmentation_polygon(polygons[index], width, height)
                if polygon is None:
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "invalid_segmentation_polygon"
                    continue
                mask = masks[index]
                if tuple(mask.shape[-2:]) != tuple(image.shape[:2]):
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "segmentation_mask_dimensions_mismatch"
                    continue
                mask_area_ratio = (
                    diagnostic_entry["mask_area_ratio"]
                    if diagnostic_entry is not None
                    else calculate_mask_area_ratio(mask)
                )
                if (
                    not math.isfinite(mask_area_ratio)
                    or mask_area_ratio < settings.min_segmentation_area_ratio
                ):
                    if diagnostic_entry is not None:
                        diagnostic_entry["filter_reason"] = "below_minimum_mask_area"
                    continue
                accepted_indices.append(index)
                if diagnostic_entry is not None:
                    diagnostic_entry["filter_reason"] = "returned"
                detections.append(
                    Detection(
                        class_id=class_id,
                        class_name=CLASS_NAMES[class_id],
                        confidence=confidence,
                        severity=estimate_severity(mask_area_ratio),
                        mask_area_ratio=mask_area_ratio,
                        bounding_box=DetectionBox(
                            x1=float(coordinates[0]),
                            y1=float(coordinates[1]),
                            x2=float(coordinates[2]),
                            y2=float(coordinates[3]),
                        ),
                        segmentation_polygon=polygon,
                    )
                )

            if diagnostics_enabled:
                by_class: dict[str, list[dict[str, Any]]] = {name: [] for name in CLASS_NAMES.values()}
                for entry in diagnostic_entries:
                    by_class.setdefault(entry["class_name"], []).append(entry)
                logger.info(
                    "roadguard_inference_diagnostics=%s",
                    json.dumps(
                        {
                            "model_detection_count": len(boxes),
                            "backend_returned_count": len(detections),
                            "classes": by_class,
                        },
                        allow_nan=False,
                        separators=(",", ":"),
                    ),
                )

            postprocess_ms = (perf_counter() - postprocess_started) * 1000
            timings = {
                "inference_ms": inference_ms,
                "postprocess_ms": postprocess_ms,
                "annotation_ms": 0.0,
                "png_encode_ms": 0.0,
                "base64_encode_ms": 0.0,
            }
            annotated_data = ""
            if include_annotated_image:
                annotation_started = perf_counter()
                annotated = result[accepted_indices].plot() if accepted_indices else image.copy()
                timings["annotation_ms"] = (perf_counter() - annotation_started) * 1000
                encode_started = perf_counter()
                success, encoded = cv2.imencode(".png", annotated)
                timings["png_encode_ms"] = (perf_counter() - encode_started) * 1000
                if not success:
                    raise ImageInferenceError("Could not encode the annotated image.")
                base64_started = perf_counter()
                annotated_data = base64.b64encode(encoded).decode("ascii")
                timings["base64_encode_ms"] = (perf_counter() - base64_started) * 1000

            response = InferenceResponse(
                detection_count=len(detections),
                detections=detections,
                annotated_image=AnnotatedImage(data=annotated_data),
            )
            return response, timings
        except ImageInferenceError:
            raise
        except Exception as exc:
            raise ImageInferenceError("YOLO inference failed.") from exc
