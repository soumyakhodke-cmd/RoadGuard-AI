"""Application settings loaded from environment variables."""

import os
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATABASE_URL = f"sqlite:///{(PROJECT_ROOT / 'backend' / 'roadguard.db').as_posix()}"


class Settings:
    """Small settings object that keeps configuration beginner-friendly."""

    def __init__(self) -> None:
        self.app_name = os.getenv("ROADGUARD_APP_NAME", "RoadGuard AI")
        self.database_url = os.getenv("ROADGUARD_DATABASE_URL", DEFAULT_DATABASE_URL)
        self.frontend_dir = Path(
            os.getenv("ROADGUARD_FRONTEND_DIR", str(PROJECT_ROOT / "frontend"))
        ).expanduser().resolve()
        self.model_path = Path(
            os.getenv(
                "ROADGUARD_MODEL_PATH",
                str(Path(__file__).resolve().parent / "ml" / "best.pt"),
            )
        ).expanduser().resolve()
        self.max_image_bytes = int(os.getenv("ROADGUARD_MAX_IMAGE_BYTES", str(10 * 1024 * 1024)))
        self.max_image_pixels = int(os.getenv("ROADGUARD_MAX_IMAGE_PIXELS", "25000000"))
        self.pothole_confidence_threshold = self._fraction("ROADGUARD_POTHOLE_CONFIDENCE_THRESHOLD", 0.40)
        self.crack_confidence_threshold = self._fraction("ROADGUARD_CRACK_CONFIDENCE_THRESHOLD", 0.40)
        self.min_segmentation_area_ratio = self._fraction("ROADGUARD_MIN_SEGMENTATION_AREA_RATIO", 0.0001)
        self.inference_diagnostics_enabled = os.getenv("ROADGUARD_INFERENCE_DIAGNOSTICS", "false").lower() in {"1", "true", "yes", "on"}
        self.nms_iou_threshold = self._fraction("ROADGUARD_NMS_IOU_THRESHOLD", 0.70)
        self.report_image_dir = Path(
            os.getenv("ROADGUARD_REPORT_IMAGE_DIR", str(Path(__file__).resolve().parents[1] / "data" / "reports"))
        ).expanduser().resolve()
        self.cors_origins = [
            origin.strip()
            for origin in os.getenv(
                "ROADGUARD_CORS_ORIGINS",
                "http://localhost:5500,http://127.0.0.1:5500",
            ).split(",")
            if origin.strip()
        ]
        self.duplicate_distance_metres = float(os.getenv("ROADGUARD_DUPLICATE_DISTANCE_METRES", "10"))
        self.duplicate_window_seconds = int(os.getenv("ROADGUARD_DUPLICATE_WINDOW_SECONDS", "60"))
        # Keep these safe report gates aligned with the frontend's visible session rules.
        self.auto_report_min_confidence = 0.65
        self.auto_report_gps_max_accuracy_m = 50.0
        self.auto_report_gps_max_age_seconds = 30
        self.auto_report_detection_max_age_seconds = 120
        self.recent_window_hours = int(os.getenv("ROADGUARD_RECENT_WINDOW_HOURS", "24"))

    @staticmethod
    def _fraction(name: str, default: float) -> float:
        value = float(os.getenv(name, str(default)))
        if not 0 <= value <= 1:
            raise ValueError(f"{name} must be between 0 and 1")
        return value


settings = Settings()
