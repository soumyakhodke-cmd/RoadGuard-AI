const configuredBase = window.ROADGUARD_API_BASE;
const isLocalFrontendServer = window.location.port === '5500';
const localBackendBase = `${window.location.protocol === 'https:' ? 'https:' : 'http:'}//127.0.0.1:8000`;
export const API_BASE = (configuredBase || (isLocalFrontendServer ? localBackendBase : window.location.origin)).replace(/\/$/, '');
export const WS_BASE = API_BASE.replace(/^http/, 'ws');

async function request(path, options = {}) {
  const { includeMetadata = false, includeTimings = false, ...fetchOptions } = options;
  const requestUrl = `${API_BASE}${path}`;
  const requestStarted = performance.now();
  const response = await fetch(requestUrl, { ...fetchOptions, headers: { Accept: 'application/json', ...(fetchOptions.headers || {}) } });
  const responseReceived = performance.now();
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    let payload;
    try { payload = await response.json(); detail = payload.detail || payload.message || detail; } catch { /* keep status fallback */ }
    const error = new Error(detail);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  const bodyStarted = performance.now();
  const body = await response.json();
  const bodyReadMs = performance.now() - bodyStarted;
  if (includeTimings) {
    const entries = performance.getEntriesByName(requestUrl, 'resource');
    const entry = entries[entries.length - 1];
    const serverTiming = Object.fromEntries(response.headers.get('Server-Timing')?.split(',').map((part) => {
      const [name, ...values] = part.trim().split(';');
      const duration = values.find((value) => value.trim().startsWith('dur='));
      return [name, duration ? Number(duration.trim().slice(4)) : null];
    }) || []);
    body._timing = {
      fetchMs: responseReceived - requestStarted,
      bodyReadMs,
      serverTiming,
      networkWaitMs: entry && entry.responseStart > 0 ? entry.responseStart - entry.requestStart : null,
      responseTransferMs: entry && entry.responseEnd > 0 && entry.responseStart > 0 ? entry.responseEnd - entry.responseStart : null,
    };
  }
  return includeMetadata ? { ...body, _httpStatus: response.status, _idempotentReplay: response.headers.get('Idempotent-Replay') === 'true' } : body;
}

export const api = {
  health: () => request('/health'),
  modelStatus: () => request('/api/v1/ml/status'),
  predictImage: (formData, options = {}) => {
    const { includeAnnotatedImage = true, ...requestOptions } = options;
    const query = includeAnnotatedImage ? '' : '?include_annotated_image=false';
    return request(`/api/v1/ml/predict${query}`, { method: 'POST', includeTimings: true, body: formData, ...requestOptions });
  },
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
