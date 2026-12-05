import test from 'node:test';
import assert from 'node:assert/strict';
import { StableDetectionTracker } from '../js/detection-tracker.js';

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

test('a high-confidence segmented issue must remain stable across three frames', () => {
  const tracker = new StableDetectionTracker({ requiredFrames: 3 });
  assert.equal(tracker.observe([sampleDetection()]).length, 0);
  assert.equal(tracker.observe([sampleDetection({ bounding_box: { x1: 11, y1: 10, x2: 61, y2: 60 } })]).length, 0);
  const stable = tracker.observe([sampleDetection({ bounding_box: { x1: 12, y1: 10, x2: 62, y2: 60 } })]);
  assert.equal(stable.length, 1);
  assert.equal(stable[0].frames, 3);
  stable[0].reported = true;
  assert.equal(tracker.observe([sampleDetection()]).length, 0);
});

test('low-confidence or non-segmented results are not eligible for automatic reports', () => {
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
  assert.equal(tracker.tracks.length, 2);
  assert.notEqual(tracker.tracks[0].id, tracker.tracks[1].id);
});
