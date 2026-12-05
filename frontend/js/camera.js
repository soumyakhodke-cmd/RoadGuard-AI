import { API_BASE, api } from './api.js';
import { getCurrentLocation } from './gps.js';

let activeStream = null;
let captureTimer = null;
let activeController = null;
let runId = 0;
let predictionInFlight = false;
let reportSubmissionInFlight = false;
let lastFrameCompletedAt = null;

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

function setPredictionStatus(text, headline = 'Live prediction') {
  predictionStatus.textContent = text;
  detectionHeadline.textContent = headline;
}

function clearPrediction() {
  detectionCount.textContent = '0';
  detectionList.replaceChildren();
  const empty = document.createElement('li');
  empty.className = 'detection-empty';
  empty.textContent = 'No prediction yet.';
  detectionList.append(empty);
  annotatedFrame.hidden = true;
  annotatedFrame.removeAttribute('src');
  cameraStage.classList.remove('has-annotation');
}

function showDetections(result, timing = {}) {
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
    reportButton.textContent = 'Submit report';
    reportButton.addEventListener('click', () => submitDetectionReport(detection, result.annotated_image, reportButton));
    item.append(name, confidence, severity, reportButton);
    detectionList.append(item);
  }
  setPredictionStatus('Latest annotated camera frame is shown.', `${result.detection_count} damage detection${result.detection_count === 1 ? '' : 's'}`);
}

async function submitDetectionReport(detection, annotatedImage, button) {
  if (reportSubmissionInFlight) {
    reportStatus.textContent = 'A report is already being submitted. Please wait.';
    return;
  }
  if (!annotatedImage?.data || !['pothole', 'crack'].includes(detection.class_name)) {
    reportStatus.textContent = 'This detection has no valid annotated image and was not submitted.';
    return;
  }

  reportSubmissionInFlight = true;
  const reportRun = runId;
  button.disabled = true;
  button.textContent = 'Getting GPS…';
  reportStatus.textContent = 'Requesting a fresh device location before report submission…';
  try {
    const location = await getCurrentLocation();
    if (reportRun !== runId) return;
    button.textContent = 'Saving…';
    const report = await api.createReport({
      damage_type: detection.class_name,
      confidence: detection.confidence,
      severity: detection.severity,
      latitude: location.latitude,
      longitude: location.longitude,
      annotated_image_data: annotatedImage.data,
      annotated_image_media_type: annotatedImage.media_type,
    });
    reportStatus.textContent = `Report ${report.id.slice(0, 8)} saved with the current GPS fix.`;
    button.textContent = 'Report saved';
  } catch (error) {
    if (error.status === 409 && error.payload?.existing_report_id) {
      reportStatus.textContent = `Duplicate detected. Existing report: ${error.payload.existing_report_id}.`;
    } else if (error.status === 503) {
      reportStatus.textContent = 'The backend could not save the report. Check that the API is available.';
    } else {
      reportStatus.textContent = `Report was not saved: ${error.message}`;
    }
    button.disabled = false;
    button.textContent = 'Retry report';
  } finally {
    reportSubmissionInFlight = false;
  }
}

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
  setPredictionStatus('Capturing a frame and waiting for the model…', 'Prediction in progress');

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
      setPredictionStatus('Prediction service or model is unavailable. Check backend model status.', 'Model unavailable');
    } else if (!error.status || error.status >= 500) {
      setPredictionStatus(`Backend unavailable. Start FastAPI at ${API_BASE}.`, 'Backend unavailable');
    } else {
      setPredictionStatus(`Prediction failed: ${error.message}`, 'Prediction error');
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
    uploadStatus.textContent = 'A prediction is already running. Wait for it to finish, or stop live camera first.';
    return;
  }

  const run = runId;
  if (captureTimer !== null) window.clearTimeout(captureTimer);
  captureTimer = null;
  predictionInFlight = true;
  uploadButton.disabled = true;
  uploadStatus.textContent = 'Prediction in progress…';
  setPredictionStatus('Analyzing the selected image…', 'Prediction in progress');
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
      : `Image analyzed: ${result.detection_count} detection${result.detection_count === 1 ? '' : 's'}. Select Submit report only when you want to save one.`;
  } catch (error) {
    if (error.name === 'AbortError' || run !== runId) return;
    uploadStatus.textContent = !error.status || error.status >= 500
      ? `Prediction service unavailable. Start FastAPI at ${API_BASE}.`
      : `Image analysis failed: ${error.message}`;
    setPredictionStatus(uploadStatus.textContent, 'Prediction error');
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
    message.textContent = 'Camera access is unavailable. Use localhost or HTTPS in a supported browser.';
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
  setPredictionStatus('Allow camera access to begin live inference.', 'Camera starting');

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
    document.querySelector('#cameraStateText').textContent = 'Camera and AI detection active';
    document.querySelector('#cameraStateDot').classList.add('active');
    setPredictionStatus('Prediction in progress will appear after the first frame is analyzed.', 'Camera active');
    await populateCameras(facingMode);
    if (requestRun !== runId) return;
    scheduleNext(requestRun);
  } catch (error) {
    if (requestRun !== runId) return;
    const reason = error.name === 'NotAllowedError' || error.name === 'SecurityError'
      ? 'Camera permission was denied. Allow camera access in your browser settings.'
      : error.name === 'NotFoundError' ? 'No camera was found on this device.'
        : error.name === 'NotReadableError' ? 'The camera is busy or could not be opened.'
          : `Camera could not be started: ${error.message}`;
    message.textContent = reason;
    message.hidden = false;
    stopCamera();
  }
}

export function stopCamera() {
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
  if (uploadButton.disabled) uploadStatus.textContent = 'Image analysis canceled because the detection section was stopped or closed.';
  uploadButton.disabled = false;
  clearPrediction();
  lastFrameCompletedAt = null;
  performanceStatus.textContent = 'Response time and measured FPS will appear after inference.';
  setPredictionStatus('Start the camera to analyze a frame.', 'Camera stopped');
}

window.addEventListener('pagehide', stopCamera);
