const CLASS_STYLES = {
  pothole: { fill: 'rgba(255, 119, 96, 0.28)', stroke: '#ff7760' },
  crack: { fill: 'rgba(70, 211, 215, 0.30)', stroke: '#46d3d7' },
};

export function scaleSegmentationPolygon(polygon, sourceWidth, sourceHeight, displayWidth, displayHeight) {
  if (!Array.isArray(polygon) || sourceWidth <= 0 || sourceHeight <= 0 || displayWidth <= 0 || displayHeight <= 0) return [];
  const scaleX = displayWidth / sourceWidth;
  const scaleY = displayHeight / sourceHeight;
  return polygon
    .filter((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))
    .map(([x, y]) => [x * scaleX, y * scaleY]);
}

/** Draw only polygons and labels returned by the live model response. */
export function drawSegmentationOverlay(canvas, detections, sourceWidth, sourceHeight) {
  const wasHidden = canvas.hidden;
  // A display:none canvas measures as 0 × 0, so reveal it before reading its
  // bounds. Callers clear/hide it again when the response has no valid masks.
  canvas.hidden = false;
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) {
    canvas.hidden = wasHidden;
    return 0;
  }
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(bounds.width * ratio);
  const height = Math.round(bounds.height * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext('2d');
  if (!context) return 0;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);

  const rendered = drawSegmentationPolygons(context, detections, sourceWidth, sourceHeight, bounds.width, bounds.height);
  return rendered;
}

/** Draw model-returned polygons into an already sized canvas context. */
export function drawSegmentationPolygons(context, detections, sourceWidth, sourceHeight, displayWidth, displayHeight) {
  let rendered = 0;
  for (const detection of detections) {
    const style = CLASS_STYLES[detection.class_name];
    const polygon = scaleSegmentationPolygon(
      detection.segmentation_polygon,
      sourceWidth,
      sourceHeight,
      displayWidth,
      displayHeight,
    );
    if (!style || polygon.length < 3) continue;
    context.beginPath();
    context.moveTo(polygon[0][0], polygon[0][1]);
    for (const [x, y] of polygon.slice(1)) context.lineTo(x, y);
    context.closePath();
    context.fillStyle = style.fill;
    context.strokeStyle = style.stroke;
    context.lineWidth = 2.5;
    context.fill();
    context.stroke();

    const label = `${detection.class_name} ${(detection.confidence * 100).toFixed(0)}%`;
    context.font = '600 12px system-ui, sans-serif';
    const labelWidth = context.measureText(label).width + 12;
    const labelX = Math.min(Math.max(0, polygon[0][0]), Math.max(0, displayWidth - labelWidth));
    const labelY = Math.max(19, polygon[0][1]);
    context.fillStyle = style.stroke;
    context.fillRect(labelX, labelY - 18, labelWidth, 20);
    context.fillStyle = '#07101c';
    context.fillText(label, labelX + 6, labelY - 4);
    rendered += 1;
  }
  return rendered;
}

export function clearSegmentationOverlay(canvas) {
  const context = canvas.getContext('2d');
  context?.clearRect(0, 0, canvas.width, canvas.height);
}
