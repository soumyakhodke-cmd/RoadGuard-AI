import test from 'node:test';
import assert from 'node:assert/strict';
import { StableDetectionTracker } from '../js/detection-tracker.js';
import { drawSegmentationOverlay, drawSegmentationPolygons, scaleSegmentationPolygon } from '../js/segmentation-overlay.js';

// This test data exercises the tracker only; it is not a model prediction.
function sampleDetection(overrides = {}) {
  return {
    class_name: 'pothole',
    confidence: 0.8,
    bounding_box: { x1: 10, y1: 10, x2: 60, y2: 60 },
    segmentation_polygon: [[12, 12], [55, 12], [55, 55], [12, 55]],
    ...overrides,
  };
}

function crackDetection(overrides = {}) {
  return sampleDetection({ class_name: 'crack', ...overrides });
}

test('a high-confidence segmented issue must remain stable across three frames', () => {
  const tracker = new StableDetectionTracker({ requiredFrames: 3 });
  assert.equal(tracker.observe([sampleDetection()]).length, 0);
  assert.equal(tracker.observe([sampleDetection({ bounding_box: { x1: 11, y1: 10, x2: 61, y2: 60 } })]).length, 0);
  const stable = tracker.observe([sampleDetection({ bounding_box: { x1: 12, y1: 10, x2: 62, y2: 60 } })]);
  assert.equal(stable.length, 1);
  assert.equal(stable[0].frames, 3);
  tracker.markHandled(stable[0]);
  assert.equal(tracker.observe([sampleDetection()]).length, 0);
});

test('a 50% crack becomes confirmation eligible after three consecutive matching frames', () => {
  const tracker = new StableDetectionTracker({
    requiredFrames: 3,
    minimumConfidenceByClass: { pothole: 0.65, crack: 0.45 },
  });
  const crack = crackDetection({ confidence: 0.5 });
  assert.equal(tracker.observe([crack]).length, 0);
  assert.equal(tracker.statusFor(crack).eligible, false);
  assert.equal(tracker.observe([crackDetection({ confidence: 0.5 })]).length, 0);
  const stable = tracker.observe([crackDetection({ confidence: 0.5 })]);
  assert.equal(stable.length, 1);
  assert.equal(stable[0].frames, 3);
  assert.equal(tracker.statusFor(stable[0].detection).eligible, true);
});

test('cracks below 45% do not start a confirmation track', () => {
  const tracker = new StableDetectionTracker({ minimumConfidenceByClass: { pothole: 0.65, crack: 0.45 } });
  const crack = crackDetection({ confidence: 0.449 });
  assert.equal(tracker.observe([crack]).length, 0);
  assert.equal(tracker.statusFor(crack).confidenceEligible, false);
  assert.equal(tracker.tracks.length, 0);
});

test('pothole confirmation retains its separate 65% threshold', () => {
  const tracker = new StableDetectionTracker({ minimumConfidenceByClass: { pothole: 0.65, crack: 0.45 } });
  const atSixty = sampleDetection({ confidence: 0.6 });
  assert.equal(tracker.observe([atSixty]).length, 0);
  assert.equal(tracker.statusFor(atSixty).confidenceEligible, false);
  const atSeventy = sampleDetection({ confidence: 0.7 });
  tracker.observe([atSeventy]);
  tracker.observe([atSeventy]);
  assert.equal(tracker.observe([atSeventy]).length, 1);
});

test('mixed pothole and crack detections build independent stable tracks', () => {
  const tracker = new StableDetectionTracker({ minimumConfidenceByClass: { pothole: 0.65, crack: 0.45 } });
  const pothole = sampleDetection({ confidence: 0.7 });
  const crack = crackDetection({ confidence: 0.5, bounding_box: { x1: 120, y1: 10, x2: 170, y2: 60 } });
  tracker.observe([pothole, crack]);
  tracker.observe([pothole, crack]);
  const stable = tracker.observe([pothole, crack]);
  assert.deepEqual(stable.map((track) => track.detection.class_name).sort(), ['crack', 'pothole']);
});

test('dismissing a crack suppresses the same overlapping issue during cooldown', () => {
  const tracker = new StableDetectionTracker({ requiredFrames: 1, cooldownMs: 1000, minimumConfidenceByClass: { pothole: 0.65, crack: 0.45 } });
  const track = tracker.observe([crackDetection({ confidence: 0.5 })], 10)[0];
  tracker.markHandled(track, 10);
  assert.equal(tracker.observe([crackDetection({ confidence: 0.5 })], 500).length, 0);
  assert.equal(tracker.observe([crackDetection({ confidence: 0.5 })], 1011).length, 1);
});

test('low-confidence or non-segmented results are not eligible for confirmation', () => {
  const tracker = new StableDetectionTracker({ requiredFrames: 1 });
  assert.equal(tracker.observe([sampleDetection({ confidence: 0.4 })]).length, 0);
  assert.equal(tracker.observe([sampleDetection({ segmentation_polygon: [] })]).length, 0);
});

test('a separated issue does not inherit another issue track', () => {
  const tracker = new StableDetectionTracker({ requiredFrames: 2 });
  tracker.observe([sampleDetection()]);
  const separate = sampleDetection({ bounding_box: { x1: 150, y1: 10, x2: 200, y2: 60 } });
  const tracks = tracker.observe([separate]);
  assert.equal(tracks.length, 0);
  assert.equal(tracker.tracks.length, 1);
  assert.equal(tracker.tracks[0].id, 'road-issue-2');
});

test('dismissed issues stay suppressed during the configured cooldown', () => {
  const tracker = new StableDetectionTracker({ requiredFrames: 1, cooldownMs: 1000 });
  const detection = sampleDetection();
  const first = tracker.observe([detection], 10)[0];
  tracker.markHandled(first, 10);
  assert.equal(tracker.observe([detection], 500).length, 0);
  assert.equal(tracker.observe([detection], 1011).length, 1);
});

test('segmentation polygon coordinates scale with the displayed video frame', () => {
  assert.deepEqual(
    scaleSegmentationPolygon([[10, 20], [50, 20], [50, 60]], 100, 100, 200, 100),
    [[20, 20], [100, 20], [100, 60]],
  );
});

test('overlay draws each actual class polygon and label', () => {
  const calls = { fill: 0, stroke: 0, text: 0 };
  const assignedStyles = [];
  const context = {
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() { calls.fill += 1; }, stroke() { calls.stroke += 1; }, fillRect() {},
    fillText() { calls.text += 1; }, measureText(text) { return { width: text.length * 6 }; },
    set fillStyle(value) { assignedStyles.push(value); },
    set strokeStyle(value) { assignedStyles.push(value); },
  };
  const canvas = { width: 0, height: 0, getBoundingClientRect: () => ({ width: 200, height: 100 }), getContext: () => context };
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  try {
    const count = drawSegmentationOverlay(canvas, [
      sampleDetection(),
      sampleDetection({ class_name: 'crack', segmentation_polygon: [[100, 10], [150, 10], [150, 40]] }),
    ], 200, 100);
    assert.equal(count, 2);
    assert.deepEqual(calls, { fill: 2, stroke: 2, text: 2 });
    assert.ok(assignedStyles.includes('rgba(255, 119, 96, 0.28)'));
    assert.ok(assignedStyles.includes('rgba(70, 211, 215, 0.30)'));
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('overlay reveals a hidden canvas before measuring its display bounds', () => {
  const context = {
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    fill() {}, stroke() {}, fillRect() {}, fillText() {}, measureText() { return { width: 30 }; },
  };
  const canvas = {
    hidden: true,
    width: 0,
    height: 0,
    getBoundingClientRect() { return this.hidden ? { width: 0, height: 0 } : { width: 320, height: 240 }; },
    getContext: () => context,
  };
  const oldWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };
  try {
    assert.equal(drawSegmentationOverlay(canvas, [sampleDetection()], 640, 480), 1);
    assert.equal(canvas.hidden, false);
  } finally {
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  }
});

test('report snapshot renderer draws the returned polygon into captured frame dimensions', () => {
  const calls = { fill: 0, stroke: 0, vertices: 0 };
  const context = {
    beginPath() {}, moveTo() { calls.vertices += 1; }, lineTo() { calls.vertices += 1; }, closePath() {},
    fill() { calls.fill += 1; }, stroke() { calls.stroke += 1; }, fillRect() {}, fillText() {},
    measureText() { return { width: 30 }; },
  };
  const count = drawSegmentationPolygons(context, [sampleDetection()], 640, 480, 640, 480);
  assert.equal(count, 1);
  assert.deepEqual(calls, { fill: 1, stroke: 1, vertices: 4 });
});
