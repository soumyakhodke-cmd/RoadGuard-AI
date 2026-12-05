import { API_BASE, api } from './api.js';

const maps = new Map();
function validCoordinates(report) {
  return Number.isFinite(report.latitude) && Number.isFinite(report.longitude)
    && report.latitude >= -90 && report.latitude <= 90 && report.longitude >= -180 && report.longitude <= 180;
}
function makeMap(elementId) {
  if (!window.L) return null;
  const element = document.getElementById(elementId); if (!element) return null;
  const map = L.map(elementId, { zoomControl: elementId !== 'dashboardMap', scrollWheelZoom: elementId !== 'dashboardMap' }).setView([20, 0], 2);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
  const layer = L.layerGroup().addTo(map); maps.set(elementId, { map, layer }); return maps.get(elementId);
}
const fullMap = makeMap('reportMap');
const previewMap = makeMap('dashboardMap');

function popupFor(report) {
  const wrapper = document.createElement('div');
  const title = document.createElement('strong'); title.textContent = `${report.damage_type || 'Road issue'} · ${report.severity || 'Unrated'}`; wrapper.append(title);
  if (report.image_reference?.startsWith('/media/reports/')) {
    const image = document.createElement('img'); image.className = 'popup-photo'; image.src = `${API_BASE}${report.image_reference}`;
    image.alt = `Annotated ${report.damage_type || 'road issue'}`; image.loading = 'lazy'; wrapper.append(image);
  }
  const date = document.createElement('div'); date.className = 'popup-line'; date.textContent = new Date(report.created_at).toLocaleString(); wrapper.append(date);
  const id = document.createElement('div'); id.className = 'popup-line'; id.textContent = `Report ${report.id.slice(0, 8).toUpperCase()}`; wrapper.append(id); return wrapper;
}
function addReports(layer, reports) {
  layer.clearLayers(); const located = reports.filter(validCoordinates);
  for (const report of located) {
    const type = report.damage_type?.toLowerCase() === 'crack' ? 'crack' : 'pothole';
    const severity = (report.severity || 'minor').toLowerCase();
    const icon = L.divIcon({ className: '', html: `<div class="report-marker ${type} ${severity}" aria-hidden="true"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] });
    L.marker([report.latitude, report.longitude], { icon }).bindPopup(popupFor(report)).addTo(layer);
  }
  return located;
}
function fitReports(map, located, preview = false) {
  if (located.length === 1) map.setView([located[0].latitude, located[0].longitude], preview ? 8 : 15);
  else if (located.length > 1) map.fitBounds(L.latLngBounds(located.map((report) => [report.latitude, report.longitude])).pad(0.15), { maxZoom: preview ? 8 : 15 });
  else map.setView([20, 0], 2);
  setTimeout(() => map.invalidateSize(), 100);
}

export async function refreshMap() {
  const empty = document.querySelector('#mapEmpty'); const error = document.querySelector('#mapError');
  if (!fullMap) { error.textContent = 'The map could not be displayed. Please check your connection and try again.'; error.hidden = false; return; }
  error.hidden = true;
  try {
    const filters = { damage_type: document.querySelector('#mapDamageFilter').value, severity: document.querySelector('#mapSeverityFilter').value };
    const reports = await api.reports(filters); const located = addReports(fullMap.layer, reports);
    document.querySelector('#mapReportCount').textContent = `${located.length} mapped ${located.length === 1 ? 'report' : 'reports'}${reports.length !== located.length ? ` · ${reports.length - located.length} without location` : ''}`;
    empty.classList.toggle('hidden', located.length > 0); fitReports(fullMap.map, located);
  } catch {
    empty.classList.remove('hidden'); document.querySelector('#mapReportCount').textContent = 'Map reports unavailable';
    error.textContent = 'We could not load map reports right now. Please try again.'; error.hidden = false;
  }
}

export async function refreshMapPreview() {
  const empty = document.querySelector('#dashboardMapEmpty'); const count = document.querySelector('#dashboardMapCount');
  if (!previewMap) { count.textContent = 'Map preview is unavailable'; return; }
  try {
    const reports = await api.reports(); const located = addReports(previewMap.layer, reports);
    count.textContent = `${located.length} located ${located.length === 1 ? 'report' : 'reports'}`;
    empty.classList.toggle('hidden', located.length > 0); fitReports(previewMap.map, located, true);
  } catch { count.textContent = 'Map reports could not be loaded'; empty.classList.remove('hidden'); }
}
