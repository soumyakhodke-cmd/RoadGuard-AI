import { API_BASE, api, dateFilterValue } from './api.js';

const rows = document.querySelector('#reportRows');
const errorBox = document.querySelector('#reportsError');
const countLabel = document.querySelector('#reportCount');
const timestamp = (value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'Time unavailable' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date); };

function renderReport(report) {
  const card = document.createElement('article'); card.className = 'report-card';
  if (report.image_reference?.startsWith('/media/reports/')) {
    const image = document.createElement('img'); image.className = 'report-card-image'; image.src = `${API_BASE}${report.image_reference}`;
    image.alt = `Annotated ${report.damage_type || 'road issue'}`; image.loading = 'lazy'; card.append(image);
  } else {
    const image = document.createElement('div'); image.className = 'report-card-image report-card-no-image'; image.textContent = 'No photo saved'; card.append(image);
  }
  const body = document.createElement('div'); body.className = 'report-card-body';
  const heading = document.createElement('div'); heading.className = 'report-card-heading';
  const title = document.createElement('h2'); title.textContent = report.damage_type || 'Road issue';
  const severity = document.createElement('span'); severity.className = `severity-chip ${(report.severity || '').toLowerCase()}`; severity.textContent = report.severity || 'Unrated';
  heading.append(title, severity);
  const meta = document.createElement('div'); meta.className = 'report-card-meta';
  const reported = document.createElement('time'); reported.dateTime = report.created_at || ''; reported.textContent = timestamp(report.created_at);
  const location = document.createElement('span'); location.textContent = report.latitude != null && report.longitude != null ? 'Location shared' : 'No location shared';
  const status = document.createElement('span'); status.textContent = `RoadGuard status: ${report.status || 'Unknown'}`;
  const confidence = document.createElement('span'); confidence.textContent = Number.isFinite(report.confidence) ? `${(report.confidence * 100).toFixed(1)}% photo match` : 'Photo match unavailable';
  const id = document.createElement('small'); id.textContent = `Report ${report.id.slice(0, 8).toUpperCase()}`;
  meta.append(reported, location, status, confidence, id); body.append(heading, meta); card.append(body); return card;
}

export async function refreshReports() {
  errorBox.hidden = true; rows.innerHTML = '<div class="content-state">Loading community reports…</div>'; countLabel.textContent = 'Loading reports…';
  const params = {
    damage_type: document.querySelector('#reportDamageFilter').value,
    severity: document.querySelector('#reportSeverityFilter').value,
    status: document.querySelector('#reportStatusFilter').value.trim(),
    start_date: dateFilterValue(document.querySelector('#reportStartDate').value),
    end_date: dateFilterValue(document.querySelector('#reportEndDate').value, true),
  };
  try {
    const reports = await api.reports(params);
    if (!reports.length) rows.innerHTML = '<div class="content-state">No community reports match these filters.</div>';
    else rows.replaceChildren(...reports.map(renderReport));
    countLabel.textContent = `${reports.length} ${reports.length === 1 ? 'report' : 'reports'}`;
  } catch {
    rows.innerHTML = '<div class="content-state">Community reports could not be loaded right now.</div>';
    countLabel.textContent = 'Report list unavailable'; errorBox.textContent = 'We could not load the reports. Please try again.'; errorBox.hidden = false;
  }
}

export function clearReportFilters() {
  document.querySelector('#reportDamageFilter').value = ''; document.querySelector('#reportSeverityFilter').value = '';
  document.querySelector('#reportStatusFilter').value = ''; document.querySelector('#reportStartDate').value = ''; document.querySelector('#reportEndDate').value = '';
  return refreshReports();
}
