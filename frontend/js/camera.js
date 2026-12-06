import { api } from './api.js';
import { displayLocation, getCurrentLocation, LocationSession } from './gps.js';
import { StableDetectionTracker } from './detection-tracker.js';
import { clearSegmentationOverlay, drawSegmentationOverlay, drawSegmentationPolygons } from './segmentation-overlay.js';

let activeStream = null;
let captureTimer = null;
let activeController = null;
let runId = 0;
let predictionInFlight = false;
let reportSubmissionInFlight = false;
let lastFrameCompletedAt = null;
let errorRetryDelay = 500;
let reportDraft = null;
let draftLocation = null;
let locationChoiceMade = false;
let currentGpsFix = null;
let gpsStatusMessage = 'Location not requested yet. Open the camera or choose Retry location.';
let sessionStableCount = 0;
let sessionSavedCount = 0;
let sessionDuplicateCount = 0;
let sessionDismissedCount = 0;
let lastInferenceError = false;
let lastRenderedDetectionSignature = null;
let latestDetections = [];
let latestAnnotatedImage = null;
let latestLiveOverlay = null;
let overlayStaleTimer = null;
let previewFrameHandle = null;
let previewFrameCount = 0;
let previewWindowStart = 0;
let annotationJobInFlight = false;
const annotationJobs = new Set();
function configuredConfidence(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : fallback;
}
const CONFIRMATION_MIN_CONFIDENCE = {
  pothole: configuredConfidence(window.ROADGUARD_POTHOLE_CONFIRMATION_CONFIDENCE, 0.65),
  crack: configuredConfidence(window.ROADGUARD_CRACK_CONFIRMATION_CONFIDENCE, 0.45),
};
const GPS_MAX_AGE_MS = 30_000;
const GPS_MAX_ACCURACY_M = 50;
const GPS_TIMEOUT_MS = Math.max(5000, Number(window.ROADGUARD_GPS_TIMEOUT_MS) || 20_000);
const TARGET_FRAME_INTERVAL_MS = Math.min(5000, Math.max(100, Number(window.ROADGUARD_CAPTURE_INTERVAL_MS) || 200));
const INFERENCE_MAX_EDGE = Math.min(1280, Math.max(320, Number(window.ROADGUARD_INFERENCE_MAX_EDGE) || 640));
const JPEG_QUALITY = Math.min(0.95, Math.max(0.65, Number(window.ROADGUARD_JPEG_QUALITY) || 0.78));
const SLOW_FIRST_RESPONSE_MS = Math.min(60_000, Math.max(3000, Number(window.ROADGUARD_SLOW_FIRST_RESPONSE_MS) || 8000));
const STABILITY_FRAMES = Math.max(2, Number(window.ROADGUARD_STABILITY_FRAMES) || 3);
const configuredMinimumIoU = Number(window.ROADGUARD_DETECTION_MIN_IOU);
const DETECTION_MIN_IOU = Number.isFinite(configuredMinimumIoU)
  ? Math.min(1, Math.max(0, configuredMinimumIoU))
  : 0.25;
const TRACK_COOLDOWN_MS = Math.max(1000, Number(window.ROADGUARD_DETECTION_COOLDOWN_MS) || 60_000);
const MAX_OVERLAY_AGE_MS = Math.max(500, TARGET_FRAME_INTERVAL_MS * 4);
const detectionTracker = new StableDetectionTracker({
  requiredFrames: STABILITY_FRAMES,
  minimumConfidenceByClass: CONFIRMATION_MIN_CONFIDENCE,
  minimumBoxIoU: DETECTION_MIN_IOU,
  allowedMisses: 0,
  cooldownMs: TRACK_COOLDOWN_MS,
});
const inferenceCanvas = document.createElement('canvas');
const inferenceCanvasContext = inferenceCanvas.getContext('2d');
const reportAnnotationCanvas = document.createElement('canvas');
const reportAnnotationContext = reportAnnotationCanvas.getContext('2d');

const video = document.querySelector('#cameraVideo');
const cameraStage = document.querySelector('#cameraStage');
const cameraPreviewShell = document.querySelector('#cameraPreviewShell');
const segmentationOverlay = document.querySelector('#segmentationOverlay');
const placeholder = document.querySelector('#cameraPlaceholder');
const message = document.querySelector('#cameraMessage');
const select = document.querySelector('#cameraSelect');
const annotatedFrame = document.querySelector('#annotatedFrame');
const predictionStatus = document.querySelector('#predictionStatus');
const detectionHeadline = document.querySelector('#detectionHeadline');
const detectionCount = document.querySelector('#detectionCount');
const detectionList = document.querySelector('#detectionList');
const reportStatus = document.querySelector('#reportStatus');
const performanceStatus = document.querySelector('#performanceStatus');
const uploadInput = document.querySelector('#roadImageUpload');
const uploadButton = document.querySelector('#analyzeRoadImage');
const uploadStatus = document.querySelector('#uploadStatus');
const gpsSessionStatus = document.querySelector('#gpsSessionStatus');
const retryGpsButton = document.querySelector('#retryGpsButton');
const confirmationStatus = document.querySelector('#confirmationStatus');
const inferenceModeStatus = document.querySelector('#inferenceModeStatus');
const confirmationCards = document.querySelector('#confirmationCards');
const sessionDetectionCount = document.querySelector('#sessionDetectionCount');
const sessionSavedCountElement = document.querySelector('#sessionSavedCount');
const sessionDuplicateCountElement = document.querySelector('#sessionDuplicateCount');
const sessionDismissedCountElement = document.querySelector('#sessionDismissedCount');
const previewFpsStatus = document.querySelector('#previewFpsStatus');
const pendingConfirmations = new Map();
let selectedPreviewUrl = null;
const locationSession = new LocationSession({
  timeoutMs: GPS_TIMEOUT_MS,
  maxAgeMs: GPS_MAX_AGE_MS,
  maxAccuracyM: GPS_MAX_ACCURACY_M,
  onStatus: handleGpsSessionStatus,
});

retryGpsButton.addEventListener('click', () => { void retryGpsLocation(); });

uploadInput.addEventListener('change', () => {
  if (selectedPreviewUrl) URL.revokeObjectURL(selectedPreviewUrl);
  selectedPreviewUrl = null;
  const preview = document.querySelector('#uploadPreview'); const file = uploadInput.files?.[0];
  if (file && file.type.startsWith('image/')) { selectedPreviewUrl = URL.createObjectURL(file); preview.src = selectedPreviewUrl; preview.hidden = false; uploadStatus.textContent = 'Photo selected. Choose “Check this photo” to review it.'; }
  else { preview.hidden = true; preview.removeAttribute('src'); uploadStatus.textContent = file ? 'Choose a supported image file.' : 'No photo selected.'; }
});

function setPredictionStatus(text, headline = 'Photo check') {
  predictionStatus.textContent = text;
  detectionHeadline.textContent = headline;
}

function updateReportStep(step) {
  document.querySelectorAll('.report-steps li').forEach((item, index) => {
    const active = index + 1 === step;
    item.classList.toggle('current', active);
    if (active) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
  });
}

function clearPrediction() {
  detectionCount.textContent = '0';
  detectionList.replaceChildren();
  const empty = document.createElement('li');
  empty.className = 'detection-empty';
  empty.textContent = 'No photo checked yet.';
  detectionList.append(empty);
  annotatedFrame.hidden = true;
  annotatedFrame.removeAttribute('src');
  latestDetections = [];
  latestAnnotatedImage = null;
  lastRenderedDetectionSignature = null;
  clearLiveSegmentationOverlay();
}

function updateSessionMetrics() {
  sessionDetectionCount.textContent = String(sessionStableCount);
  sessionSavedCountElement.textContent = String(sessionSavedCount);
  sessionDuplicateCountElement.textContent = String(sessionDuplicateCount);
  sessionDismissedCountElement.textContent = String(sessionDismissedCount);
}

function freshGpsFix(fix) {
  if (!fix || !Number.isFinite(fix.latitude) || !Number.isFinite(fix.longitude)
      || fix.latitude < -90 || fix.latitude > 90 || fix.longitude < -180 || fix.longitude > 180
      || !Number.isFinite(fix.accuracy) || fix.accuracy > GPS_MAX_ACCURACY_M) return null;
  const locationTime = Date.parse(fix.timestamp);
  const ageMs = Date.now() - locationTime;
  return Number.isFinite(locationTime) && ageMs >= -5000 && ageMs <= GPS_MAX_AGE_MS ? fix : null;
}

function gpsMessageForState(state, fix, error) {
  if (state === 'available' && fix) return `Location available (±${Math.round(fix.accuracy)} m).`;
  if (state === 'inaccurate' && fix) return `Location accuracy insufficient (±${Math.round(fix.accuracy)} m). Move to a place with a clearer sky view or tap Retry location.`;
  if (state === 'getting') return 'Getting your location…';
  if (state === 'idle') return 'Location not requested. Open the camera or choose Retry location.';
  if (state === 'denied') return error?.message || 'Location permission was denied. Allow Location for RoadGuard in your browser site settings, then tap Retry location.';
  if (state === 'timeout') return error?.message || 'The location request timed out. Check device location services and tap Retry location.';
  if (state === 'unavailable') return error?.message || 'Location is unavailable. Check device GPS and tap Retry location.';
  if (state === 'insecure') return error?.message || 'Location needs a secure HTTPS connection (or localhost).';
  if (state === 'unsupported') return error?.message || 'This browser does not support location.';
  if (state === 'stale') return error?.message || 'The last location is too old. Getting a current location…';
  if (state === 'cancelled') return error?.message || 'Location request stopped because the camera session ended.';
  return error?.message || 'Location is unavailable. Tap Retry location to try again.';
}

function handleGpsSessionStatus({ state, fix = null, error = null }) {
  if (fix) {
    currentGpsFix = fix;
    displayLocation(fix);
  } else if (state === 'denied' || state === 'idle') {
    currentGpsFix = null;
  }
  gpsStatusMessage = gpsMessageForState(state, fix, error);
  gpsSessionStatus.textContent = gpsStatusMessage;
  gpsSessionStatus.dataset.state = state;
  for (const pending of pendingConfirmations.values()) {
    pending.location.textContent = `GPS: ${gpsStatusMessage}`;
  }
}

async function retryGpsLocation() {
  if (retryGpsButton.disabled) return;
  retryGpsButton.disabled = true;
  try {
    await locationSession.retry();
  } catch {
    // The status line and confirmation card show the specific retry error.
  } finally {
    retryGpsButton.disabled = false;
  }
}

function clearLiveSegmentationOverlay() {
  if (overlayStaleTimer !== null) window.clearTimeout(overlayStaleTimer);
  overlayStaleTimer = null;
  latestLiveOverlay = null;
  clearSegmentationOverlay(segmentationOverlay);
  segmentationOverlay.hidden = true;
}

function redrawLatestLiveOverlay() {
  const latest = latestLiveOverlay;
  if (!latest) return;
  const capturedTime = Date.parse(latest.capturedAt);
  const age = Date.now() - capturedTime;
  if (latest.run !== runId || !Number.isFinite(capturedTime) || age < -5000 || age > MAX_OVERLAY_AGE_MS) {
    clearLiveSegmentationOverlay();
    return;
  }
  segmentationOverlay.hidden = false;
  const rendered = drawSegmentationOverlay(
    segmentationOverlay,
    latest.detections,
    latest.frameSize.width,
    latest.frameSize.height,
  );
  segmentationOverlay.hidden = rendered === 0;
}

function updateCameraResponsiveLayout() {
  if (activeStream && video.videoWidth && video.videoHeight) {
    const availableWidth = cameraPreviewShell.clientWidth;
    const frameRatio = video.videoWidth / video.videoHeight;
    const widthForMaximumHeight = 590 * frameRatio;
    cameraStage.style.width = `${Math.min(availableWidth, widthForMaximumHeight)}px`;
    cameraStage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    cameraStage.style.minHeight = '0';
    cameraStage.style.marginInline = 'auto';
  }
  cameraPreviewShell.classList.toggle('confirmation-below-preview', cameraStage.getBoundingClientRect().height < 360);
  redrawLatestLiveOverlay();
}

const cameraResizeObserver = typeof ResizeObserver === 'undefined'
  ? null
  : new ResizeObserver(updateCameraResponsiveLayout);
cameraResizeObserver?.observe(cameraStage);
cameraResizeObserver?.observe(cameraPreviewShell);
window.addEventListener('resize', updateCameraResponsiveLayout, { passive: true });

function syncCameraAspectRatio() {
  if (!activeStream || !video.videoWidth || !video.videoHeight) return;
  cameraStage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  cameraStage.style.minHeight = '0';
  updateCameraResponsiveLayout();
}

video.addEventListener('resize', syncCameraAspectRatio);

function stopPreviewFps() {
  if (previewFrameHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
    video.cancelVideoFrameCallback(previewFrameHandle);
  }
  previewFrameHandle = null;
  previewFrameCount = 0;
  previewWindowStart = 0;
  previewFpsStatus.textContent = 'Camera preview FPS appears after the camera starts.';
}

function startPreviewFps(run) {
  stopPreviewFps();
  if (typeof video.requestVideoFrameCallback !== 'function') {
    previewFpsStatus.textContent = 'This browser does not expose camera preview timing.';
    return;
  }
  const onFrame = (now) => {
    if (run !== runId || !activeStream) return;
    if (!previewWindowStart) previewWindowStart = now;
    previewFrameCount += 1;
    const elapsed = now - previewWindowStart;
    if (elapsed >= 1000) {
      const framesPerSecond = (previewFrameCount * 1000) / elapsed;
      previewFpsStatus.textContent = `Camera preview ${framesPerSecond.toFixed(1)} FPS`;
      previewFrameCount = 0;
      previewWindowStart = now;
    }
    previewFrameHandle = video.requestVideoFrameCallback(onFrame);
  };
  previewFrameHandle = video.requestVideoFrameCallback(onFrame);
}

function clearPendingConfirmations() {
  for (const pending of pendingConfirmations.values()) detectionTracker.markHandled(pending.track);
  pendingConfirmations.clear();
  confirmationCards.replaceChildren();
}

function dismissConfirmation(trackId) {
  const pending = pendingConfirmations.get(trackId);
  if (!pending) return;
  detectionTracker.markHandled(pending.track);
  pendingConfirmations.delete(trackId);
  pending.card.remove();
  sessionDismissedCount += 1;
  updateSessionMetrics();
  confirmationStatus.textContent = 'Detection dismissed. No report was created.';
}

function createConfirmationCard(track, annotatedImage, capturedAt, detectionSnapshot = track.detection) {
  const card = document.createElement('article');
  card.className = 'confirmation-card';
  const heading = document.createElement('h3');
  heading.textContent = 'Road damage detected';
  const detail = document.createElement('p');
  detail.className = 'confirmation-card-meta';
  const image = document.createElement('img');
  image.className = 'confirmation-card-image';
  image.alt = `Model annotated ${track.detection.class_name} detection`;
  image.src = `data:${annotatedImage.media_type};base64,${annotatedImage.data}`;
  const location = document.createElement('p');
  location.className = 'confirmation-card-meta confirmation-card-location';
  location.textContent = 'Your current location will be checked when you choose Add to Report.';
  const status = document.createElement('p');
  status.className = 'confirmation-card-status';
  status.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'confirmation-card-actions';
  const addButton = document.createElement('button');
  addButton.type = 'button';
  addButton.className = 'button button-primary';
  addButton.textContent = 'Add to Report';
  const dismissButton = document.createElement('button');
  dismissButton.type = 'button';
  dismissButton.className = 'button button-secondary';
  dismissButton.textContent = 'Dismiss';
  actions.append(addButton, dismissButton);
  card.append(heading, detail, image, location, status, actions);

  const detection = {
    ...detectionSnapshot,
    bounding_box: { ...detectionSnapshot.bounding_box },
    segmentation_polygon: detectionSnapshot.segmentation_polygon.map((point) => [...point]),
  };
  const pending = { track, detection, card, detail, image, location, status, addButton, dismissButton, annotatedImage, capturedAt };
  addButton.addEventListener('click', () => { void submitConfirmedReport(track.id); });
  dismissButton.addEventListener('click', () => dismissConfirmation(track.id));
  pendingConfirmations.set(track.id, pending);
  confirmationCards.append(card);
  updateConfirmationCard(pending);
  return pending;
}

function updateConfirmationCard(pending) {
  const { detection, detail, location } = pending;
  detail.textContent = `${detection.class_name === 'pothole' ? 'Pothole' : 'Crack'} · ${(detection.confidence * 100).toFixed(1)}% confidence · ${detection.severity} image-area estimate`;
  location.textContent = `GPS: ${gpsStatusMessage}`;
}

async function submitConfirmedReport(trackId) {
  const pending = pendingConfirmations.get(trackId);
  if (!pending || pending.addButton.disabled) return;
  pending.addButton.disabled = true;
  pending.dismissButton.disabled = true;
  pending.addButton.textContent = 'Getting your location…';
  pending.status.textContent = 'Getting your location…';
  confirmationStatus.textContent = 'Waiting for a fresh, accurate location before adding the report.';
  gpsSessionStatus.textContent = 'Getting your location…';
  let location = null;
  try {
    location = await locationSession.requireFreshFix();
    currentGpsFix = location;
    const fix = freshGpsFix(location);
    if (!fix) {
      const reason = location?.accuracy > GPS_MAX_ACCURACY_M
        ? `Location accuracy is too low (±${Math.round(location.accuracy)} m). Move to an open area and try again.`
        : 'A fresh location is not available. Try again when your device can get a reliable GPS fix.';
      gpsSessionStatus.textContent = reason;
      pending.location.textContent = reason;
      pending.status.textContent = 'No report was created because location could not be verified.';
      return;
    }
    if (!pendingConfirmations.has(trackId)) return;

    pending.addButton.textContent = 'Adding report…';
    pending.status.textContent = 'Adding the confirmed report to RoadGuard…';
    const detection = pending.detection;
    const report = await api.createReport({
      damage_type: detection.class_name === 'pothole' ? 'Pothole' : 'Crack',
      confidence: detection.confidence,
      severity: detection.severity,
      latitude: fix.latitude,
      longitude: fix.longitude,
      location_accuracy_m: fix.accuracy,
      location_timestamp: fix.timestamp,
      detection_timestamp: pending.capturedAt,
      segmentation_polygon: detection.segmentation_polygon,
      auto_generated: false,
      annotated_image_data: pending.annotatedImage.data,
      annotated_image_media_type: pending.annotatedImage.media_type,
    });

    detectionTracker.markHandled(pending.track);
    pendingConfirmations.delete(trackId);
    pending.card.remove();
    sessionSavedCount += 1;
    updateSessionMetrics();
    reportStatus.textContent = 'Your confirmed report was added to RoadGuard.';
    confirmationStatus.textContent = 'Report added successfully.';
    gpsSessionStatus.textContent = `Location available (±${Math.round(fix.accuracy)} m).`;
    window.dispatchEvent(new CustomEvent('roadguard:report-saved', { detail: report }));
  } catch (error) {
    if (error.status === 409) {
      detectionTracker.markHandled(pending.track);
      pendingConfirmations.delete(trackId);
      pending.card.remove();
      sessionDuplicateCount += 1;
      updateSessionMetrics();
      confirmationStatus.textContent = 'A similar road issue was already recorded nearby. No duplicate report was added.';
      pending.status.textContent = 'A similar report already exists nearby.';
    } else {
      const messageText = location
        ? 'RoadGuard could not add this report. Your detection is still here so you can retry.'
        : error.message || 'Location is unavailable. Allow location access and try again.';
      pending.status.textContent = messageText;
      confirmationStatus.textContent = location
        ? 'The report was not confirmed by RoadGuard. You can retry.'
        : 'Waiting for a reliable location. No report was created.';
      if (!location) gpsSessionStatus.textContent = messageText;
    }
  } finally {
    if (pendingConfirmations.has(trackId)) {
      pending.addButton.disabled = false;
      pending.dismissButton.disabled = false;
      pending.addButton.textContent = 'Add to Report';
    }
  }
}

async function createLiveAnnotatedImage(frameBlob, detections, frameSize, run) {
  if (!reportAnnotationContext || !frameSize?.width || !frameSize?.height) {
    throw new Error('Could not prepare the confirmed camera image.');
  }
  let bitmap;
  let objectUrl;
  try {
    if ('createImageBitmap' in window) bitmap = await createImageBitmap(frameBlob);
    else {
      objectUrl = URL.createObjectURL(frameBlob);
      bitmap = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Could not prepare the confirmed camera image.'));
        image.src = objectUrl;
      });
    }
    if (run !== runId || !activeStream) throw new Error('Camera session ended before the frame was prepared.');
    reportAnnotationCanvas.width = frameSize.width;
    reportAnnotationCanvas.height = frameSize.height;
    reportAnnotationContext.drawImage(bitmap, 0, 0, frameSize.width, frameSize.height);
    drawSegmentationPolygons(
      reportAnnotationContext, detections, frameSize.width, frameSize.height, frameSize.width, frameSize.height,
    );
    const png = await new Promise((resolve, reject) => reportAnnotationCanvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error('Could not encode the confirmed camera image.')),
      'image/png',
    ));
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the confirmed camera image.'));
      reader.readAsDataURL(png);
    });
    return { media_type: 'image/png', data: String(dataUrl).split(',', 2)[1] };
  } finally {
    bitmap?.close?.();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

function handleStableDetections(detections, frameBlob, frameSize, capturedAt, run) {
  const stableTracks = detectionTracker.observe(detections);
  if (window.ROADGUARD_DIAGNOSTICS) {
    console.debug('RoadGuard live confirmation diagnostics', detections.map((detection) => {
      const eligibility = detectionTracker.statusFor(detection);
      return {
        class_name: detection.class_name,
        confidence: detection.confidence,
        confirmation_threshold: eligibility.confidenceThreshold,
        confidence_eligible: eligibility.confidenceEligible,
        consecutive_frames: eligibility.consecutiveFrames,
        required_frames: eligibility.requiredFrames,
        stable: eligibility.stable,
        report_confirmation_eligible: eligibility.eligible,
      };
    }));
  }
  const readyTracks = [];
  for (const track of stableTracks) {
    if (!track.countedStable) {
      track.countedStable = true;
      sessionStableCount += 1;
      updateSessionMetrics();
    }
    if (pendingConfirmations.has(track.id)) continue;
    if (annotationJobInFlight || annotationJobs.has(`${run}:${track.id}`)) continue;
    const alreadyAwaitingSameIssue = [...pendingConfirmations.values()].some((pending) =>
      pending.detection.class_name === track.detection.class_name
      && boxOverlapRatio(pending.detection.bounding_box, track.detection.bounding_box) >= 0.25);
    if (alreadyAwaitingSameIssue) {
      detectionTracker.markHandled(track);
      continue;
    }
    readyTracks.push({ track, detection: {
      ...track.detection,
      bounding_box: { ...track.detection.bounding_box },
      segmentation_polygon: track.detection.segmentation_polygon.map((point) => [...point]),
    } });
  }
  if (readyTracks.length) {
    annotationJobInFlight = true;
    const jobKeys = readyTracks.map(({ track }) => `${run}:${track.id}`);
    for (const jobKey of jobKeys) annotationJobs.add(jobKey);
    void createLiveAnnotatedImage(frameBlob, detections, frameSize, run).then((annotatedImage) => {
      if (run !== runId || !activeStream) return;
      for (const { track, detection } of readyTracks) {
        if (!track.handled && !pendingConfirmations.has(track.id)) {
          createConfirmationCard(track, annotatedImage, capturedAt, detection);
        }
      }
    }).catch(() => {
      if (run === runId) confirmationStatus.textContent = 'The detection is available, but its exact annotated frame could not be prepared. No report was created.';
    }).finally(() => {
      annotationJobInFlight = false;
      for (const jobKey of jobKeys) annotationJobs.delete(jobKey);
    });
  }
  if (pendingConfirmations.size) {
    confirmationStatus.textContent = `${pendingConfirmations.size} stable detection${pendingConfirmations.size === 1 ? '' : 's'} waiting for your decision.`;
  } else if (annotationJobInFlight && stableTracks.length) {
    confirmationStatus.textContent = 'Preparing the exact camera frame for your confirmation…';
  } else if (!stableTracks.length) {
    confirmationStatus.textContent = 'Scanning the road. A report is only created after you confirm a stable detection.';
  }
}

function boxOverlapRatio(first, second) {
  const x1 = Math.max(first.x1, second.x1);
  const y1 = Math.max(first.y1, second.y1);
  const x2 = Math.min(first.x2, second.x2);
  const y2 = Math.min(first.y2, second.y2);
  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const areaOne = Math.max(0, first.x2 - first.x1) * Math.max(0, first.y2 - first.y1);
  const areaTwo = Math.max(0, second.x2 - second.x1) * Math.max(0, second.y2 - second.y1);
  const union = areaOne + areaTwo - intersection;
  return union > 0 ? intersection / union : 0;
}

function renderLiveSegmentation(detections, frameSize, capturedAt, run) {
  clearLiveSegmentationOverlay();
  const capturedTime = Date.parse(capturedAt);
  const age = Date.now() - capturedTime;
  if (run !== runId || !Number.isFinite(capturedTime) || age < -5000 || age > MAX_OVERLAY_AGE_MS
      || !detections.length || !frameSize?.width || !frameSize?.height) return;

  latestLiveOverlay = { detections, frameSize, capturedAt, run };
  // Hidden canvases report a zero-sized client rect. Reveal it before measuring
  // so the polygons are drawn into the same visible bounds as the camera video.
  segmentationOverlay.hidden = false;
  redrawLatestLiveOverlay();
  if (!segmentationOverlay.hidden) {
    overlayStaleTimer = window.setTimeout(clearLiveSegmentationOverlay, MAX_OVERLAY_AGE_MS);
  }
}

function showDetections(result, timing = {}, capturedAt = new Date().toISOString(), liveFrame = false, run = runId, frameSize = null, frameBlob = null) {
  updateReportStep(2);
  detectionCount.textContent = String(result.detection_count);
  latestDetections = result.detections;
  latestAnnotatedImage = result.annotated_image?.data ? result.annotated_image : null;
  if (result.annotated_image?.data && result.annotated_image?.media_type) {
    annotatedFrame.src = `data:${result.annotated_image.media_type};base64,${result.annotated_image.data}`;
    annotatedFrame.hidden = false;
  } else if (liveFrame) {
    annotatedFrame.hidden = true;
    annotatedFrame.removeAttribute('src');
  }

  const overlayStarted = performance.now();
  if (liveFrame) {
    renderLiveSegmentation(result.detections, frameSize, capturedAt, run);
    if (frameBlob) handleStableDetections(result.detections, frameBlob, frameSize, capturedAt, run);
  } else {
    clearLiveSegmentationOverlay();
  }
  const overlayMs = performance.now() - overlayStarted;
  if (Number.isFinite(timing.responseMs)) {
    const details = [];
    if (Number.isFinite(timing.frameDrawMs)) details.push(`capture/resize ${timing.frameDrawMs.toFixed(1)} ms`);
    if (Number.isFinite(timing.jpegEncodeMs)) details.push(`JPEG encode ${timing.jpegEncodeMs.toFixed(1)} ms`);
    if (Number.isFinite(timing.formMs)) details.push(`request prep ${timing.formMs.toFixed(1)} ms`);
    if (Number.isFinite(timing.frameBytes)) details.push(`upload image ${(timing.frameBytes / 1024).toFixed(0)} KB`);
    const apiTiming = result._timing;
    if (Number.isFinite(apiTiming?.networkWaitMs)) details.push(`request→response ${apiTiming.networkWaitMs.toFixed(0)} ms`);
    else details.push(`fetch-to-headers ${apiTiming?.fetchMs?.toFixed?.(0) ?? '—'} ms`);
    const server = apiTiming?.serverTiming || {};
    if (Number.isFinite(server.inference)) details.push(`model ${server.inference.toFixed(0)} ms`);
    if (Number.isFinite(server.postprocess)) details.push(`postprocess ${server.postprocess.toFixed(0)} ms`);
    if (Number.isFinite(server.annotation) && server.annotation > 0) details.push(`annotate ${server.annotation.toFixed(0)} ms`);
    if (Number.isFinite(apiTiming?.responseTransferMs)) details.push(`response transfer ${apiTiming.responseTransferMs.toFixed(0)} ms`);
    if (Number.isFinite(apiTiming?.bodyReadMs)) details.push(`JSON parse ${apiTiming.bodyReadMs.toFixed(0)} ms`);
    details.push(`mask render ${overlayMs.toFixed(1)} ms`);
    const fps = Number.isFinite(timing.inferenceFps) ? ` · AI ${timing.inferenceFps.toFixed(2)} FPS` : '';
    performanceStatus.textContent = `${timing.responseMs.toFixed(0)} ms total${fps} · ${details.join(' · ')}`;
  }
  if (result.detection_count === 0) {
    if (lastRenderedDetectionSignature !== 'empty') {
      const empty = document.createElement('li');
      empty.className = 'detection-empty';
      empty.textContent = 'No damage detected in this frame.';
      detectionList.replaceChildren(empty);
      lastRenderedDetectionSignature = 'empty';
    }
    setPredictionStatus('No damage detected in the latest frame.', 'No damage detected');
    return;
  }

  const signature = result.detections.map((detection) => [
    detection.class_name,
    detection.confidence.toFixed(2),
    detection.severity,
    liveFrame ? JSON.stringify(detectionTracker.statusFor(detection)) : '',
    Math.round(detection.bounding_box.x1 / 16),
    Math.round(detection.bounding_box.y1 / 16),
    Math.round(detection.bounding_box.x2 / 16),
    Math.round(detection.bounding_box.y2 / 16),
  ].join(':')).join('|');
  if (signature !== lastRenderedDetectionSignature) {
    detectionList.replaceChildren();
    result.detections.forEach((detection, index) => {
      const item = document.createElement('li');
      const name = document.createElement('strong'); name.textContent = detection.class_name;
      const confidence = document.createElement('span'); confidence.textContent = `${(detection.confidence * 100).toFixed(1)}% confidence`;
      const severity = document.createElement('span');
      const areaPercent = (detection.mask_area_ratio * 100).toFixed(2);
      severity.textContent = `${detection.severity} · ${areaPercent}% of image`;
      severity.className = `detection-severity ${(detection.severity || '').toLowerCase()}`;
      item.append(name, confidence, severity);
      if (liveFrame) {
        const eligibility = detectionTracker.statusFor(detection);
        const confirmation = document.createElement('span');
        confirmation.className = `detection-confirmation-status${eligibility.eligible ? ' eligible' : ''}`;
        confirmation.textContent = eligibility.eligible
          ? 'Eligible for report confirmation'
          : !eligibility.confidenceEligible
            ? `Below ${Math.round(eligibility.confidenceThreshold * 100)}% confirmation threshold`
            : `Stability ${eligibility.consecutiveFrames}/${eligibility.requiredFrames}`;
        item.append(confirmation);
      }
      if (!liveFrame) {
        const reportButton = document.createElement('button');
        reportButton.type = 'button'; reportButton.className = 'button button-secondary report-detection-button';
        reportButton.textContent = 'Review report';
        reportButton.addEventListener('click', () => openReportReview(latestDetections[index], latestAnnotatedImage));
        item.append(reportButton);
      }
      detectionList.append(item);
    });
    lastRenderedDetectionSignature = signature;
  }
  setPredictionStatus(
    liveFrame ? 'Actual live segmentation masks are shown over the camera preview.' : 'Latest annotated result is shown.',
    `${result.detection_count} damage detection${result.detection_count === 1 ? '' : 's'}`,
  );
}

function openReportReview(detection, annotatedImage) {
  if (!annotatedImage?.data || !['pothole', 'crack'].includes(detection.class_name)) {
    reportStatus.textContent = 'This photo result cannot be used for a report.'; return;
  }
  stopCamera({ clearResults: false });
  updateReportStep(3);
  reportDraft = { detection, annotatedImage }; draftLocation = null; locationChoiceMade = false;
  document.querySelector('#reviewImage').src = `data:${annotatedImage.media_type || 'image/png'};base64,${annotatedImage.data}`;
  document.querySelector('#reviewCategory').textContent = detection.class_name === 'crack' ? 'Possible crack' : 'Possible pothole';
  document.querySelector('#reviewSeverity').textContent = `${detection.severity || 'Unrated'} severity estimate`;
  document.querySelector('#reviewConfidence').textContent = Number.isFinite(detection.confidence) ? `${(detection.confidence * 100).toFixed(1)}% photo match` : 'Photo match unavailable';
  document.querySelector('#reviewLocationStatus').textContent = 'No location added yet. Choose an option to continue.';
  const checkbox = document.querySelector('#confirmReviewLocation'); checkbox.checked = false; checkbox.disabled = true;
  document.querySelector('#confirmLocationRow').hidden = true;
  document.querySelector('#reviewSubmitStatus').hidden = true;
  document.querySelector('#submitReviewedReport').disabled = true;
  document.querySelector('#reportReviewDialog').showModal();
}

async function submitReviewedReport() {
  if (reportSubmissionInFlight || !reportDraft || !locationChoiceMade) return;
  const { detection, annotatedImage } = reportDraft;
  const button = document.querySelector('#submitReviewedReport'); const status = document.querySelector('#reviewSubmitStatus');
  reportSubmissionInFlight = true; button.disabled = true; button.textContent = 'Submitting…'; status.hidden = false; status.textContent = 'Adding your report to RoadGuard…';
  try {
    const payload = { damage_type: detection.class_name, confidence: detection.confidence, severity: detection.severity, annotated_image_data: annotatedImage.data, annotated_image_media_type: annotatedImage.media_type };
    if (draftLocation) { payload.latitude = draftLocation.latitude; payload.longitude = draftLocation.longitude; }
    await api.createReport(payload);
    status.textContent = 'Your report was added to RoadGuard.'; reportStatus.textContent = 'Your report was added to RoadGuard.';
    button.textContent = 'Report added';
    setTimeout(() => document.querySelector('#reportReviewDialog').close(), 1000);
  } catch (error) {
    status.textContent = error.status === 409 ? 'A similar report was just added nearby. Your report was not duplicated.' : 'We could not add the report. Please try again.';
    button.disabled = false; button.textContent = 'Try again';
  } finally { reportSubmissionInFlight = false; }
}

document.querySelector('#reviewLocate').addEventListener('click', async (event) => {
  const button = event.currentTarget; const status = document.querySelector('#reviewLocationStatus'); button.disabled = true; status.textContent = 'Requesting location permission…';
  try {
    draftLocation = await getCurrentLocation(); locationChoiceMade = false;
    const accuracyNote = Number.isFinite(draftLocation.accuracy) ? ` (approx. ±${Math.round(draftLocation.accuracy)} m)` : '';
    status.textContent = `Device location: ${draftLocation.latitude.toFixed(5)}, ${draftLocation.longitude.toFixed(5)}${accuracyNote}. Confirm below to include it.`;
    const row = document.querySelector('#confirmLocationRow'); row.hidden = false;
    const check = document.querySelector('#confirmReviewLocation'); check.disabled = false; check.checked = false;
    document.querySelector('#reviewWithoutLocation').textContent = 'Or continue without location';
  } catch (error) { draftLocation = null; status.textContent = `${error.message} You can continue without location.`; }
  finally { button.disabled = false; }
});
document.querySelector('#confirmReviewLocation').addEventListener('change', (event) => {
  locationChoiceMade = Boolean(event.target.checked && draftLocation);
  document.querySelector('#submitReviewedReport').disabled = !locationChoiceMade;
});
document.querySelector('#reviewWithoutLocation').addEventListener('click', () => {
  draftLocation = null; locationChoiceMade = true; document.querySelector('#confirmReviewLocation').checked = false;
  document.querySelector('#reviewLocationStatus').textContent = 'You chose to submit without a location.';
  document.querySelector('#submitReviewedReport').disabled = false;
});
document.querySelector('#submitReviewedReport').addEventListener('click', submitReviewedReport);
for (const id of ['closeReportReview', 'cancelReportReview']) document.querySelector(`#${id}`).addEventListener('click', () => document.querySelector('#reportReviewDialog').close());
document.querySelector('#reportReviewDialog').addEventListener('close', () => { if (reportSubmissionInFlight) return; reportDraft = null; draftLocation = null; locationChoiceMade = false; updateReportStep(2); });

async function captureBlob() {
  if (!video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, INFERENCE_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
  const width = Math.round(video.videoWidth * scale);
  const height = Math.round(video.videoHeight * scale);
  if (inferenceCanvas.width !== width || inferenceCanvas.height !== height) {
    inferenceCanvas.width = width;
    inferenceCanvas.height = height;
  }
  if (!inferenceCanvasContext) throw new Error('Could not prepare the camera frame.');
  const drawStarted = performance.now();
  inferenceCanvasContext.drawImage(video, 0, 0, width, height);
  const drawMs = performance.now() - drawStarted;
  const encodeStarted = performance.now();
  return new Promise((resolve, reject) => {
    inferenceCanvas.toBlob(
      (blob) => blob ? resolve({ blob, width, height, drawMs, jpegEncodeMs: performance.now() - encodeStarted }) : reject(new Error('Could not capture a camera frame.')),
      'image/jpeg',
      JPEG_QUALITY,
    );
  });
}

function scheduleNext(run, delayMs = TARGET_FRAME_INTERVAL_MS) {
  if (run !== runId || !activeStream) return;
  captureTimer = window.setTimeout(() => predictCurrentFrame(run), Math.max(0, delayMs));
}

async function predictCurrentFrame(run) {
  if (run !== runId || !activeStream || predictionInFlight) return;
  predictionInFlight = true;
  setPredictionStatus('Checking the latest camera frame…', 'Photo check in progress');

  let controller = null;
  const startedAt = performance.now();
  let capturedAt = '';
  try {
    const frame = await captureBlob();
    if (run !== runId || !activeStream) return;
    if (!frame) throw new Error('Camera is still starting.');
    capturedAt = new Date().toISOString();

    const formStarted = performance.now();
    const formData = new FormData();
    formData.append('image', frame.blob, 'camera-frame.jpg');
    controller = new AbortController();
    activeController = controller;
    const formMs = performance.now() - formStarted;
    const result = await api.predictImage(formData, { signal: controller.signal, includeAnnotatedImage: false });
    const completedAt = performance.now();
    if (run === runId) {
      const firstResponse = lastFrameCompletedAt === null;
      const effectiveFps = firstResponse ? undefined : 1000 / (completedAt - lastFrameCompletedAt);
      lastFrameCompletedAt = completedAt;
      lastInferenceError = false;
      inferenceModeStatus.textContent = firstResponse && completedAt - startedAt >= SLOW_FIRST_RESPONSE_MS
        ? `First response took ${(completedAt - startedAt).toFixed(0)} ms · server may have been starting or under load`
        : 'Render server connected';
      showDetections(
        result,
        {
          responseMs: completedAt - startedAt,
          inferenceFps: effectiveFps,
          frameDrawMs: frame.drawMs,
          jpegEncodeMs: frame.jpegEncodeMs,
          formMs,
          frameBytes: frame.blob.size,
        },
        capturedAt,
        true,
        run,
        { width: frame.width, height: frame.height },
        frame.blob,
      );
    }
  } catch (error) {
    if (error.name === 'AbortError' || run !== runId) return;
    if (error.status === 503) {
      lastInferenceError = true;
      inferenceModeStatus.textContent = 'Server checking is busy';
      setPredictionStatus('Photo checking is temporarily unavailable. Please try again later.', 'Photo check unavailable');
    } else if (!error.status || error.status >= 500) {
      lastInferenceError = true;
      inferenceModeStatus.textContent = 'Server connection unavailable';
      setPredictionStatus('We could not reach the photo checking service. Please try again later.', 'Photo check unavailable');
    } else {
      lastInferenceError = true;
      inferenceModeStatus.textContent = 'Server checking unavailable';
      setPredictionStatus('We could not check this photo. Try another image.', 'Photo check unavailable');
    }
  } finally {
    if (controller && activeController === controller) activeController = null;
    if (run === runId) {
      predictionInFlight = false;
      if (lastInferenceError) {
        errorRetryDelay = Math.min(Math.max(errorRetryDelay * 2, 1000), 5000);
        scheduleNext(run, errorRetryDelay);
      } else {
        const elapsed = performance.now() - startedAt;
        errorRetryDelay = 500;
        scheduleNext(run, Math.max(0, TARGET_FRAME_INTERVAL_MS - elapsed));
      }
    }
  }
}

export async function analyzeUploadedImage() {
  const file = uploadInput.files?.[0];
  if (!file) {
    uploadStatus.textContent = 'Choose a road image before analyzing it.';
    return;
  }
  if (!file.type.startsWith('image/')) {
    uploadStatus.textContent = 'Choose a supported image file.';
    return;
  }
  if (predictionInFlight) {
    uploadStatus.textContent = 'A photo is already being checked. Please wait for it to finish.';
    return;
  }

  const run = runId;
  if (captureTimer !== null) window.clearTimeout(captureTimer);
  captureTimer = null;
  predictionInFlight = true;
  uploadButton.disabled = true;
  uploadStatus.textContent = 'Checking your photo…';
  setPredictionStatus('Checking the selected photo…', 'Photo check in progress');
  const controller = new AbortController();
  activeController = controller;
  const startedAt = performance.now();
  try {
    const formData = new FormData();
    formData.append('image', file, file.name);
    const result = await api.predictImage(formData, { signal: controller.signal });
    if (run !== runId) return;
    showDetections(result, { responseMs: performance.now() - startedAt });
    uploadStatus.textContent = result.detection_count === 0
      ? 'No damage detected in this image.'
      : `Photo checked: ${result.detection_count} possible issue${result.detection_count === 1 ? '' : 's'}. Review a result only if you want to submit it.`;
  } catch (error) {
    if (error.name === 'AbortError' || run !== runId) return;
    uploadStatus.textContent = !error.status || error.status >= 500
      ? 'We could not reach the photo checking service. Please try again later.'
      : 'We could not check this photo. Try a different image.';
    setPredictionStatus(uploadStatus.textContent, 'Photo check unavailable');
  } finally {
    if (activeController === controller) activeController = null;
    if (run === runId) {
      predictionInFlight = false;
      uploadButton.disabled = false;
      if (activeStream) scheduleNext(run);
    }
  }
}

async function populateCameras(preferred = 'environment') {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const availableCameras = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'videoinput');
    if (!availableCameras.length) return;
    const current = select.value;
    select.replaceChildren();
    const rear = availableCameras.find((device) => /back|rear|environment/i.test(device.label));
    const front = availableCameras.find((device) => /front|user|facetime/i.test(device.label));
    const choices = [
      { id: rear?.deviceId || '', facing: 'environment', label: rear ? `Rear camera · ${rear.label}` : 'Rear camera' },
      { id: front?.deviceId || '', facing: 'user', label: front ? `Front camera · ${front.label}` : 'Front camera' },
    ];
    for (const camera of choices) {
      const option = document.createElement('option');
      option.value = camera.id ? `device:${camera.id}` : camera.facing;
      option.textContent = camera.label;
      option.dataset.facing = camera.facing;
      select.append(option);
    }
    const wanted = choices.find((camera) => camera.facing === preferred && camera.id);
    if (wanted) select.value = `device:${wanted.id}`;
    else if ([...select.options].some((option) => option.value === current)) select.value = current;
  } catch { /* camera labels may remain unavailable until permission is granted */ }
}

export async function startCamera() {
  message.hidden = true;
  if (!navigator.mediaDevices?.getUserMedia) {
    message.textContent = 'Camera access needs a secure connection. Open RoadGuard over HTTPS, or on this device’s localhost.';
    message.hidden = false;
    return;
  }

  stopCamera();
  lastFrameCompletedAt = null; errorRetryDelay = 500; lastInferenceError = false;
  sessionStableCount = 0; sessionSavedCount = 0; sessionDuplicateCount = 0; sessionDismissedCount = 0; updateSessionMetrics();
  confirmationStatus.textContent = 'Waiting for stable camera detections. Reports require your confirmation.';
  locationSession.start();
  inferenceModeStatus.textContent = 'Render server checking';
  const requestRun = runId;
  const selected = select.selectedOptions[0];
  const deviceId = select.value.startsWith('device:') ? select.value.slice(7) : '';
  const facingMode = selected?.dataset.facing || select.value || 'environment';
  document.querySelector('#startCamera').disabled = true;
  document.querySelector('#stopCamera').disabled = false;
  document.querySelector('#cameraStateText').textContent = 'Waiting for camera permission';
  setPredictionStatus('Allow camera access to start checking the road.', 'Camera starting');

  try {
    const videoConstraints = {
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 30, max: 30 },
    };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { ...videoConstraints, ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facingMode } }) },
        audio: false,
      });
    } catch (error) {
      if (!deviceId || !['OverconstrainedError', 'NotFoundError'].includes(error.name)) throw error;
      stream = await navigator.mediaDevices.getUserMedia({ video: { ...videoConstraints, facingMode: { ideal: facingMode } }, audio: false });
    }
    if (requestRun !== runId) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    activeStream = stream;
    video.srcObject = activeStream;
    video.hidden = false;
    placeholder.hidden = true;
    await video.play();
    if (requestRun !== runId) return;
    syncCameraAspectRatio();
    document.querySelector('#cameraOverlayTag').hidden = false;
    document.querySelector('#cameraStateText').textContent = 'Camera is on';
    document.querySelector('#cameraStateDot').classList.add('active');
    segmentationOverlay.hidden = false;
    startPreviewFps(requestRun);
    stream.getVideoTracks().forEach((track) => track.addEventListener('ended', () => {
      if (activeStream === stream && requestRun === runId) stopCamera();
    }, { once: true }));
    setPredictionStatus('Checking the road view…', 'Photo check in progress');
    await populateCameras(facingMode);
    if (requestRun !== runId) return;
    scheduleNext(requestRun);
  } catch (error) {
    if (requestRun !== runId) return;
    const reason = error.name === 'NotAllowedError' || error.name === 'SecurityError'
      ? 'Camera permission was denied. Allow camera access in your browser settings.'
      : error.name === 'NotFoundError' ? 'No camera was found on this device.'
        : error.name === 'NotReadableError' ? 'The camera is busy or could not be opened.'
          : 'The camera could not be opened. Check your browser permissions and try again.';
    message.textContent = reason;
    message.hidden = false;
    stopCamera();
  }
}

export function stopCamera({ clearResults = true } = {}) {
  clearPendingConfirmations();
  annotationJobs.clear();
  locationSession.stop();
  detectionTracker.reset({ preserveCooldowns: true });
  runId += 1;
  if (captureTimer !== null) window.clearTimeout(captureTimer);
  captureTimer = null;
  stopPreviewFps();
  clearLiveSegmentationOverlay();
  if (activeController) activeController.abort();
  activeController = null;
  predictionInFlight = false;
  if (activeStream) activeStream.getTracks().forEach((track) => track.stop());
  activeStream = null;
  video.srcObject = null;
  video.hidden = true;
  placeholder.hidden = false;
  cameraStage.style.aspectRatio = '';
  cameraStage.style.width = '';
  cameraStage.style.minHeight = '';
  cameraStage.style.marginInline = '';
  document.querySelector('#cameraOverlayTag').hidden = true;
  document.querySelector('#startCamera').disabled = false;
  document.querySelector('#stopCamera').disabled = true;
  document.querySelector('#cameraStateText').textContent = 'Camera stopped';
  document.querySelector('#cameraStateDot').classList.remove('active');
  if (uploadButton.disabled) uploadStatus.textContent = 'Photo check stopped.';
  uploadButton.disabled = false;
  if (clearResults) { clearPrediction(); updateReportStep(1); }
  lastFrameCompletedAt = null;
  currentGpsFix = null;
  inferenceModeStatus.textContent = 'Server checking paused';
  performanceStatus.textContent = 'AI timing appears after a camera frame is checked.';
  setPredictionStatus('Open the camera to check the road, or choose a photo below.', 'Camera is off');
  updateCameraResponsiveLayout();
}

window.addEventListener('pagehide', stopCamera);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && activeStream) stopCamera();
});
