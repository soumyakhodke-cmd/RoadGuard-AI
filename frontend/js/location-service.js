export const DEFAULT_GPS_TIMEOUT_MS = 20_000;
export const DEFAULT_GPS_MAX_AGE_MS = 30_000;
export const DEFAULT_GPS_MAX_ACCURACY_M = 50;

const LOCATION_MESSAGES = {
  denied: 'Location permission was denied. Allow Location for RoadGuard in your browser site settings, then choose Retry location.',
  unavailable: 'Your device could not determine a location. Check GPS and device location services, then choose Retry location.',
  timeout: 'The location request timed out. Check that device location is on, then choose Retry location.',
  insecure: 'Location requires a secure connection. Open RoadGuard over HTTPS (or localhost) and try again.',
  unsupported: 'This browser does not support location. Try a current mobile browser with location enabled.',
  stale: 'The last location is older than 30 seconds. Getting a current location…',
  inaccurate: 'Location accuracy is insufficient. Move to a place with a clearer sky view, then choose Retry location.',
  invalid: 'The device returned invalid location data. Check device location settings and retry.',
  cancelled: 'Location request stopped because the camera session ended.',
};

export class LocationAcquisitionError extends Error {
  constructor(code, message = LOCATION_MESSAGES[code] || LOCATION_MESSAGES.unavailable) {
    super(message);
    this.name = 'LocationAcquisitionError';
    this.code = code;
  }
}

export function normalizeLocationError(error) {
  if (error instanceof LocationAcquisitionError) return error;
  const code = error?.code;
  const name = error?.name;
  if (code === 1 || name === 'NotAllowedError' || name === 'SecurityError') return new LocationAcquisitionError('denied');
  if (code === 2 || name === 'PositionUnavailableError') return new LocationAcquisitionError('unavailable');
  if (code === 3 || name === 'TimeoutError') return new LocationAcquisitionError('timeout');
  return new LocationAcquisitionError('unavailable');
}

function geolocationProvider(geolocation, secureContext) {
  const secure = secureContext === undefined ? globalThis.isSecureContext : secureContext;
  if (secure === false) throw new LocationAcquisitionError('insecure');
  const provider = geolocation === undefined ? globalThis.navigator?.geolocation : geolocation;
  if (!provider) throw new LocationAcquisitionError('unsupported');
  return provider;
}

export function normalizePosition(position, { now = Date.now(), maxAgeMs = DEFAULT_GPS_MAX_AGE_MS } = {}) {
  const coords = position?.coords;
  const { latitude, longitude, accuracy } = coords || {};
  const timestampMs = Number(position?.timestamp);
  const ageMs = now - timestampMs;
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
      || !Number.isFinite(accuracy) || accuracy < 0
      || !Number.isFinite(timestampMs) || ageMs < -5000) {
    throw new LocationAcquisitionError('invalid');
  }
  if (ageMs > maxAgeMs) throw new LocationAcquisitionError('stale');
  return {
    latitude,
    longitude,
    accuracy,
    timestamp: new Date(timestampMs).toISOString(),
  };
}

export function locationQuality(fix, {
  now = Date.now(),
  maxAgeMs = DEFAULT_GPS_MAX_AGE_MS,
  maxAccuracyM = DEFAULT_GPS_MAX_ACCURACY_M,
} = {}) {
  if (!fix || !Number.isFinite(fix.latitude) || fix.latitude < -90 || fix.latitude > 90
      || !Number.isFinite(fix.longitude) || fix.longitude < -180 || fix.longitude > 180
      || !Number.isFinite(fix.accuracy) || fix.accuracy < 0) return 'invalid';
  const timestampMs = Date.parse(fix.timestamp);
  const ageMs = now - timestampMs;
  if (!Number.isFinite(timestampMs) || ageMs < -5000 || ageMs > maxAgeMs) return 'stale';
  if (fix.accuracy > maxAccuracyM) return 'inaccurate';
  return 'available';
}

function browserOptions(timeoutMs) {
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_GPS_TIMEOUT_MS;
  return { enableHighAccuracy: true, timeout, maximumAge: 0 };
}

export function getCurrentLocation({
  geolocation,
  isSecureContext,
  timeoutMs = DEFAULT_GPS_TIMEOUT_MS,
  maxAgeMs = DEFAULT_GPS_MAX_AGE_MS,
} = {}) {
  let provider;
  try {
    provider = geolocationProvider(geolocation, isSecureContext);
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    try {
      provider.getCurrentPosition(
        (position) => {
          try {
            resolve(normalizePosition(position, { maxAgeMs }));
          } catch (error) {
            reject(error);
          }
        },
        (error) => reject(normalizeLocationError(error)),
        browserOptions(timeoutMs),
      );
    } catch (error) {
      reject(normalizeLocationError(error));
    }
  });
}

export function watchCurrentLocation(onLocation, onError, {
  geolocation,
  isSecureContext,
  timeoutMs = DEFAULT_GPS_TIMEOUT_MS,
  maxAgeMs = DEFAULT_GPS_MAX_AGE_MS,
} = {}) {
  let provider;
  try {
    provider = geolocationProvider(geolocation, isSecureContext);
  } catch (error) {
    onError(error);
    return () => {};
  }

  let watchId;
  try {
    watchId = provider.watchPosition(
      (position) => {
        try {
          onLocation(normalizePosition(position, { maxAgeMs }));
        } catch (error) {
          onError(error);
        }
      },
      (error) => onError(normalizeLocationError(error)),
      browserOptions(timeoutMs),
    );
  } catch (error) {
    onError(normalizeLocationError(error));
  }
  return () => {
    if (watchId !== undefined) provider.clearWatch(watchId);
  };
}

/** Owns one watch and shares any in-flight one-shot request for the session. */
export class LocationSession {
  constructor({
    onStatus = () => {},
    timeoutMs = DEFAULT_GPS_TIMEOUT_MS,
    maxAgeMs = DEFAULT_GPS_MAX_AGE_MS,
    maxAccuracyM = DEFAULT_GPS_MAX_ACCURACY_M,
    geolocation,
    isSecureContext,
  } = {}) {
    this.onStatus = onStatus;
    this.timeoutMs = timeoutMs;
    this.maxAgeMs = maxAgeMs;
    this.maxAccuracyM = maxAccuracyM;
    this.geolocation = geolocation;
    this.isSecureContext = isSecureContext;
    this.latestFix = null;
    this.state = 'idle';
    this.generation = 0;
    this.stopWatching = null;
    this.requestPromise = null;
    this.staleTimer = null;
  }

  publish(state, fix = this.latestFix, error = null) {
    this.state = state;
    this.onStatus({ state, fix, error });
  }

  acceptFix(fix, generation = this.generation) {
    if (generation !== this.generation) return;
    if (this.staleTimer !== null) clearTimeout(this.staleTimer);
    this.latestFix = fix;
    const quality = locationQuality(fix, { maxAgeMs: this.maxAgeMs, maxAccuracyM: this.maxAccuracyM });
    this.publish(quality, fix);
    const ageMs = Date.now() - Date.parse(fix.timestamp);
    this.staleTimer = setTimeout(() => {
      if (generation === this.generation && this.latestFix === fix
          && locationQuality(fix, { maxAgeMs: this.maxAgeMs, maxAccuracyM: this.maxAccuracyM }) === 'stale') {
        this.publish('stale', fix, new LocationAcquisitionError('stale'));
      }
    }, Math.max(0, this.maxAgeMs - ageMs + 1));
    this.staleTimer?.unref?.();
  }

  start() {
    this.stop();
    const generation = this.generation;
    this.publish('getting', null);
    this.stopWatching = watchCurrentLocation(
      (fix) => this.acceptFix(fix, generation),
      (error) => {
        if (generation !== this.generation) return;
        if (error.code === 'denied') this.latestFix = null;
        else {
          const quality = locationQuality(this.latestFix, { maxAgeMs: this.maxAgeMs, maxAccuracyM: this.maxAccuracyM });
          if (quality === 'available' || quality === 'inaccurate') {
            this.publish(quality, this.latestFix);
            return;
          }
        }
        this.publish(error.code || 'unavailable', this.latestFix, error);
      },
      { geolocation: this.geolocation, isSecureContext: this.isSecureContext, timeoutMs: this.timeoutMs, maxAgeMs: this.maxAgeMs },
    );
  }

  stop() {
    this.generation += 1;
    if (this.staleTimer !== null) clearTimeout(this.staleTimer);
    this.staleTimer = null;
    this.stopWatching?.();
    this.stopWatching = null;
    this.latestFix = null;
    this.requestPromise = null;
    this.publish('idle', null);
  }

  requestFreshLocation() {
    if (this.requestPromise) return this.requestPromise;
    const generation = this.generation;
    this.publish('getting', this.latestFix);
    const request = getCurrentLocation({
      geolocation: this.geolocation,
      isSecureContext: this.isSecureContext,
      timeoutMs: this.timeoutMs,
      maxAgeMs: this.maxAgeMs,
    }).then((fix) => {
      if (generation !== this.generation) throw new LocationAcquisitionError('cancelled');
      this.acceptFix(fix, generation);
      return fix;
    }).catch((error) => {
      if (generation === this.generation) {
        if (error.code === 'denied') this.latestFix = null;
        this.publish(error.code || 'unavailable', this.latestFix, error);
      }
      throw error;
    }).finally(() => {
      if (this.requestPromise === request) this.requestPromise = null;
    });
    this.requestPromise = request;
    return request;
  }

  async retry() {
    return this.requestFreshLocation();
  }

  async requireFreshFix() {
    const currentQuality = locationQuality(this.latestFix, { maxAgeMs: this.maxAgeMs, maxAccuracyM: this.maxAccuracyM });
    let fix = this.latestFix;
    if (currentQuality !== 'available') fix = await this.requestFreshLocation();
    const quality = locationQuality(fix, { maxAgeMs: this.maxAgeMs, maxAccuracyM: this.maxAccuracyM });
    if (quality !== 'available') {
      const error = new LocationAcquisitionError(quality);
      if (this.generation >= 0) this.publish(quality, fix, error);
      throw error;
    }
    return fix;
  }
}
