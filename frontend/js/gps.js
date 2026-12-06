import { getCurrentLocation as acquireCurrentLocation, watchCurrentLocation as watchBrowserLocation } from './location-service.js';

const latitude = document.querySelector('#gpsLatitude');
const longitude = document.querySelector('#gpsLongitude');
const accuracy = document.querySelector('#gpsAccuracy');
const message = document.querySelector('#gpsMessage');

export { LocationAcquisitionError, LocationSession, locationQuality } from './location-service.js';

export function displayLocation(fix) {
  if (latitude) latitude.textContent = fix.latitude.toFixed(6);
  if (longitude) longitude.textContent = fix.longitude.toFixed(6);
  if (accuracy) accuracy.textContent = `±${Math.round(fix.accuracy)} m`;
  if (message) message.textContent = 'Current device location received.';
  return fix;
}

export function watchCurrentLocation(onLocation, onError, options = {}) {
  return watchBrowserLocation(
    (fix) => onLocation(displayLocation(fix)),
    onError,
    options,
  );
}

export function getCurrentLocation(options = {}) {
  if (message) message.textContent = 'Getting your location…';
  return acquireCurrentLocation(options)
    .then(displayLocation)
    .catch((error) => {
      if (message) message.textContent = error.message;
      throw error;
    });
}

export async function requestLocation() {
  try {
    await getCurrentLocation();
  } catch {
    // The GPS status shows the specific browser or device error.
  }
}
