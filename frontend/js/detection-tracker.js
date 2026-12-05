function boxIoU(first, second) {
  const left = Math.max(first.x1, second.x1);
  const top = Math.max(first.y1, second.y1);
  const right = Math.min(first.x2, second.x2);
  const bottom = Math.min(first.y2, second.y2);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const areaA = Math.max(0, first.x2 - first.x1) * Math.max(0, first.y2 - first.y1);
  const areaB = Math.max(0, second.x2 - second.x1) * Math.max(0, second.y2 - second.y1);
  const union = areaA + areaB - intersection;
  return union > 0 ? intersection / union : 0;
}

/** Tracks actual segmentation results across successive processed frames. */
export class StableDetectionTracker {
  constructor({ requiredFrames = 3, minimumConfidence = 0.65, minimumBoxIoU = 0.25, allowedMisses = 1 } = {}) {
    this.requiredFrames = requiredFrames;
    this.minimumConfidence = minimumConfidence;
    this.minimumBoxIoU = minimumBoxIoU;
    this.allowedMisses = allowedMisses;
    this.reset();
  }

  reset() {
    this.tracks = [];
    this.nextId = 1;
  }

  observe(detections) {
    for (const track of this.tracks) track.missedFrames += 1;
    const used = new Set();
    for (const detection of detections) {
      if (!['pothole', 'crack'].includes(detection.class_name)
        || detection.confidence < this.minimumConfidence
        || !Array.isArray(detection.segmentation_polygon)
        || detection.segmentation_polygon.length < 3) continue;

      let best = null;
      let bestIoU = this.minimumBoxIoU;
      for (const track of this.tracks) {
        if (used.has(track) || track.missedFrames > this.allowedMisses || track.detection.class_name !== detection.class_name) continue;
        const overlap = boxIoU(track.detection.bounding_box, detection.bounding_box);
        if (overlap >= bestIoU) { best = track; bestIoU = overlap; }
      }

      if (best) {
        best.frames += 1;
        best.missedFrames = 0;
        best.detection = detection;
        used.add(best);
      } else {
        const track = { id: `road-issue-${this.nextId++}`, frames: 1, missedFrames: 0, detection, reported: false, pending: false };
        this.tracks.push(track);
        used.add(track);
      }
    }

    this.tracks = this.tracks.filter((track) => track.missedFrames <= this.allowedMisses);
    return this.tracks.filter((track) => track.frames >= this.requiredFrames && !track.reported);
  }
}
