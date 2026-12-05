"""Smoke tests for service and model integration status endpoints."""

from fastapi.testclient import TestClient

from app.main import app


def test_health_check() -> None:
    with TestClient(app) as client:
        response = client.get("/health")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert response.json()["application"] == "RoadGuard AI"


def test_model_status_reports_checkpoint_and_runtime_availability(client) -> None:
    response = client.get("/api/v1/ml/status")
    assert response.status_code == 200
    body = response.json()
    assert body["integrated"] is True
    assert body["available"] is False
    assert body["status"] == "unavailable"
    assert body["classes"] == {"0": "pothole", "1": "crack"}


def test_frontend_localhost_origin_is_allowed_by_cors() -> None:
    with TestClient(app) as client:
        response = client.get("/health", headers={"Origin": "http://127.0.0.1:5500"})

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://127.0.0.1:5500"


def test_frontend_is_served_from_the_api_origin(client) -> None:
    homepage = client.get("/")
    javascript = client.get("/js/api.js")
    stylesheet = client.get("/css/style.css")
    docs = client.get("/docs")

    assert homepage.status_code == 200
    assert "Report an issue" in homepage.text
    assert javascript.status_code == 200
    assert "window.location.origin" in javascript.text
    assert stylesheet.status_code == 200
    assert docs.status_code == 200
