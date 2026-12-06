# RoadGuard AI

RoadGuard AI combines a FastAPI service, a two-class YOLOv8 segmentation model, a responsive HTML/CSS/JavaScript frontend, GPS-assisted report submission, SQLite reports, and a Leaflet map.

The container serves the frontend and backend from one origin. On Render, open the service URL for the dashboard, `/docs` for the API, `/health` for service health, and `/api/v1/ml/status` for checkpoint availability. WebSocket updates use `/ws/reports` on the same secure origin.

## Deployment settings

The Docker image installs CPU-only PyTorch and runs Uvicorn on `0.0.0.0:$PORT`, defaulting to port `7860` outside Render. Render supplies `PORT` (default `10000`) to web services. The image includes the trained checkpoint at `backend/app/ml/best.pt`. No access token or other application secret is required by the runtime.

The app stores its SQLite database at `/data/roadguard.db` and annotated report images under `/data/reports`. Render filesystems are ephemeral by default. To retain reports across deploys and restarts, attach a Render persistent disk mounted at `/data`. Without that disk, SQLite reports and annotated images can be lost when the service restarts or redeploys. Render persistent disks are available on paid web services and limit the service to one instance.

For mobile use, open the service URL over HTTPS and allow camera access. Live inference uses the Render FastAPI service. A stable pothole or crack is offered in a confirmation card after three consecutive processed frames at or above 65% confidence. Choose **Add to Report** to request a fresh GPS fix (maximum age 30 seconds, accuracy within 50 metres) and submit the exact annotated frame, actual confidence, severity and segmentation polygon. Choose **Dismiss** to suppress the same visual issue for the session cooldown. No live detection is submitted without confirmation. The backend's same-category, 10-metre, 60-second duplicate check remains the final authority. Reports and annotated photos are shared in RoadGuard, not sent to authorities. Use the camera only while safely observing on foot, never while driving.

The live camera requests a 640 × 480 stream where supported, sends resized JPEG frames up to 640 pixels, and keeps at most one inference request in flight. It targets a 200 ms request cadence (up to 5 AI checks per second) when processing and network latency allow; actual measured camera preview FPS and AI request FPS are shown separately when the browser exposes preview frame timing. Neither rate is guaranteed. Backend confidence thresholds are configurable with `ROADGUARD_POTHOLE_CONFIDENCE_THRESHOLD` and `ROADGUARD_CRACK_CONFIDENCE_THRESHOLD` (both default to 0.40); `ROADGUARD_MIN_SEGMENTATION_AREA_RATIO` defaults to 0.0001 and `ROADGUARD_NMS_IOU_THRESHOLD` to 0.70. These initial conservative filters have not been calibrated against a labelled test set, so they are not an accuracy claim. Image-area severity is a prototype estimate; it does not measure physical damage depth or engineering risk. Real mobile camera, location and model performance depend on the device, browser, deployment resources and network.

The dashboard uses OpenStreetMap tiles, which require client network access. Do not commit runtime credentials. Configure any future credentials in the Render service's environment settings.
