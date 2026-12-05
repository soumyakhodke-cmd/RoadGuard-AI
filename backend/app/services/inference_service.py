"""Load and run the configured local YOLOv8 segmentation model."""

import base64
from pathlib import Path
from threading import Lock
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
        if self.model is None:
            raise ModelUnavailableError("The segmentation model is unavailable.")
        if not self._inference_lock.acquire(blocking=False):
            raise InferenceBusyError("The image checker is busy.")
        try:
            return self._predict_unlocked(image)
        finally:
            self._inference_lock.release()

    def _predict_unlocked(self, image: np.ndarray) -> InferenceResponse:
        try:
            # retina_masks returns masks at source-image dimensions, making the
            # pixel-area fraction comparable to the actual input image.
            result = self.model.predict(source=image, verbose=False, retina_masks=True)[0]
            detections: list[Detection] = []
            boxes = result.boxes
            polygons = result.masks.xy if result.masks is not None else []
            masks = result.masks.data if result.masks is not None else None
            for index, box in enumerate(boxes):
                class_id = int(box.cls.item())
                if class_id not in CLASS_NAMES:
                    raise ImageInferenceError(f"Model returned unsupported class ID {class_id}.")
                coordinates = box.xyxy[0].detach().cpu().tolist()
                if index >= len(polygons):
                    raise ImageInferenceError("Segmentation mask was not returned for a detection.")
                polygon = [[float(x), float(y)] for x, y in polygons[index].tolist()]
                if len(polygon) < 3:
                    raise ImageInferenceError("Segmentation polygon contains fewer than three vertices.")
                if masks is None:
                    raise ImageInferenceError("Segmentation mask data was not returned for a detection.")
                mask = masks[index]
                if tuple(mask.shape[-2:]) != tuple(image.shape[:2]):
                    raise ImageInferenceError("Segmentation mask dimensions do not match the source image.")
                mask_area_ratio = calculate_mask_area_ratio(mask)
                detections.append(
                    Detection(
                        class_id=class_id,
                        class_name=CLASS_NAMES[class_id],
                        confidence=float(box.conf.item()),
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

            annotated = result.plot()
            success, encoded = cv2.imencode(".png", annotated)
            if not success:
                raise ImageInferenceError("Could not encode the annotated image.")
            return InferenceResponse(
                detection_count=len(detections),
                detections=detections,
                annotated_image=AnnotatedImage(data=base64.b64encode(encoded).decode("ascii")),
            )
        except ImageInferenceError:
            raise
        except Exception as exc:
            raise ImageInferenceError("YOLO inference failed.") from exc
