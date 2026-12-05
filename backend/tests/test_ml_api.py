"""Contract tests for inference API validation and response serialization.

The deterministic predictor below is test-only. Production code always calls the
YOLO model loaded from backend/app/ml/best.pt and never fabricates detections.
"""

import cv2
import numpy as np


def png_bytes() -> bytes:
    image = np.full((24, 32, 3), (90, 100, 110), dtype=np.uint8)
    success, encoded = cv2.imencode(".png", image)
    assert success
    return encoded.tobytes()


class Value:
    def __init__(self, value):
        self.value = value

    def item(self):
        return self.value


class Coordinates:
    def __init__(self, values):
        self.values = values

    def __getitem__(self, index):
        return CoordinateRow(self.values[index])


class CoordinateRow:
    def __init__(self, values):
        self.values = values

    def detach(self):
        return self

    def cpu(self):
        return self

    def tolist(self):
        return self.values


class StubBox:
    cls = Value(0)
    conf = Value(0.91)
    xyxy = Coordinates([[2.0, 3.0, 20.0, 18.0]])


class StubMasks:
    xy = [np.array([[2.0, 4.0], [10.0, 3.0], [18.0, 17.0]])]

    def __init__(self):
        self.data = np.zeros((1, 24, 32), dtype=np.uint8)
        self.data[0, :6, :8] = 1  # 48 foreground pixels out of a 24 x 32 image mask.


class StubResult:
    boxes = [StubBox()]
    masks = StubMasks()

    def plot(self):
        return np.zeros((24, 32, 3), dtype=np.uint8)


class StubPredictor:
    def predict(self, **_kwargs):
        return [StubResult()]


class BrokenPredictor:
    def predict(self, **_kwargs):
        raise RuntimeError("test failure")


def test_valid_image_inference_response_contains_real_pipeline_fields(client):
    client.app.state.model_service.model = StubPredictor()
    response = client.post(
        "/api/v1/ml/predict",
        files={"image": ("road.png", png_bytes(), "image/png")},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["detection_count"] == 1
    assert body["detections"][0] == {
        "class_id": 0,
        "class_name": "pothole",
        "confidence": 0.91,
        "severity": "Moderate",
        "mask_area_ratio": 0.0625,
        "bounding_box": {"x1": 2.0, "y1": 3.0, "x2": 20.0, "y2": 18.0},
        "segmentation_polygon": [[2.0, 4.0], [10.0, 3.0], [18.0, 17.0]],
    }
    assert body["annotated_image"]["media_type"] == "image/png"
    assert body["annotated_image"]["data"]


def test_invalid_image_uploads_are_rejected(client):
    invalid_bytes = client.post(
        "/api/v1/ml/predict",
        files={"image": ("road.png", b"not an image", "image/png")},
    )
    invalid_type = client.post(
        "/api/v1/ml/predict",
        files={"image": ("road.txt", b"not an image", "text/plain")},
    )
    empty = client.post(
        "/api/v1/ml/predict",
        files={"image": ("empty.png", b"", "image/png")},
    )

    assert invalid_bytes.status_code == 400
    assert invalid_type.status_code == 415
    assert empty.status_code == 400


def test_inference_failure_returns_server_error(client):
    client.app.state.model_service.model = BrokenPredictor()
    response = client.post(
        "/api/v1/ml/predict",
        files={"image": ("road.png", png_bytes(), "image/png")},
    )

    assert response.status_code == 500
    assert response.json()["detail"] == "YOLO inference failed."


def test_inference_requires_loaded_model(client):
    response = client.post(
        "/api/v1/ml/predict",
        files={"image": ("road.png", png_bytes(), "image/png")},
    )
    assert response.status_code == 503
