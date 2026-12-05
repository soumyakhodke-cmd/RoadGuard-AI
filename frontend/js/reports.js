import { API_BASE, api, dateFilterValue } from './api.js';

const rows = document.querySelector('#reportRows');
const errorBox = document.querySelector('#reportsError');
const countLabel = document.querySelector('#reportCount');
const timestamp = (value) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date); };

function makeCell(text, className = '', label = '') {
  const cell = document.createElement('td');
  cell.textContent = text;
  if (className) cell.className = className;
  if (label) cell.dataset.label = label;
  return cell;
}
function renderReport(report) {
  const row = document.createElement('tr');
  const imageCell = document.createElement('td');
  imageCell.dataset.label = 'Image';
  if (typeof report.image_reference === 'string' && report.image_reference.startsWith('/media/reports/')) {
    const image = document.createElement('img');
    image.className = 'report-image-thumb';
    image.src = `${API_BASE}${report.image_reference}`;
    image.alt = `Annotated ${report.damage_type || 'road damage'} report image`;
    image.loading = 'lazy';
    image.decoding = 'async';
    imageCell.append(image);
  } else {
    imageCell.textContent = 'No image';
    imageCell.className = 'report-image-empty';
  }
  row.append(imageCell);
  row.append(makeCell(report.id, 'report-id', 'Report ID'), makeCell(report.damage_type || '—', '', 'Category'));
  row.append(makeCell(Number.isFinite(report.confidence) ? `${(report.confidence * 100).toFixed(1)}%` : '—', '', 'Confidence'));
  const severity = document.createElement('td'); severity.dataset.label = 'Severity'; const dot = document.createElement('i'); dot.className = `severity-dot ${(report.severity || '').toLowerCase()}`; severity.append(dot, document.createTextNode(report.severity || '—')); row.append(severity);
  const location = report.latitude != null && report.longitude != null ? `${report.latitude.toFixed(5)}, ${report.longitude.toFixed(5)}` : 'Not available';
  row.append(makeCell(location, '', 'Location'), makeCell(timestamp(report.created_at), '', 'Reported'));
  const status = document.createElement('td'); status.dataset.label = 'Status'; const pill = document.createElement('span'); pill.className = 'report-status'; pill.textContent = report.status || '—'; status.append(pill); row.append(status);
  return row;
}

export async function refreshReports() {
  errorBox.hidden = true;
  rows.innerHTML = '<tr class="table-empty-row"><td colspan="8" class="table-state">Loading reports…</td></tr>';
  countLabel.textContent = 'Loading reports…';
  const params = {
    damage_type: document.querySelector('#reportDamageFilter').value,
    severity: document.querySelector('#reportSeverityFilter').value,
    status: document.querySelector('#reportStatusFilter').value.trim(),
    start_date: dateFilterValue(document.querySelector('#reportStartDate').value),
    end_date: dateFilterValue(document.querySelector('#reportEndDate').value, true),
  };
  try {
    const reports = await api.reports(params);
    if (!reports.length) rows.innerHTML = '<tr class="table-empty-row"><td colspan="8" class="table-state">No reports match these filters.</td></tr>';
    else rows.replaceChildren(...reports.map(renderReport));
    countLabel.textContent = `${reports.length} ${reports.length === 1 ? 'report' : 'reports'}`;
  } catch (cause) {
    rows.innerHTML = '<tr class="table-empty-row"><td colspan="8" class="table-state">Reports could not be loaded.</td></tr>';
    countLabel.textContent = 'Unable to load report count';
    errorBox.textContent = `Report data is unavailable: ${cause.message}`; errorBox.hidden = false;
  }
}

export function clearReportFilters() {
  document.querySelector('#reportDamageFilter').value = '';
  document.querySelector('#reportSeverityFilter').value = '';
  document.querySelector('#reportStatusFilter').value = '';
  document.querySelector('#reportStartDate').value = '';
  document.querySelector('#reportEndDate').value = '';
  return refreshReports();
}
