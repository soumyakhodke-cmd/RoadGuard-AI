"""Persist report photos and expose stable relative references."""

import base64
from pathlib import Path

from app.config import settings


def save_annotated_image(report_id: str, encoded_image: str) -> tuple[Path, str]:
    """Write validated annotated PNG bytes atomically and return path plus URL."""
    image_bytes = base64.b64decode(encoded_image, validate=True)
    settings.report_image_dir.mkdir(parents=True, exist_ok=True)
    image_path = settings.report_image_dir / f"{report_id}.png"
    temporary_path = image_path.with_suffix(".png.tmp")
    try:
        temporary_path.write_bytes(image_bytes)
        temporary_path.replace(image_path)
    except Exception:
        temporary_path.unlink(missing_ok=True)
        raise
    return image_path, f"/media/reports/{report_id}.png"


def remove_report_image(image_path: Path | None) -> None:
    """Remove an image if its database transaction did not complete."""
    if image_path is not None:
        image_path.unlink(missing_ok=True)
