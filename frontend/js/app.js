import { refreshDashboard, refreshReadiness, addActivity } from './dashboard.js';
import { analyzeUploadedImage, startCamera, stopCamera } from './camera.js';
import { refreshReports, clearReportFilters } from './reports.js';
import { refreshMap, refreshMapPreview } from './map.js';
import { startReportSocket } from './websocket.js';

const titles = { dashboard: 'Home', camera: 'Report an issue', map: 'Explore map', reports: 'Road reports', about: 'About RoadGuard' };
let mapLoaded = false;
let reportsLoaded = false;

function showSection(name) {
  if (!titles[name]) return;
  document.querySelectorAll('.page-section').forEach((section) => section.classList.toggle('active', section.id === `section-${name}`));
  document.querySelectorAll('.nav-link').forEach((link) => {
    const active = link.dataset.section === name;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.querySelector('#pageTitle').textContent = titles[name];
  closeNavigation();
  history.replaceState(null, '', `#${name}`);
  if (name === 'dashboard') { refreshDashboard(); refreshMapPreview(); }
  if (name === 'reports') { refreshReports(); reportsLoaded = true; }
  if (name === 'map') { refreshMap(); mapLoaded = true; }
  if (name !== 'camera') stopCamera();
}

for (const link of document.querySelectorAll('[data-section]')) link.addEventListener('click', () => showSection(link.dataset.section));
for (const link of document.querySelectorAll('[data-go]')) link.addEventListener('click', () => showSection(link.dataset.go));
const sidebar = document.querySelector('#sidebar');
const mobileMenu = document.querySelector('#mobileMenu');
const navScrim = document.querySelector('#navScrim');
const compactNavigation = window.matchMedia('(max-width: 860px)');

function setNavigationOpen(isOpen) {
  const wasOpen = sidebar.classList.contains('open');
  const open = compactNavigation.matches && isOpen;
  sidebar.classList.toggle('open', open);
  sidebar.inert = compactNavigation.matches && !open;
  navScrim.hidden = !open;
  navScrim.classList.toggle('visible', open);
  document.body.classList.toggle('nav-open', open);
  mobileMenu.setAttribute('aria-expanded', String(open));
  mobileMenu.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  if (open) sidebar.querySelector('.nav-link.active')?.focus({ preventScroll: true });
  else if (wasOpen) {
    const focusTarget = compactNavigation.matches ? mobileMenu : sidebar.querySelector('.nav-link.active');
    focusTarget?.focus({ preventScroll: true });
  }
}

function closeNavigation() {
  setNavigationOpen(false);
}

mobileMenu.addEventListener('click', () => setNavigationOpen(!sidebar.classList.contains('open')));
navScrim.addEventListener('click', closeNavigation);
compactNavigation.addEventListener('change', closeNavigation);
setNavigationOpen(false);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && sidebar.classList.contains('open')) closeNavigation();
});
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
window.addEventListener('hashchange', () => showSection(location.hash.slice(1) || 'dashboard'));

function refreshAfterReport(report) {
  addActivity(report);
  refreshDashboard();
  refreshMapPreview();
  if (mapLoaded) refreshMap();
  if (reportsLoaded) refreshReports();
}

window.addEventListener('roadguard:report-saved', (event) => refreshAfterReport(event.detail));
startReportSocket(refreshAfterReport);
refreshReadiness();
refreshDashboard();
const initialSection = location.hash.slice(1);
if (initialSection && initialSection !== 'dashboard') showSection(initialSection);
