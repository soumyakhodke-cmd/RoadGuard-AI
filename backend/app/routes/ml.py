"""Machine-learning model status and image inference endpoints."""

from time import perf_counter

import numpy as np
from fastapi import APIRouter, File, HTTPException, Query, Request, Response, UploadFile, status
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.schemas.inference import InferenceResponse, ModelStatus
from app.services.inference_service import (
    ImageInferenceError,
    InferenceBusyError,
    ModelUnavailableError,
    RoadDamageModel,
)

router = APIRouter(prefix="/api/v1/ml", tags=["machine learning"])


def get_model_service(request: Request) -> RoadDamageModel:
    return request.app.state.model_service


@router.get("/status", response_model=ModelStatus)
def model_status(request: Request) -> ModelStatus:
    return get_model_service(request).status()


@router.post("/predict", response_model=InferenceResponse)
async def predict_image(
    request: Request,
    response: Response,
    include_annotated_image: bool = Query(
        default=True,
        description="Set false for live polygon overlays to skip per-frame annotated PNG encoding.",
    ),
    image: UploadFile = File(..., description="Road image to analyze (JPEG, PNG, or other OpenCV-supported format)."),
) -> InferenceResponse:
    if image.content_type and not image.content_type.startswith("image/"):
        raise HTTPException(status_code=415, detail="Upload must use an image content type.")
    upload_started = perf_counter()
    content = await image.read(settings.max_image_bytes + 1)
    upload_read_ms = (perf_counter() - upload_started) * 1000
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded image is empty.")
    if len(content) > settings.max_image_bytes:
        raise HTTPException(status_code=413, detail="Image exceeds the configured upload size limit.")
    decode_started = perf_counter()
    decoded = await run_in_threadpool(cv2_decode, content)
    decode_ms = (perf_counter() - decode_started) * 1000
    if decoded is None:
        raise HTTPException(status_code=400, detail="Uploaded file is not a decodable image.")
    height, width = decoded.shape[:2]
    if width * height > settings.max_image_pixels:
        raise HTTPException(status_code=413, detail="Image exceeds the configured pixel limit.")
    try:
        result, timings = await run_in_threadpool(
            get_model_service(request).predict_with_timings,
            decoded,
            include_annotated_image=include_annotated_image,
        )
        timings["upload_read_ms"] = upload_read_ms
        timings["decode_ms"] = decode_ms
        response.headers["Server-Timing"] = ", ".join(
            f"{name.removesuffix('_ms')};dur={duration:.2f}"
            for name, duration in timings.items()
        )
        origin = request.headers.get("origin")
        if origin and origin in settings.cors_origins:
            response.headers["Timing-Allow-Origin"] = origin
        return result
    except InferenceBusyError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Image checking is busy. Please retry shortly.",
            headers={"Retry-After": "1"},
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except ImageInferenceError as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)) from exc


def cv2_decode(content: bytes) -> np.ndarray | None:
    """Decode bytes using OpenCV, independent of a client-supplied filename."""
    import cv2

    return cv2.imdecode(np.frombuffer(content, dtype=np.uint8), cv2.IMREAD_COLOR)
