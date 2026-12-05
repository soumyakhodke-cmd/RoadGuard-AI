"""Backward-compatible SQLite schema migration tests."""

from sqlalchemy import create_engine

from app.database import upgrade_sqlite_reports_schema


def test_legacy_report_rows_survive_automatic_reporting_migration() -> None:
    engine = create_engine("sqlite://")
    try:
        with engine.begin() as connection:
            connection.exec_driver_sql(
                "CREATE TABLE reports ("
                "id VARCHAR(36) PRIMARY KEY, damage_type VARCHAR(20) NOT NULL, "
                "confidence FLOAT, severity VARCHAR(20) NOT NULL, latitude FLOAT, longitude FLOAT, "
                "created_at DATETIME NOT NULL, image_reference VARCHAR(500), status VARCHAR(20) NOT NULL)"
            )
            connection.exec_driver_sql(
                "INSERT INTO reports (id, damage_type, severity, created_at, status) "
                "VALUES ('legacy-id', 'Pothole', 'Minor', '2026-01-01 00:00:00', 'Open')"
            )
            upgrade_sqlite_reports_schema(connection)
            columns = {row["name"] for row in connection.exec_driver_sql("PRAGMA table_info(reports)").mappings()}
            report = connection.exec_driver_sql("SELECT * FROM reports WHERE id = 'legacy-id'").mappings().one()

        assert {"location_accuracy_m", "location_timestamp", "detection_timestamp", "segmentation_polygon", "auto_generated", "idempotency_key"} <= columns
        assert report["id"] == "legacy-id"
        assert report["auto_generated"] == 0
    finally:
        engine.dispose()
