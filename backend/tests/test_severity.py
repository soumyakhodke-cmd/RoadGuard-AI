"""Tests for mask-area severity thresholds."""

import numpy as np

from app.services.inference_service import calculate_mask_area_ratio, estimate_severity


def test_severity_uses_foreground_segmentation_pixel_area():
    image_mask = np.zeros((10, 10), dtype=np.uint8)

    image_mask[0, 0] = 1
    ratio = calculate_mask_area_ratio(image_mask)
    assert ratio == 0.01
    assert estimate_severity(ratio) == "Minor"

    image_mask[0, 1] = 1
    ratio = calculate_mask_area_ratio(image_mask)
    assert ratio == 0.02
    assert estimate_severity(ratio) == "Moderate"

    image_mask[0, 2:8] = 1
    ratio = calculate_mask_area_ratio(image_mask)
    assert ratio == 0.08
    assert estimate_severity(ratio) == "Moderate"

    image_mask[0, 8] = 1
    ratio = calculate_mask_area_ratio(image_mask)
    assert ratio == 0.09
    assert estimate_severity(ratio) == "Severe"
