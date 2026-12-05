"""SQLite engine, session factory, and declarative model base."""

from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings


class Base(DeclarativeBase):
    """Base class inherited by all SQLAlchemy models."""


connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
engine = create_engine(settings.database_url, connect_args=connect_args)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


def get_db() -> Generator[Session, None, None]:
    """Provide one database session per request and always close it."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def upgrade_sqlite_reports_schema(connection) -> None:
    """Add optional columns and idempotency index without dropping report data."""
    # create_all does not change an existing table. These nullable/defaulted
    # columns keep earlier SQLite deployments readable without dropping data.
    columns = {
        row["name"]
        for row in connection.exec_driver_sql("PRAGMA table_info(reports)").mappings()
    }
    additions = {
        "location_accuracy_m": "FLOAT",
        "location_timestamp": "DATETIME",
        "detection_timestamp": "DATETIME",
        "segmentation_polygon": "JSON",
        "auto_generated": "BOOLEAN NOT NULL DEFAULT 0",
        "idempotency_key": "VARCHAR(64)",
    }
    for name, sql_type in additions.items():
        if name not in columns:
            connection.exec_driver_sql(f"ALTER TABLE reports ADD COLUMN {name} {sql_type}")
    connection.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_reports_idempotency_key "
        "ON reports (idempotency_key)"
    )


def initialize_database() -> None:
    """Create tables and safely add optional report fields to older SQLite files."""
    from app.models import Report  # noqa: F401  (register model metadata)

    Base.metadata.create_all(bind=engine)
    if engine.dialect.name == "sqlite":
        with engine.begin() as connection:
            upgrade_sqlite_reports_schema(connection)
