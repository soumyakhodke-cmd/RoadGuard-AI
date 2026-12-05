import { api } from './api.js';

const statElements = [...document.querySelectorAll('[data-stat]')];
const recentRows = document.querySelector('#recentRows');

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown time' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
function reportRow(report) {
  const row = document.createElement('tr');
  const category = report.damage_type?.toLowerCase() === 'crack' ? 'Crack' : 'Pothole';
  const fields = [
    ['id', report.id.slice(0, 8).toUpperCase(), 'report-id'],
    ['category', category, 'damage-label'],
    ['severity', report.severity || '—', 'severity-chip'],
    ['time', formatDate(report.created_at), ''],
  ];
  const labels = { id: 'Report', category: 'Category', severity: 'Severity', time: 'Reported' };
  for (const [type, text, className] of fields) {
    const cell = document.createElement('td');
    cell.dataset.label = labels[type];
    if (type === 'category') {
      const dot = document.createElement('i'); dot.className = `damage-icon ${category.toLowerCase()}`;
      cell.append(dot, document.createTextNode(text));
    } else if (type === 'severity') {
      const dot = document.createElement('i'); dot.className = `severity-dot ${(text || '').toLowerCase()}`;
      cell.append(dot, document.createTextNode(text));
    } else { cell.textContent = text; if (className) cell.className = className; }
    row.append(cell);
  }
  return row;
}

export async function refreshDashboard() {
  const error = document.querySelector('#dashboardError');
  error.hidden = true;
  recentRows.innerHTML = '<tr><td colspan="4" class="table-state">Loading reports…</td></tr>';
  try {
    const [stats, recent] = await Promise.all([api.stats(), api.recent(8)]);
    for (const element of statElements) {
      const value = stats[element.dataset.stat];
      element.textContent = Number.isFinite(value) ? value.toLocaleString() : '—';
    }
    const total = Math.max(stats.total_reports || 0, 1);
    for (const key of ['minor', 'moderate', 'severe']) {
      const count = stats[`${key}_count`] || 0;
      document.querySelector(`#${key}Bar`).style.width = `${Math.min(100, count / total * 100)}%`;
    }
    if (!recent.length) recentRows.innerHTML = '<tr><td colspan="4" class="table-state">No reports have been recorded yet.</td></tr>';
    else recentRows.replaceChildren(...recent.map(reportRow));
  } catch (cause) {
    recentRows.innerHTML = '<tr><td colspan="4" class="table-state">Reports could not be loaded.</td></tr>';
    error.textContent = `Dashboard data is unavailable: ${cause.message}`;
    error.hidden = false;
  }
}

export async function refreshReadiness() {
  const apiPill = document.querySelector('#backendPill');
  const apiDetail = document.querySelector('#backendReadiness');
  try {
    const health = await api.health();
    apiDetail.textContent = `${health.application} responded successfully.`;
    apiPill.textContent = 'Online'; apiPill.className = 'status-pill';
  } catch (cause) {
    apiDetail.textContent = cause.message;
    apiPill.textContent = 'Offline'; apiPill.className = 'status-pill status-muted';
  }
  try {
    const model = await api.modelStatus();
    const label = model.available ? 'Model ready' : model.integrated ? 'Model unavailable' : 'Model Not Integrated';
    document.querySelector('#modelReadiness').textContent = model.message;
    document.querySelector('#modelPill').textContent = label;
    document.querySelector('#modelPill').className = `status-pill ${model.available ? '' : 'status-muted'}`;
    document.querySelector('#cameraModelStatus').textContent = label;
    document.querySelector('#modelStatePill').textContent = model.available ? 'Ready' : 'Unavailable';
    document.querySelector('#modelStatePill').className = `status-pill ${model.available ? '' : 'status-muted'}`;
  } catch (cause) {
    document.querySelector('#modelReadiness').textContent = `Status unavailable: ${cause.message}`;
  }
}

export function addActivity(report) {
  const feed = document.querySelector('#activityFeed');
  const empty = feed.querySelector('.activity-empty'); if (empty) empty.remove();
  const item = document.createElement('div'); item.className = 'activity-item';
  const dot = document.createElement('i');
  const content = document.createElement('div');
  const title = document.createElement('strong'); title.textContent = `${report.damage_type} report received`;
  const details = document.createElement('small'); details.textContent = `${report.severity} · ${report.id.slice(0, 8).toUpperCase()}`;
  const time = document.createElement('time'); time.textContent = 'Now';
  content.append(title, details); item.append(dot, content, time); feed.prepend(item);
  while (feed.children.length > 4) feed.lastElementChild.remove();
}
