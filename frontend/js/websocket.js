import { WS_BASE } from './api.js';

let socket = null;
let retryDelay = 1000;
let retryTimer = null;
let closedByUser = false;
let onReport = () => {};

function displayState(state) {
  const label = document.querySelector('#wsStatus');
  const dot = document.querySelector('#wsDot');
  label.textContent = state;
  dot.className = `pulse-dot ${state === 'Live report updates' ? 'online' : state === 'Live updates paused' ? 'offline' : ''}`;
}

function connect() {
  if (closedByUser) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  displayState('Checking for new reports…');
  socket = new WebSocket(`${WS_BASE}/ws/reports`);
  socket.addEventListener('open', () => { retryDelay = 1000; displayState('Live report updates'); });
  socket.addEventListener('message', (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (payload.event === 'report_created' && payload.report) onReport(payload.report);
    } catch { /* ignore malformed or unrelated frames */ }
  });
  socket.addEventListener('close', () => scheduleReconnect());
  socket.addEventListener('error', () => { displayState('Live updates paused'); socket?.close(); });
}

function scheduleReconnect() {
  displayState('Trying to reconnect…');
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 30000);
}

export function startReportSocket(handler) {
  onReport = handler;
  closedByUser = false;
  connect();
  window.addEventListener('online', () => { if (!socket || socket.readyState > WebSocket.OPEN) connect(); });
}

export function stopReportSocket() {
  closedByUser = true;
  clearTimeout(retryTimer);
  socket?.close();
}

window.addEventListener('pagehide', stopReportSocket);
