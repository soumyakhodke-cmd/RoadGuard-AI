"""Integration tests for report endpoints, filtering, stats, and WebSockets."""

from datetime import datetime, timedelta, timezone
import base64

import cv2
import numpy as np
from concurrent.futures import ThreadPoolExecutor
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

from app.config import settings
from app.database import Base
from app.models import Report
from app.schemas.report import ReportCreate
from app.services.report_service import DuplicateReportError, create_report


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


def confirmed_camera_report(**overrides):
    now = datetime.now(timezone.utc)
    data = {
        "location_accuracy_m": 14.0,
        "location_timestamp": now.isoformat(),
        "detection_timestamp": now.isoformat(),
        "segmentation_polygon": [[2, 2], [20, 2], [20, 18], [2, 18]],
        "auto_generated": False,
    }
    data.update(overrides)
    return sample_report(**data)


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


def test_confirmed_camera_report_stores_fresh_gps_fields(client) -> None:
    response = client.post("/api/v1/reports", json=confirmed_camera_report())

    assert response.status_code == 201
    report = response.json()
    assert report["latitude"] == 19.076
    assert report["longitude"] == 72.877
    assert report["location_accuracy_m"] == 14.0
    assert report["location_timestamp"]
    assert report["segmentation_polygon"] == [[2.0, 2.0], [20.0, 2.0], [20.0, 18.0], [2.0, 18.0]]


def test_confirmed_crack_report_accepts_actual_confidence_mask_gps_and_image(client) -> None:
    image = np.zeros((8, 8, 3), dtype=np.uint8)
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    response = client.post(
        "/api/v1/reports",
        json=confirmed_camera_report(
            damage_type="Crack",
            confidence=0.50,
            annotated_image_data=base64.b64encode(encoded).decode("ascii"),
            annotated_image_media_type="image/png",
        ),
    )

    assert response.status_code == 201
    report = response.json()
    assert report["damage_type"] == "Crack"
    assert report["confidence"] == 0.50
    assert report["latitude"] == 19.076
    assert report["longitude"] == 72.877
    assert report["segmentation_polygon"] == [[2.0, 2.0], [20.0, 2.0], [20.0, 18.0], [2.0, 18.0]]
    saved_path = settings.report_image_dir / f"{report['id']}.png"
    try:
        assert saved_path.is_file()
    finally:
        saved_path.unlink(missing_ok=True)
        try:
            settings.report_image_dir.rmdir()
        except OSError:
            pass


def test_confirmed_camera_report_rejects_missing_or_bad_gps(client) -> None:
    missing = confirmed_camera_report(latitude=None, longitude=None)
    unpaired = confirmed_camera_report(latitude=None)
    inaccurate = confirmed_camera_report(location_accuracy_m=80.0)
    stale = confirmed_camera_report(
        location_timestamp=(datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat(),
    )

    assert client.post("/api/v1/reports", json=missing).status_code == 422
    assert client.post("/api/v1/reports", json=unpaired).status_code == 422
    assert client.post("/api/v1/reports", json=inaccurate).status_code == 422
    assert client.post("/api/v1/reports", json=stale).status_code == 422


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


def automatic_report(**overrides):
    image = np.zeros((12, 12, 3), dtype=np.uint8)
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    now = datetime.now(timezone.utc)
    payload = {
        "confidence": 0.82,
        "annotated_image_data": base64.b64encode(encoded).decode("ascii"),
        "annotated_image_media_type": "image/png",
        "location_accuracy_m": 12.0,
        "location_timestamp": now.isoformat(),
        "detection_timestamp": now.isoformat(),
        "segmentation_polygon": [[1, 1], [10, 1], [10, 10], [1, 10]],
        "auto_generated": True,
        "idempotency_key": "a1b2c3d4-e5f6-4789-aaaa-0123456789ab",
    }
    payload.update(overrides)
    return sample_report(**payload)


def test_automatic_report_stores_fresh_gps_and_segmentation(client) -> None:
    with client.websocket_connect("/ws/reports") as websocket:
        response = client.post("/api/v1/reports", json=automatic_report())
        event = websocket.receive_json()
    assert response.status_code == 201
    assert event["event"] == "report_created"
    assert event["report"]["id"] == response.json()["id"]
    report = response.json()
    saved_path = settings.report_image_dir / f"{report['id']}.png"
    try:
        assert report["auto_generated"] is True
        assert report["location_accuracy_m"] == 12.0
        assert report["location_timestamp"]
        assert report["detection_timestamp"]
        assert report["segmentation_polygon"] == [[1.0, 1.0], [10.0, 1.0], [10.0, 10.0], [1.0, 10.0]]
        assert client.get(report["image_reference"]).status_code == 200
    finally:
        saved_path.unlink(missing_ok=True)


def test_automatic_report_idempotency_returns_same_saved_report(client) -> None:
    payload = automatic_report()
    first = client.post("/api/v1/reports", json=payload)
    retry = client.post("/api/v1/reports", json=payload)

    assert first.status_code == 201
    assert retry.status_code == 200
    assert retry.headers["idempotent-replay"] == "true"
    assert retry.json()["id"] == first.json()["id"]
    assert len(client.get("/api/v1/reports").json()) == 1
    (settings.report_image_dir / f"{first.json()['id']}.png").unlink(missing_ok=True)


def test_automatic_report_rejects_stale_or_inaccurate_location(client) -> None:
    stale = automatic_report(location_timestamp=(datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat())
    inaccurate = automatic_report(idempotency_key="b1b2c3d4-e5f6-4789-aaaa-0123456789ab", location_accuracy_m=80)
    no_location = automatic_report(idempotency_key="c1b2c3d4-e5f6-4789-aaaa-0123456789ab", latitude=None, longitude=None)
    low_confidence = automatic_report(idempotency_key="d1b2c3d4-e5f6-4789-aaaa-0123456789ab", confidence=0.4)

    assert client.post("/api/v1/reports", json=stale).status_code == 422
    assert client.post("/api/v1/reports", json=inaccurate).status_code == 422
    assert client.post("/api/v1/reports", json=no_location).status_code == 422
    assert client.post("/api/v1/reports", json=low_confidence).status_code == 422
    assert client.get("/api/v1/reports").json() == []


def test_simultaneous_nearby_reports_are_serialized(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'concurrent-reports.db'}", poolclass=NullPool)
    Base.metadata.create_all(bind=engine)
    sessions = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    payload = ReportCreate(damage_type="Pothole", latitude=19.076, longitude=72.877)

    def create_once():
        with sessions() as db:
            try:
                report, created = create_report(db, payload)
                return "created" if created else "replayed", report.id
            except DuplicateReportError as error:
                return "duplicate", error.existing_report_id

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _index: create_once(), range(2)))
        assert sum(result[0] == "created" for result in results) == 1
        assert sum(result[0] == "duplicate" for result in results) == 1
        assert results[0][1] == results[1][1]
    finally:
        engine.dispose()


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
