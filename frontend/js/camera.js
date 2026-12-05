import { api } from './api.js';
import { getCurrentLocation } from './gps.js';

let activeStream = null;
let captureTimer = null;
let activeController = null;
let runId = 0;
let predictionInFlight = false;
let reportSubmissionInFlight = false;
let lastFrameCompletedAt = null;
let reportDraft = null;
let draftLocation = null;
let locationChoiceMade = false;

// Override before app.js loads with window.ROADGUARD_CAPTURE_INTERVAL_MS.
// A 200 ms minimum caps capture at 5 FPS; processing time is added to this interval.
const CAPTURE_INTERVAL_MS = Math.max(200, Number(window.ROADGUARD_CAPTURE_INTERVAL_MS) || 1000);

const video = document.querySelector('#cameraVideo');
const placeholder = document.querySelector('#cameraPlaceholder');
const message = document.querySelector('#cameraMessage');
const select = document.querySelector('#cameraSelect');
const annotatedFrame = document.querySelector('#annotatedFrame');
const cameraStage = document.querySelector('#cameraStage');
const predictionStatus = document.querySelector('#predictionStatus');
const detectionHeadline = document.querySelector('#detectionHeadline');
const detectionCount = document.querySelector('#detectionCount');
const detectionList = document.querySelector('#detectionList');
const reportStatus = document.querySelector('#reportStatus');
const performanceStatus = document.querySelector('#performanceStatus');
const uploadInput = document.querySelector('#roadImageUpload');
const uploadButton = document.querySelector('#analyzeRoadImage');
const uploadStatus = document.querySelector('#uploadStatus');
let selectedPreviewUrl = null;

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
  cameraStage.classList.remove('has-annotation');
}

function showDetections(result, timing = {}) {
  updateReportStep(2);
  detectionCount.textContent = String(result.detection_count);
  if (result.annotated_image?.data && result.annotated_image?.media_type) {
    annotatedFrame.src = `data:${result.annotated_image.media_type};base64,${result.annotated_image.data}`;
    annotatedFrame.hidden = false;
    cameraStage.classList.add('has-annotation');
  }

  detectionList.replaceChildren();
  if (Number.isFinite(timing.responseMs)) {
    const fps = Number.isFinite(timing.effectiveFps) ? ` · ${timing.effectiveFps.toFixed(2)} end-to-end FPS` : '';
    performanceStatus.textContent = `${timing.responseMs.toFixed(0)} ms response${fps}`;
  }
  if (result.detection_count === 0) {
    const empty = document.createElement('li');
    empty.className = 'detection-empty';
    empty.textContent = 'No damage detected in this frame.';
    detectionList.append(empty);
    setPredictionStatus('No damage detected in the latest frame.', 'No damage detected');
    return;
  }

  for (const detection of result.detections) {
    const item = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = detection.class_name;
    const confidence = document.createElement('span');
    confidence.textContent = `${(detection.confidence * 100).toFixed(1)}% confidence`;
    const severity = document.createElement('span');
    const areaPercent = (detection.mask_area_ratio * 100).toFixed(2);
    severity.textContent = `${detection.severity} · ${areaPercent}% of image`;
    severity.className = `detection-severity ${(detection.severity || '').toLowerCase()}`;
    const reportButton = document.createElement('button');
    reportButton.type = 'button';
    reportButton.className = 'button button-secondary report-detection-button';
    reportButton.textContent = 'Review report';
    reportButton.addEventListener('click', () => openReportReview(detection, result.annotated_image));
    item.append(name, confidence, severity, reportButton);
    detectionList.append(item);
  }
  setPredictionStatus('Latest annotated camera frame is shown.', `${result.detection_count} damage detection${result.detection_count === 1 ? '' : 's'}`);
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
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not prepare the camera frame.');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not capture a camera frame.')), 'image/jpeg', 0.9);
  });
}

function scheduleNext(run) {
  if (run !== runId || !activeStream) return;
  captureTimer = window.setTimeout(() => predictCurrentFrame(run), CAPTURE_INTERVAL_MS);
}

async function predictCurrentFrame(run) {
  if (run !== runId || !activeStream || predictionInFlight) return;
  predictionInFlight = true;
    setPredictionStatus('Checking the latest camera frame…', 'Photo check in progress');

  let controller = null;
  const startedAt = performance.now();
  try {
    const frame = await captureBlob();
    if (run !== runId || !activeStream) return;
    if (!frame) throw new Error('Camera is still starting.');

    const formData = new FormData();
    formData.append('image', frame, 'camera-frame.jpg');
    controller = new AbortController();
    activeController = controller;
    const result = await api.predictImage(formData, { signal: controller.signal });
    const completedAt = performance.now();
    if (run === runId) {
      const effectiveFps = lastFrameCompletedAt === null ? undefined : 1000 / (completedAt - lastFrameCompletedAt);
      lastFrameCompletedAt = completedAt;
      showDetections(result, { responseMs: completedAt - startedAt, effectiveFps });
    }
  } catch (error) {
    if (error.name === 'AbortError' || run !== runId) return;
    if (error.status === 503) {
      setPredictionStatus('Photo checking is temporarily unavailable. Please try again later.', 'Photo check unavailable');
    } else if (!error.status || error.status >= 500) {
      setPredictionStatus('We could not reach the photo checking service. Please try again later.', 'Photo check unavailable');
    } else {
      setPredictionStatus('We could not check this photo. Try another image.', 'Photo check unavailable');
    }
  } finally {
    if (controller && activeController === controller) activeController = null;
    if (run === runId) {
      predictionInFlight = false;
      scheduleNext(run);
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
  const requestRun = runId;
  const selected = select.selectedOptions[0];
  const deviceId = select.value.startsWith('device:') ? select.value.slice(7) : '';
  const facingMode = selected?.dataset.facing || select.value || 'environment';
  document.querySelector('#startCamera').disabled = true;
  document.querySelector('#stopCamera').disabled = false;
  document.querySelector('#cameraStateText').textContent = 'Waiting for camera permission';
  setPredictionStatus('Allow camera access to start checking the road.', 'Camera starting');

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facingMode } },
      audio: false,
    });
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
    document.querySelector('#cameraOverlayTag').hidden = false;
    document.querySelector('#cameraStateText').textContent = 'Camera is on';
    document.querySelector('#cameraStateDot').classList.add('active');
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
  runId += 1;
  if (captureTimer !== null) window.clearTimeout(captureTimer);
  captureTimer = null;
  if (activeController) activeController.abort();
  activeController = null;
  predictionInFlight = false;
  if (activeStream) activeStream.getTracks().forEach((track) => track.stop());
  activeStream = null;
  video.srcObject = null;
  video.hidden = true;
  placeholder.hidden = false;
  document.querySelector('#cameraOverlayTag').hidden = true;
  document.querySelector('#startCamera').disabled = false;
  document.querySelector('#stopCamera').disabled = true;
  document.querySelector('#cameraStateText').textContent = 'Camera stopped';
  document.querySelector('#cameraStateDot').classList.remove('active');
  if (uploadButton.disabled) uploadStatus.textContent = 'Photo check stopped.';
  uploadButton.disabled = false;
  if (clearResults) { clearPrediction(); updateReportStep(1); }
  lastFrameCompletedAt = null;
  performanceStatus.textContent = 'Timing details appear after a photo is checked.';
  setPredictionStatus('Open the camera to check the road, or choose a photo below.', 'Camera is off');
}

window.addEventListener('pagehide', stopCamera);
