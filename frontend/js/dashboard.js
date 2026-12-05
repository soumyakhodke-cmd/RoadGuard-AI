import { API_BASE, api } from './api.js';

const statElements = [...document.querySelectorAll('[data-stat]')];
const recentRows = document.querySelector('#recentRows');
const dateText = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

function recentCard(report) {
  const card = document.createElement('article'); card.className = 'recent-issue-card';
  if (report.image_reference?.startsWith('/media/reports/')) {
    const image = document.createElement('img'); image.className = 'report-photo'; image.src = `${API_BASE}${report.image_reference}`;
    image.alt = `Annotated ${report.damage_type || 'road issue'}`; image.loading = 'lazy'; card.append(image);
  } else {
    const empty = document.createElement('div'); empty.className = 'report-photo report-photo-empty'; empty.textContent = 'No photo saved'; card.append(empty);
  }
  const body = document.createElement('div'); body.className = 'recent-issue-body';
  const title = document.createElement('h3'); title.textContent = report.damage_type === 'Crack' ? 'Crack' : 'Pothole';
  const severity = document.createElement('span'); severity.className = `severity-chip ${(report.severity || '').toLowerCase()}`; severity.textContent = `${report.severity || 'Unrated'} severity estimate`;
  const time = document.createElement('time'); time.dateTime = report.created_at || ''; time.textContent = dateText(report.created_at);
  const location = document.createElement('small'); location.textContent = report.latitude != null && report.longitude != null ? 'Location shared' : 'No location shared';
  const id = document.createElement('small'); id.textContent = `Report ${report.id.slice(0, 8).toUpperCase()}`;
  body.append(title, severity, time, location, id); card.append(body); return card;
}

export async function refreshDashboard() {
  const error = document.querySelector('#dashboardError'); error.hidden = true;
  recentRows.replaceChildren(Object.assign(document.createElement('div'), { className: 'content-state', textContent: 'Loading recent reports…' }));
  try {
    const [stats, recent] = await Promise.all([api.stats(), api.recent(8)]);
    for (const element of statElements) {
      const value = stats[element.dataset.stat]; element.textContent = Number.isFinite(value) ? value.toLocaleString() : '—';
    }
    const total = Math.max(stats.total_reports || 0, 1);
    for (const key of ['minor', 'moderate', 'severe']) {
      const bar = document.querySelector(`#${key}Bar`); if (bar) bar.style.width = `${Math.min(100, (stats[`${key}_count`] || 0) / total * 100)}%`;
    }
    if (!recent.length) recentRows.innerHTML = '<div class="content-state">No road reports have been added yet.</div>';
    else recentRows.replaceChildren(...recent.map(recentCard));
  } catch {
    recentRows.innerHTML = '<div class="content-state">Road reports could not be loaded right now.</div>';
    error.textContent = 'We could not load the road safety overview. Please try again.'; error.hidden = false;
  }
}

export async function refreshReadiness() {
  const apiPill = document.querySelector('#backendPill');
  const apiDetail = document.querySelector('#backendReadiness');
  try {
    const health = await api.health(); apiDetail.textContent = `${health.application} responded successfully.`;
    apiPill.textContent = 'Online'; apiPill.className = 'status-pill';
  } catch {
    apiDetail.textContent = 'The application health check could not be reached.';
    apiPill.textContent = 'Offline'; apiPill.className = 'status-pill status-muted';
  }
  try {
    const model = await api.modelStatus();
    const label = model.available ? 'Ready' : model.integrated ? 'Unavailable' : 'Not integrated';
    document.querySelector('#modelReadiness').textContent = model.message;
    document.querySelector('#modelPill').textContent = label;
    document.querySelector('#modelPill').className = `status-pill ${model.available ? '' : 'status-muted'}`;
    document.querySelector('#cameraModelStatus').textContent = label;
    const cameraPill = document.querySelector('#modelStatePill');
    if (cameraPill) { cameraPill.textContent = model.available ? 'Photo checks ready' : 'Photo checks unavailable'; cameraPill.className = `status-pill ${model.available ? '' : 'status-muted'}`; }
  } catch {
    document.querySelector('#modelReadiness').textContent = 'Photo analysis status could not be reached.';
  }
}

export function addActivity(report) {
  const feed = document.querySelector('#activityFeed');
  if ([...feed.children].some((item) => item.dataset.reportId === report.id)) return;
  const empty = feed.querySelector('.activity-empty'); if (empty) empty.remove();
  const item = document.createElement('div'); item.className = 'activity-item';
  item.dataset.reportId = report.id;
  const dot = document.createElement('i'); const content = document.createElement('div');
  const title = document.createElement('strong'); title.textContent = `${report.damage_type} report added`;
  const details = document.createElement('small'); details.textContent = `${report.severity} · Report ${report.id.slice(0, 8).toUpperCase()}`;
  const time = document.createElement('time'); time.textContent = 'Just now';
  content.append(title, details); item.append(dot, content, time); feed.prepend(item);
  while (feed.children.length > 4) feed.lastElementChild.remove();
}
