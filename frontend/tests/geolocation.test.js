import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCurrentLocation,
  LocationAcquisitionError,
  LocationSession,
  locationQuality,
  watchCurrentLocation,
} from '../js/location-service.js';

function makeFix(overrides = {}) {
  return {
    coords: { latitude: 19.076, longitude: 72.877, accuracy: 14, ...overrides },
    timestamp: Date.now(),
  };
}

function provider({ position = makeFix(), error = null } = {}) {
  const calls = { options: [], watches: new Map(), cleared: [] };
  let nextWatchId = 1;
  return {
    calls,
    getCurrentPosition(success, failure, options) {
      calls.options.push(options);
      queueMicrotask(() => error ? failure(error) : success(position));
    },
    watchPosition(success, failure, options) {
      const id = nextWatchId++;
      calls.watches.set(id, { success, failure, options });
      return id;
    },
    clearWatch(id) { calls.cleared.push(id); calls.watches.delete(id); },
  };
}

test('fresh GPS permission grant returns validated coordinates and configured timeout', async () => {
  const geo = provider();
  const fix = await getCurrentLocation({ geolocation: geo, isSecureContext: true, timeoutMs: 9000 });
  assert.equal(fix.latitude, 19.076);
  assert.equal(fix.longitude, 72.877);
  assert.equal(fix.accuracy, 14);
  assert.equal(geo.calls.options[0].timeout, 9000);
  assert.equal(geo.calls.options[0].maximumAge, 0);
  assert.equal(geo.calls.options[0].enableHighAccuracy, true);
});

test('permission denied, timeout and unavailable errors remain distinguishable', async () => {
  for (const [browserError, expected] of [
    [{ code: 1 }, 'denied'],
    [{ code: 3 }, 'timeout'],
    [{ code: 2 }, 'unavailable'],
  ]) {
    await assert.rejects(
      getCurrentLocation({ geolocation: provider({ error: browserError }), isSecureContext: true }),
      (error) => error instanceof LocationAcquisitionError && error.code === expected,
    );
  }
});

test('insecure or unsupported browser context returns a useful location error', async () => {
  await assert.rejects(
    getCurrentLocation({ geolocation: provider(), isSecureContext: false }),
    (error) => error.code === 'insecure' && error.message.includes('HTTPS'),
  );
  await assert.rejects(
    getCurrentLocation({ geolocation: null, isSecureContext: true }),
    (error) => error.code === 'unsupported',
  );
});

test('invalid, stale and inaccurate fixes are never report-ready', () => {
  const now = Date.now();
  const fresh = { latitude: 19.076, longitude: 72.877, accuracy: 14, timestamp: new Date(now).toISOString() };
  assert.equal(locationQuality(fresh, { now }), 'available');
  assert.equal(locationQuality({ ...fresh, accuracy: 80 }, { now }), 'inaccurate');
  assert.equal(locationQuality({ ...fresh, timestamp: new Date(now - 31_000).toISOString() }, { now }), 'stale');
  assert.equal(locationQuality({ ...fresh, latitude: 91 }, { now }), 'invalid');
});

test('watch starts once, receives current fixes, and clears safely on stop/restart', () => {
  const geo = provider();
  const fixes = [];
  const errors = [];
  const stop = watchCurrentLocation((fix) => fixes.push(fix), (error) => errors.push(error), {
    geolocation: geo,
    isSecureContext: true,
    timeoutMs: 8000,
  });
  const first = geo.calls.watches.get(1);
  assert.equal(first.options.timeout, 8000);
  first.success(makeFix());
  assert.equal(fixes.length, 1);
  assert.deepEqual(errors, []);
  stop();
  assert.deepEqual(geo.calls.cleared, [1]);
  assert.equal(geo.calls.watches.size, 0);
});

test('session starts watching, retry acquires a fresh fix, and stop invalidates old watches', async () => {
  const geo = provider();
  const statuses = [];
  const session = new LocationSession({
    geolocation: geo,
    isSecureContext: true,
    onStatus: (status) => statuses.push(status.state),
  });
  session.start();
  assert.equal(geo.calls.watches.size, 1);
  const fix = await session.retry();
  assert.equal(fix.latitude, 19.076);
  assert.equal(session.state, 'available');
  session.stop();
  assert.equal(geo.calls.watches.size, 0);
  session.start();
  assert.equal(geo.calls.watches.size, 1);
  assert.deepEqual(geo.calls.cleared, [1]);
  session.stop();
  assert.ok(statuses.includes('getting'));
  assert.ok(statuses.includes('available'));
  assert.ok(statuses.includes('idle'));
});

test('confirmed report location rejects an inaccurate one-shot fix', async () => {
  const geo = provider({ position: makeFix({ accuracy: 90 }) });
  const session = new LocationSession({ geolocation: geo, isSecureContext: true });
  await assert.rejects(session.requireFreshFix(), (error) => error.code === 'inaccurate');
  assert.equal(session.state, 'inaccurate');
});
