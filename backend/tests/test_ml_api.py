"""Contract tests for inference API validation and response serialization.

The deterministic predictor below is test-only. Production code always calls the
YOLO model loaded from backend/app/ml/best.pt and never fabricates detections.
"""

import logging

import cv2
import numpy as np
from app.config import settings


def png_bytes(width=32, height=24) -> bytes:
    image = np.full((height, width, 3), (90, 100, 110), dtype=np.uint8)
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
    def __init__(self, class_id=0, confidence=0.91, coordinates=None):
        self.cls = Value(class_id)
        self.conf = Value(confidence)
        self.xyxy = Coordinates([coordinates or [2.0, 3.0, 20.0, 18.0]])


class StubMasks:
    def __init__(self, polygons=None, data=None):
        self.xy = polygons or [np.array([[2.0, 4.0], [10.0, 3.0], [18.0, 17.0]])]
        self.data = data if data is not None else np.pad(
            np.ones((1, 6, 8), dtype=np.uint8), ((0, 0), (0, 18), (0, 24))
        )


class StubResult:
    def __init__(self, boxes=None, masks=None, plot_counter=None):
        self.boxes = boxes if boxes is not None else [StubBox()]
        self.masks = masks if masks is not None else StubMasks()
        self.plot_counter = plot_counter if plot_counter is not None else [0]

    def __getitem__(self, indices):
        return StubResult(
            [self.boxes[index] for index in indices],
            StubMasks(
                [self.masks.xy[index] for index in indices],
                self.masks.data[indices],
            ),
            self.plot_counter,
        )

    def plot(self):
        self.plot_counter[0] += 1
        return np.full((24, 32, 3), (5, 6, 7), dtype=np.uint8)


class StubPredictor:
    def __init__(self, result=None):
        self.result = result or StubResult()
        self.options = None

    def predict(self, **_kwargs):
        self.options = _kwargs
        return [self.result]


class BrokenPredictor:
    def predict(self, **_kwargs):
        raise RuntimeError("test failure")


def test_valid_image_inference_response_contains_real_pipeline_fields(client):
    predictor = StubPredictor()
    client.app.state.model_service.model = predictor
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
    assert predictor.result.plot_counter[0] == 1
    assert predictor.options["conf"] == 0.4
    assert predictor.options["iou"] == 0.7
    assert predictor.options["agnostic_nms"] is False
    assert predictor.options["retina_masks"] is True


def test_live_polygon_mode_skips_annotated_png_but_keeps_detection_and_timings(client):
    predictor = StubPredictor()
    client.app.state.model_service.model = predictor
    response = client.post(
        "/api/v1/ml/predict?include_annotated_image=false",
        files={"image": ("road.png", png_bytes(), "image/png")},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["detection_count"] == 1
    assert body["detections"][0]["class_name"] == "pothole"
    assert len(body["detections"][0]["segmentation_polygon"]) == 3
    assert body["annotated_image"] == {"media_type": "image/png", "data": ""}
    assert predictor.result.plot_counter[0] == 0
    timing = response.headers["server-timing"]
    assert "inference;dur=" in timing
    assert "postprocess;dur=" in timing
    assert "annotation;dur=0.00" in timing


def test_class_aware_thresholds_and_class_mapping(client):
    masks = StubMasks(
        polygons=[
            np.array([[2.0, 4.0], [10.0, 3.0], [18.0, 17.0]]),
            np.array([[3.0, 4.0], [11.0, 3.0], [19.0, 17.0]]),
        ],
        data=np.stack([StubMasks().data[0], StubMasks().data[0]]),
    )
    predictor = StubPredictor(StubResult([StubBox(0, 0.39), StubBox(1, 0.41)], masks))
    client.app.state.model_service.model = predictor
    response = client.post("/api/v1/ml/predict", files={"image": ("road.png", png_bytes(), "image/png")})

    assert response.status_code == 200
    detections = response.json()["detections"]
    assert [(item["class_id"], item["class_name"]) for item in detections] == [(1, "crack")]


def test_crack_below_backend_confidence_threshold_is_not_returned(client):
    client.app.state.model_service.model = StubPredictor(
        StubResult([StubBox(1, 0.39)])
    )
    response = client.post("/api/v1/ml/predict", files={"image": ("road.png", png_bytes(), "image/png")})

    assert response.status_code == 200
    assert response.json()["detection_count"] == 0
    assert response.json()["detections"] == []


def test_small_crack_mask_below_noise_floor_is_filtered_and_logged(client, monkeypatch, caplog):
    monkeypatch.setattr(settings, "inference_diagnostics_enabled", True)
    caplog.set_level(logging.INFO, logger="app.services.inference_service")
    mask = np.zeros((1, 480, 640), dtype=np.uint8)
    mask[0, 10:12, 10:20] = 1  # 20 pixels, below the configured 0.0001 ratio (~31 pixels).
    polygon = np.array([[10.0, 10.0], [19.0, 10.0], [19.0, 11.0], [10.0, 11.0]])
    predictor = StubPredictor(StubResult([StubBox(1, 0.50)], StubMasks([polygon], mask)))
    client.app.state.model_service.model = predictor

    response = client.post(
        "/api/v1/ml/predict",
        files={"image": ("road.png", png_bytes(640, 480), "image/png")},
    )

    assert response.status_code == 200
    assert response.json()["detections"] == []
    assert '"class_name":"crack"' in caplog.text
    assert '"filter_reason":"below_minimum_mask_area"' in caplog.text
    assert '"mask_area_ratio":6.510416666666667e-05' in caplog.text


def test_small_crack_mask_above_noise_floor_is_preserved(client):
    mask = np.zeros((1, 480, 640), dtype=np.uint8)
    mask[0, 10:12, 10:30] = 1  # 40 pixels, above the configured ratio floor.
    polygon = np.array([[10.0, 10.0], [29.0, 10.0], [29.0, 11.0], [10.0, 11.0]])
    client.app.state.model_service.model = StubPredictor(
        StubResult([StubBox(1, 0.50)], StubMasks([polygon], mask))
    )

    response = client.post(
        "/api/v1/ml/predict",
        files={"image": ("road.png", png_bytes(640, 480), "image/png")},
    )

    assert response.status_code == 200
    assert response.json()["detection_count"] == 1
    assert response.json()["detections"][0]["class_name"] == "crack"


def test_invalid_polygon_and_tiny_mask_are_filtered(client):
    masks = StubMasks(
        polygons=[np.array([[1.0, 1.0], [2.0, 2.0]]), np.array([[2.0, 4.0], [10.0, 3.0], [18.0, 17.0]])],
        data=np.stack([StubMasks().data[0], np.zeros((24, 32), dtype=np.uint8)]),
    )
    client.app.state.model_service.model = StubPredictor(
        StubResult([StubBox(), StubBox(1, 0.9)], masks)
    )
    response = client.post("/api/v1/ml/predict", files={"image": ("road.png", png_bytes(), "image/png")})

    assert response.status_code == 200
    assert response.json()["detection_count"] == 0
    annotated = cv2.imdecode(
        np.frombuffer(__import__("base64").b64decode(response.json()["annotated_image"]["data"]), dtype=np.uint8),
        cv2.IMREAD_COLOR,
    )
    assert annotated.mean() > 80  # no invalid model annotation was drawn over the uploaded source image.


def test_multiple_class_masks_are_preserved_in_annotation(client):
    masks = StubMasks(
        polygons=[
            np.array([[2.0, 4.0], [10.0, 3.0], [18.0, 17.0]]),
            np.array([[3.0, 4.0], [11.0, 3.0], [19.0, 17.0]]),
        ],
        data=np.stack([StubMasks().data[0], StubMasks().data[0]]),
    )
    client.app.state.model_service.model = StubPredictor(
        StubResult([StubBox(0, 0.81), StubBox(1, 0.84)], masks)
    )
    response = client.post("/api/v1/ml/predict", files={"image": ("road.png", png_bytes(), "image/png")})

    assert response.status_code == 200
    assert [item["class_name"] for item in response.json()["detections"]] == ["pothole", "crack"]
    assert all(len(item["segmentation_polygon"]) == 3 for item in response.json()["detections"])
    assert cv2.imdecode(
        np.frombuffer(__import__("base64").b64decode(response.json()["annotated_image"]["data"]), dtype=np.uint8),
        cv2.IMREAD_COLOR,
    )[0, 0].tolist() == [5, 6, 7]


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
