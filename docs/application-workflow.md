# RoadGuard AI application workflow

## Detection and severity

`POST /api/v1/ml/predict` runs the local YOLOv8 segmentation checkpoint. Each detection returns its class, confidence, box, segmentation polygon, mask-area ratio, and an image-area severity estimate. The backend requests masks at the source image dimensions and counts foreground mask pixels; it does not substitute the box area.

The prototype thresholds are:

- Minor: mask covers less than 2% of the source image.
- Moderate: 2% through 8%, inclusive.
- Severe: more than 8%.

This is an image-area estimate. It does not measure physical depth, damage volume, or engineering risk.

## Report workflow

Camera frames and uploaded images run inference only. A user must select **Submit report** for a detection. The browser then requests a fresh device location; if permission is denied or location is unavailable, that report is not submitted. The request includes the actual coordinates, class, confidence, image-area severity, and the backend-annotated PNG. The server stores the PNG under `backend/data/reports/`, returns its `/media/reports/<report-id>.png` reference, and commits the report to SQLite. A successful create is broadcast over `/ws/reports`.

The existing duplicate rule checks matching categories within the configured 10 metre and 60 second thresholds. These can be changed with `ROADGUARD_DUPLICATE_DISTANCE_METRES` and `ROADGUARD_DUPLICATE_WINDOW_SECONDS`.

## Local and phone testing

The camera capture interval is configured by `window.ROADGUARD_CAPTURE_INTERVAL_MS` in `frontend/index.html`; it defaults to 1000 ms and has a 200 ms lower bound. The UI measures prediction response time and observed completion-to-completion FPS. The interval does not guarantee 5 FPS because model processing time is additional.

The backend's default CORS origins remain `http://localhost:5500` and `http://127.0.0.1:5500`. For a phone testing a frontend served from a computer's LAN address, set `ROADGUARD_CORS_ORIGINS` to the exact browser origin, for example `http://192.168.1.20:5500`, and start Uvicorn bound to `0.0.0.0`. The phone and server must be reachable on the same network. Browser camera and geolocation permissions may require HTTPS on non-localhost origins. No physical phone or real-road performance claim is implied by the implementation or automated tests.
