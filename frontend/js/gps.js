const latitude = document.querySelector('#gpsLatitude');
const longitude = document.querySelector('#gpsLongitude');
const accuracy = document.querySelector('#gpsAccuracy');
const message = document.querySelector('#gpsMessage');

function locationError(error) {
  const messages = {
    1: 'Location permission was denied. Allow location access in your browser settings.',
    2: 'The device could not determine a location. Check GPS or network availability and retry.',
    3: 'The location request timed out. Please try again.',
  };
  return new Error(messages[error?.code] || 'Location is currently unavailable.');
}

function displayPosition(position) {
  latitude.textContent = position.coords.latitude.toFixed(6);
  longitude.textContent = position.coords.longitude.toFixed(6);
  accuracy.textContent = Number.isFinite(position.coords.accuracy)
    ? `±${Math.round(position.coords.accuracy)} m`
    : 'Unavailable';
  message.textContent = 'Current device location received. A fresh location will be requested when you submit a report.';
  return {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    accuracy: position.coords.accuracy,
  };
}

export function getCurrentLocation() {
  if (!navigator.geolocation) {
    const error = new Error('Geolocation is not supported by this browser.');
    message.textContent = error.message;
    return Promise.reject(error);
  }

  message.textContent = 'Requesting location permission…';
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(displayPosition(position)),
      (cause) => {
        const error = locationError(cause);
        message.textContent = error.message;
        reject(error);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}

export async function requestLocation() {
  try {
    await getCurrentLocation();
  } catch {
    // The GPS panel already shows the specific permission/device error.
  }
}
