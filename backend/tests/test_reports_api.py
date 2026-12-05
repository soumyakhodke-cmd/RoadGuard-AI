"""Integration tests for report endpoints, filtering, stats, and WebSockets."""

from datetime import datetime, timedelta, timezone
import base64

import cv2
import numpy as np

from app.config import settings


def sample_report(**overrides):
    data = {
        "damage_type": "pothole",
        "confidence": 0.82,
        "severity": "moderate",
        "latitude": 19.076,
        "longitude": 72.877,
        "image_reference": "uploads/frame-1.jpg",
    }
    data.update(overrides)
    return data


def test_create_and_retrieve_report(client) -> None:
    created = client.post("/api/v1/reports", json=sample_report())

    assert created.status_code == 201
    report = created.json()
    assert report["damage_type"] == "Pothole"
    assert report["severity"] == "Moderate"
    assert report["status"] == "Open"
    assert report["id"]
    assert report["created_at"]

    by_id = client.get(f"/api/v1/reports/{report['id']}")
    all_reports = client.get("/api/v1/reports")
    assert by_id.status_code == 200
    assert by_id.json()["id"] == report["id"]
    assert len(all_reports.json()) == 1


def test_invalid_report_data_returns_422(client) -> None:
    response = client.post("/api/v1/reports", json=sample_report(latitude=91))

    assert response.status_code == 422


def test_report_filters_and_recent_endpoint(client) -> None:
    client.post("/api/v1/reports", json=sample_report())
    client.post(
        "/api/v1/reports",
        json=sample_report(
            damage_type="crack",
            severity="severe",
            latitude=None,
            longitude=None,
            status="Resolved",
        ),
    )

    filtered = client.get("/api/v1/reports?damage_type=crack&severity=severe&status=resolved")
    recent = client.get("/api/v1/reports/recent?limit=1")
    assert filtered.status_code == 200
    assert len(filtered.json()) == 1
    assert filtered.json()[0]["status"] == "Resolved"
    assert len(recent.json()) == 1


def test_date_range_filter_and_reversed_range(client) -> None:
    client.post("/api/v1/reports", json=sample_report())
    now = datetime.now(timezone.utc)
    start = (now - timedelta(minutes=1)).isoformat()
    end = (now + timedelta(minutes=1)).isoformat()

    matching = client.get(f"/api/v1/reports?start_date={start}&end_date={end}")
    invalid = client.get(f"/api/v1/reports?start_date={end}&end_date={start}")
    assert len(matching.json()) == 1
    assert invalid.status_code == 422


def test_dashboard_statistics_are_calculated_from_reports(client) -> None:
    client.post("/api/v1/reports", json=sample_report())
    client.post(
        "/api/v1/reports",
        json=sample_report(
            damage_type="crack",
            severity="severe",
            latitude=None,
            longitude=None,
        ),
    )

    response = client.get("/api/v1/reports/stats")
    assert response.status_code == 200
    assert response.json() == {
        "total_reports": 2,
        "pothole_count": 1,
        "crack_count": 1,
        "minor_count": 0,
        "moderate_count": 1,
        "severe_count": 1,
        "recent_report_count": 2,
        "recent_window_hours": 24,
    }


def test_duplicate_report_returns_existing_report_id(client) -> None:
    first = client.post("/api/v1/reports", json=sample_report())
    duplicate = client.post(
        "/api/v1/reports",
        json=sample_report(latitude=19.07601, longitude=72.877),
    )

    assert first.status_code == 201
    assert duplicate.status_code == 409
    assert duplicate.json()["duplicate"] is True
    assert duplicate.json()["existing_report_id"] == first.json()["id"]
    assert len(client.get("/api/v1/reports").json()) == 1


def test_websocket_receives_new_report(client) -> None:
    with client.websocket_connect("/ws/reports") as websocket:
        response = client.post(
            "/api/v1/reports",
            json=sample_report(latitude=None, longitude=None),
        )
        message = websocket.receive_json()

    assert response.status_code == 201
    assert message["event"] == "report_created"
    assert message["report"]["id"] == response.json()["id"]


def test_missing_report_returns_404(client) -> None:
    response = client.get("/api/v1/reports/no-such-report")

    assert response.status_code == 404


def test_annotated_image_is_persisted_and_served(client) -> None:
    image = np.zeros((8, 8, 3), dtype=np.uint8)
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    payload = sample_report(
        latitude=None,
        longitude=None,
        annotated_image_data=base64.b64encode(encoded).decode("ascii"),
        annotated_image_media_type="image/png",
    )

    response = client.post("/api/v1/reports", json=payload)
    assert response.status_code == 201
    report = response.json()
    saved_path = settings.report_image_dir / f"{report['id']}.png"
    try:
        assert report["image_reference"] == f"/media/reports/{report['id']}.png"
        assert saved_path.is_file()
        served = client.get(report["image_reference"])
        assert served.status_code == 200
        assert served.content == encoded.tobytes()
    finally:
        saved_path.unlink(missing_ok=True)
        try:
            settings.report_image_dir.rmdir()
        except OSError:
            pass


def test_invalid_annotated_image_is_rejected(client) -> None:
    response = client.post(
        "/api/v1/reports",
        json=sample_report(annotated_image_data="not-base64", annotated_image_media_type="image/png"),
    )
    assert response.status_code == 422
