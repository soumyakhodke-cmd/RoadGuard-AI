import { refreshDashboard, refreshReadiness, addActivity } from './dashboard.js';
import { analyzeUploadedImage, startCamera, stopCamera } from './camera.js';
import { refreshReports, clearReportFilters } from './reports.js';
import { refreshMap } from './map.js';
import { requestLocation } from './gps.js';
import { startReportSocket } from './websocket.js';

const titles = { dashboard: 'Dashboard', camera: 'Live detection', map: 'Road damage map', reports: 'Reports' };
let mapLoaded = false;
let reportsLoaded = false;

function showSection(name) {
  if (!titles[name]) return;
  document.querySelectorAll('.page-section').forEach((section) => section.classList.toggle('active', section.id === `section-${name}`));
  document.querySelectorAll('.nav-link').forEach((link) => link.classList.toggle('active', link.dataset.section === name));
  document.querySelector('#pageTitle').textContent = titles[name];
  document.querySelector('#sidebar').classList.remove('open');
  history.replaceState(null, '', `#${name}`);
  if (name === 'dashboard') refreshDashboard();
  if (name === 'reports') { refreshReports(); reportsLoaded = true; }
  if (name === 'map') { refreshMap(); mapLoaded = true; }
  if (name !== 'camera') stopCamera();
}

for (const link of document.querySelectorAll('[data-section]')) link.addEventListener('click', () => showSection(link.dataset.section));
for (const link of document.querySelectorAll('[data-go]')) link.addEventListener('click', () => showSection(link.dataset.go));
document.querySelector('#mobileMenu').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
document.querySelector('#refreshDashboard').addEventListener('click', refreshDashboard);
document.querySelector('#refreshReports').addEventListener('click', refreshReports);
document.querySelector('#applyReportFilters').addEventListener('click', refreshReports);
document.querySelector('#clearReportFilters').addEventListener('click', clearReportFilters);
document.querySelector('#refreshMap').addEventListener('click', refreshMap);
document.querySelector('#mapDamageFilter').addEventListener('change', refreshMap);
document.querySelector('#mapSeverityFilter').addEventListener('change', refreshMap);
document.querySelector('#startCamera').addEventListener('click', startCamera);
document.querySelector('#stopCamera').addEventListener('click', stopCamera);
document.querySelector('#analyzeRoadImage').addEventListener('click', analyzeUploadedImage);
document.querySelector('#cameraSelect').addEventListener('change', () => { if (!document.querySelector('#stopCamera').disabled) startCamera(); });
document.querySelector('#requestGps').addEventListener('click', requestLocation);
window.addEventListener('hashchange', () => showSection(location.hash.slice(1) || 'dashboard'));

startReportSocket((report) => {
  addActivity(report);
  refreshDashboard();
  if (mapLoaded) refreshMap();
  if (reportsLoaded) refreshReports();
});
refreshReadiness();
refreshDashboard();
const initialSection = location.hash.slice(1);
if (initialSection && initialSection !== 'dashboard') showSection(initialSection);
