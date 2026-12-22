'use strict';

const MAX_LOCATION_AGE_MS = 10 * 60 * 1000; // 10 minutes freshness threshold

function buildGoogleMapsUrl(latitude, longitude) {
  return `https://www.google.com/maps?q=${Number(latitude).toFixed(6)},${Number(longitude).toFixed(6)}`;
}

/**
 * Validates incoming GPS coordinates and rejects stale coordinates as "current".
 */
function validateLocationPayload(loc) {
  if (!loc || typeof loc !== 'object') {
    return {
      available: false,
      status: 'unavailable',
      reason: 'Location payload not provided.'
    };
  }

  const lat = Number(loc.latitude ?? loc.lat);
  const lng = Number(loc.longitude ?? loc.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return {
      available: false,
      status: 'invalid',
      reason: 'GPS coordinates are missing or out of valid range.'
    };
  }

  const accuracy = Number.isFinite(Number(loc.accuracy)) && Number(loc.accuracy) >= 0
    ? Math.round(Number(loc.accuracy))
    : null;

  const rawTs = loc.timestamp ? new Date(loc.timestamp) : new Date();
  const tsMs = rawTs.getTime();
  if (!Number.isFinite(tsMs)) {
    return {
      available: false,
      status: 'invalid_timestamp',
      reason: 'Location timestamp is invalid.'
    };
  }

  const ageMs = Date.now() - tsMs;
  if (ageMs > MAX_LOCATION_AGE_MS) {
    return {
      available: false,
      status: 'stale',
      reason: `Location reading is ${Math.round(ageMs / 60000)} minutes old and cannot be sent as current location.`,
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
      accuracy,
      timestamp: rawTs.toISOString()
    };
  }

  return {
    available: true,
    status: 'acquired',
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lng.toFixed(6)),
    accuracy,
    timestamp: rawTs.toISOString(),
    mapsUrl: buildGoogleMapsUrl(lat, lng)
  };
}

module.exports = { buildGoogleMapsUrl, validateLocationPayload };
