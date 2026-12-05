const configuredBase = window.ROADGUARD_API_BASE;
const isLocalFrontendServer = window.location.port === '5500';
const localBackendBase = `${window.location.protocol === 'https:' ? 'https:' : 'http:'}//127.0.0.1:8000`;
export const API_BASE = (configuredBase || (isLocalFrontendServer ? localBackendBase : window.location.origin)).replace(/\/$/, '');
export const WS_BASE = API_BASE.replace(/^http/, 'ws');

async function request(path, options = {}) {
  const { includeMetadata = false, ...fetchOptions } = options;
  const response = await fetch(`${API_BASE}${path}`, { ...fetchOptions, headers: { Accept: 'application/json', ...(fetchOptions.headers || {}) } });
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    let payload;
    try { payload = await response.json(); detail = payload.detail || payload.message || detail; } catch { /* keep status fallback */ }
    const error = new Error(detail);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  const body = await response.json();
  return includeMetadata ? { ...body, _httpStatus: response.status, _idempotentReplay: response.headers.get('Idempotent-Replay') === 'true' } : body;
}

export const api = {
  health: () => request('/health'),
  modelStatus: () => request('/api/v1/ml/status'),
  predictImage: (formData, options = {}) => request('/api/v1/ml/predict', { method: 'POST', body: formData, ...options }),
  createReport: (report, options = {}) => request('/api/v1/reports', {
    method: 'POST',
    includeMetadata: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
    ...options,
  }),
  reports: (filters = {}) => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== '' && value != null));
    return request(`/api/v1/reports${query.size ? `?${query}` : ''}`);
  },
  recent: (limit = 8) => request(`/api/v1/reports/recent?limit=${encodeURIComponent(limit)}`),
  stats: () => request('/api/v1/reports/stats'),
  report: (reportId) => request(`/api/v1/reports/${encodeURIComponent(reportId)}`),
};

export function dateFilterValue(date, endOfDay = false) {
  if (!date) return '';
  const parsed = new Date(`${date}T${endOfDay ? '23:59:59.999' : '00:00:00'}`);
  return parsed.toISOString();
}
