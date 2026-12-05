import { API_BASE, api } from './api.js';

const map = L.map('reportMap', { zoomControl: true }).fitWorld();
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const markerLayer = L.layerGroup().addTo(map);

function validCoordinates(report) {
  return Number.isFinite(report.latitude) && Number.isFinite(report.longitude)
    && report.latitude >= -90 && report.latitude <= 90
    && report.longitude >= -180 && report.longitude <= 180;
}

function popupFor(report) {
  const wrapper = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'popup-title';
  title.textContent = `${report.damage_type} report`;
  wrapper.append(title);

  if (report.image_reference?.startsWith('/media/reports/')) {
    const image = document.createElement('img');
    image.className = 'popup-photo';
    image.src = `${API_BASE}${report.image_reference}`;
    image.alt = `Annotated ${report.damage_type.toLowerCase()} detection`;
    image.loading = 'lazy';
    wrapper.append(image);
  }

  const confidence = Number.isFinite(report.confidence) ? `${(report.confidence * 100).toFixed(1)}%` : '—';
  const lines = [
    ['Confidence', confidence],
    ['Severity', report.severity],
    ['Reported', new Date(report.created_at).toLocaleString()],
    ['Latitude', report.latitude.toFixed(6)],
    ['Longitude', report.longitude.toFixed(6)],
  ];
  for (const [label, value] of lines) {
    const line = document.createElement('div');
    line.className = 'popup-line';
    const key = document.createElement('b');
    key.textContent = `${label}: `;
    line.append(key, document.createTextNode(value || '—'));
    wrapper.append(line);
  }
  return wrapper;
}

export async function refreshMap() {
  const empty = document.querySelector('#mapEmpty');
  const error = document.querySelector('#mapError');
  error.hidden = true;
  const filters = {
    damage_type: document.querySelector('#mapDamageFilter').value,
    severity: document.querySelector('#mapSeverityFilter').value,
  };
  try {
    const reports = await api.reports(filters);
    markerLayer.clearLayers();
    const mappedReports = reports.filter(validCoordinates);
    for (const report of mappedReports) {
      const type = report.damage_type?.toLowerCase() === 'crack' ? 'crack' : 'pothole';
      const severity = (report.severity || 'minor').toLowerCase();
      const icon = L.divIcon({
        className: '',
        html: `<div class="report-marker ${type} ${severity}" title="${type} · ${severity}"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });
      L.marker([report.latitude, report.longitude], { icon }).bindPopup(popupFor(report)).addTo(markerLayer);
    }
    document.querySelector('#mapReportCount').textContent = `${mappedReports.length} mapped ${mappedReports.length === 1 ? 'report' : 'reports'}${reports.length !== mappedReports.length ? ` · ${reports.length - mappedReports.length} without GPS` : ''}`;
    empty.classList.toggle('hidden', mappedReports.length > 0);
    if (mappedReports.length === 1) map.setView([mappedReports[0].latitude, mappedReports[0].longitude], 15);
    else if (mappedReports.length > 1) map.fitBounds(L.latLngBounds(mappedReports.map((report) => [report.latitude, report.longitude])).pad(0.15), { maxZoom: 15 });
    setTimeout(() => map.invalidateSize(), 100);
  } catch (cause) {
    empty.classList.remove('hidden');
    document.querySelector('#mapReportCount').textContent = 'Map reports unavailable';
    error.textContent = `Could not load reports: ${cause.message}`;
    error.hidden = false;
  }
}
