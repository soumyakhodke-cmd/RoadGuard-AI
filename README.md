# RoadGuard AI

RoadGuard AI combines a FastAPI service, a two-class YOLOv8 segmentation model, a responsive HTML/CSS/JavaScript frontend, GPS-assisted report submission, SQLite reports, and a Leaflet map.

The container serves the frontend and backend from one origin. On Render, open the service URL for the dashboard, `/docs` for the API, `/health` for service health, and `/api/v1/ml/status` for checkpoint availability. WebSocket updates use `/ws/reports` on the same secure origin.

## Deployment settings

The Docker image installs CPU-only PyTorch and runs Uvicorn on `0.0.0.0:$PORT`, defaulting to port `7860` outside Render. Render supplies `PORT` (default `10000`) to web services. The image includes the trained checkpoint at `backend/app/ml/best.pt`. No access token or other application secret is required by the runtime.

The app stores its SQLite database at `/data/roadguard.db` and annotated report images under `/data/reports`. Render filesystems are ephemeral by default. To retain reports across deploys and restarts, attach a Render persistent disk mounted at `/data`. Without that disk, SQLite reports and annotated images can be lost when the service restarts or redeploys. Render persistent disks are available on paid web services and limit the service to one instance.

For mobile use, open the service URL over HTTPS and allow camera access. Automatic report saving is **off by default**. Start the camera, then explicitly switch on Automatic report saving to request location access. A report is only attempted when a segmented issue stays visible across three processed frames, confidence is at least 65%, and the latest location is no older than 30 seconds with accuracy within 50 metres. The backend rechecks these values, saves a unique request once, and applies the existing same-category, 10-metre, 60-second duplicate rule. Turning automatic saving off, stopping the camera, or leaving the camera page stops location watching and further automatic reports. Reports and their annotated photos are shared in RoadGuard; they are not sent to authorities. Use this only while safely observing on foot, never while driving.

The live camera requests a 640 × 480 stream where supported, sends resized JPEG frames up to 640 pixels, and keeps at most one inference request in flight. It targets a 200 ms request cadence (up to 5 FPS) when processing and network latency allow; actual throughput is shown only in optional diagnostics and is not guaranteed. Image-area severity is a prototype estimate; it does not measure physical damage depth or engineering risk. Real mobile camera, location and model performance depend on the device, browser, deployment resources and network.

The dashboard uses OpenStreetMap tiles, which require client network access. Do not commit runtime credentials. Configure any future credentials in the Render service's environment settings.
