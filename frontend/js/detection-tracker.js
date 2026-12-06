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
  constructor({ requiredFrames = 3, minimumConfidence = 0.65, minimumConfidenceByClass = null, minimumBoxIoU = 0.25, allowedMisses = 0, cooldownMs = 60_000 } = {}) {
    this.requiredFrames = requiredFrames;
    this.minimumConfidenceByClass = minimumConfidenceByClass || { pothole: minimumConfidence, crack: minimumConfidence };
    this.minimumConfidence = minimumConfidence;
    this.minimumBoxIoU = minimumBoxIoU;
    this.allowedMisses = allowedMisses;
    this.cooldownMs = cooldownMs;
    this.reset();
  }

  reset({ preserveCooldowns = false } = {}) {
    const cooldowns = preserveCooldowns ? this.cooldowns : [];
    this.tracks = [];
    this.nextId = 1;
    this.cooldowns = cooldowns;
  }

  markHandled(track, now = Date.now()) {
    if (!track || track.handled) return;
    track.handled = true;
    this.cooldowns.push({
      className: track.detection.class_name,
      boundingBox: track.detection.bounding_box,
      expiresAt: now + this.cooldownMs,
    });
  }

  statusFor(detection) {
    const threshold = this.minimumConfidenceByClass[detection.class_name] ?? this.minimumConfidence;
    let matched = null;
    let bestOverlap = this.minimumBoxIoU;
    for (const track of this.tracks) {
      if (track.detection.class_name !== detection.class_name) continue;
      const overlap = boxIoU(track.detection.bounding_box, detection.bounding_box);
      if (overlap >= bestOverlap) { matched = track; bestOverlap = overlap; }
    }
    const confidenceEligible = Number.isFinite(detection.confidence) && detection.confidence >= threshold;
    const consecutiveFrames = confidenceEligible && matched ? matched.frames : 0;
    const stable = consecutiveFrames >= this.requiredFrames;
    return {
      confidenceEligible,
      stable,
      eligible: confidenceEligible && stable,
      confidenceThreshold: threshold,
      consecutiveFrames,
      requiredFrames: this.requiredFrames,
    };
  }

  observe(detections, now = Date.now()) {
    this.cooldowns = this.cooldowns.filter((item) => item.expiresAt > now);
    for (const track of this.tracks) track.missedFrames += 1;
    const used = new Set();
    for (const detection of detections) {
      const confidenceThreshold = this.minimumConfidenceByClass[detection.class_name] ?? this.minimumConfidence;
      if (!['pothole', 'crack'].includes(detection.class_name)
        || !Number.isFinite(detection.confidence)
        || detection.confidence < confidenceThreshold
        || !Array.isArray(detection.segmentation_polygon)
        || detection.segmentation_polygon.length < 3) continue;

      const coolingDown = this.cooldowns.some((item) =>
        item.className === detection.class_name
        && boxIoU(item.boundingBox, detection.bounding_box) >= this.minimumBoxIoU);
      if (coolingDown) continue;

      let best = null;
      let bestIoU = this.minimumBoxIoU;
      for (const track of this.tracks) {
        // A track's miss count is incremented at the start of this observation.
        // One count therefore represents the previous observed frame; a zero-miss
        // policy must still let the immediately following frame match it.
        if (used.has(track) || track.missedFrames > this.allowedMisses + 1 || track.detection.class_name !== detection.class_name) continue;
        const overlap = boxIoU(track.detection.bounding_box, detection.bounding_box);
        if (overlap >= bestIoU) { best = track; bestIoU = overlap; }
      }

      if (best) {
        best.frames += 1;
        best.missedFrames = 0;
        best.detection = detection;
        used.add(best);
      } else {
        const track = { id: `road-issue-${this.nextId++}`, frames: 1, missedFrames: 0, detection, handled: false };
        this.tracks.push(track);
        used.add(track);
      }
    }

    this.tracks = this.tracks.filter((track) => track.missedFrames <= this.allowedMisses);
    return this.tracks.filter((track) => track.frames >= this.requiredFrames && !track.handled);
  }
}
