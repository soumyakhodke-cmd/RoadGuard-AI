# RoadGuard AI

RoadGuard AI combines a FastAPI service, a two-class YOLOv8 segmentation model, a responsive HTML/CSS/JavaScript frontend, GPS-assisted report submission, SQLite reports, and a Leaflet map.

The container serves the frontend and backend from one origin. On Render, open the service URL for the dashboard, `/docs` for the API, `/health` for service health, and `/api/v1/ml/status` for checkpoint availability. WebSocket updates use `/ws/reports` on the same secure origin.

## Deployment settings

The Docker image installs CPU-only PyTorch and runs Uvicorn on `0.0.0.0:$PORT`, defaulting to port `7860` outside Render. Render supplies `PORT` (default `10000`) to web services. The image includes the trained checkpoint at `backend/app/ml/best.pt`. No access token or other application secret is required by the runtime.

The app stores its SQLite database at `/data/roadguard.db` and annotated report images under `/data/reports`. Render filesystems are ephemeral by default. To retain reports across deploys and restarts, attach a Render persistent disk mounted at `/data`. Without that disk, SQLite reports and annotated images can be lost when the service restarts or redeploys. Render persistent disks are available on paid web services and limit the service to one instance.

For mobile use, open the public Space URL over HTTPS, allow camera and location access, then select a detection and submit it to create a report. Image-area severity is a prototype estimate; it does not measure physical damage depth or engineering risk. CPU inference speed depends on image size and hardware; no 5 FPS guarantee is made.

The dashboard uses OpenStreetMap tiles, which require client network access. Do not commit runtime credentials. Configure any future credentials in the Render service's environment settings.
