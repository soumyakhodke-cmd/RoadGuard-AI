"""FastAPI application entry point."""

from contextlib import asynccontextmanager
from collections.abc import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.config import settings
from app.database import initialize_database
from app.routes.health import router as health_router
from app.routes.ml import router as ml_router
from app.routes.reports import router as reports_router
from app.routes.websocket import router as websocket_router
from app.services.inference_service import RoadDamageModel


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    """Initialize SQLite and load the local model once per application startup."""
    initialize_database()
    model_service = RoadDamageModel()
    model_service.load()
    application.state.model_service = model_service
    yield


app = FastAPI(
    title=settings.app_name,
    description="Road damage reporting with local YOLOv8 segmentation inference.",
    version="0.2.0",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Server-Timing"],
)
app.mount(
    "/media/reports",
    StaticFiles(directory=settings.report_image_dir, check_dir=False),
    name="report-images",
)
app.include_router(health_router)
app.include_router(ml_router)
app.include_router(reports_router)
app.include_router(websocket_router)
# Mount the frontend last so it cannot shadow API, docs, media, or WebSocket routes.
app.mount("/", StaticFiles(directory=settings.frontend_dir, html=True), name="frontend")
