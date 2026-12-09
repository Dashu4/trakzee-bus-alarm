/**
 * Shared geofence math and Trakzee coordinate extraction utilities.
 * Used by both server-side tests and client-side logic (or served to client).
 */

const EARTH_RADIUS_M = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Compute Haversine distance in meters between two lat/lng points.
 */
function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * Check whether a point is inside a geofence circle.
 */
function checkGeofence(busLat, busLng, centerLat, centerLng, radiusMeters) {
  const distanceMeters = haversineDistanceMeters(
    busLat,
    busLng,
    centerLat,
    centerLng
  );
  return {
    distanceMeters,
    inside: distanceMeters <= radiusMeters,
  };
}

function tryParseLooseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    try {
      // Uffizio/Trakzee sometimes returns JS-object notation: {root: {detaildata: [{Error :'Invalid Authentication'}]}}
      const normalized = text
        .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":')
        .replace(/'([^']*)'/g, '"$1"');
      return JSON.parse(normalized);
    } catch {
      return null;
    }
  }
}

function extractTrakzeeError(payload) {
  if (!payload) return null;
  const parsed = typeof payload === "string" ? tryParseLooseJson(payload) : payload;
  if (parsed && typeof parsed === "object") {
    const err =
      parsed.Error ||
      parsed.error ||
      parsed?.root?.error ||
      parsed?.root?.detaildata?.[0]?.Error ||
      parsed?.root?.detaildata?.[0]?.error ||
      (parsed.status === 0 || parsed.result === 0 ? parsed.message : null);
    if (err) return String(err);
  }
  if (typeof payload === "string" && payload.includes("API Deprecated")) {
    return payload.trim();
  }
  return null;
}

/**
 * Extract bus coordinates from various Trakzee / Uffizio JSON or text payloads.
 * Handles:
 *  - getVehicleCurrentLocation: { status: 1, data: [{ latitude, longitude, ... }] }
 *  - getObject: { root: { detaildata: [{ lattitude, longitude, Vehicle_No, ... }] } }
 *  - Generic JSON objects/arrays with lat/latitude/lattitude and lng/lon/longitude
 */
function extractBusLocation(payload, vehicleFilter = "") {
  if (!payload) return null;

  let data = payload;
  if (typeof payload === "string") {
    data = tryParseLooseJson(payload);
    if (!data) {
      // Fallback: try regex extraction from HTML/JS share pages
      const latMatch = payload.match(
        /["']?(?:lattitude|latitude|lat)["']?\s*[:=]\s*["']?(-?\d+\.\d+)["']?/i
      );
      const lngMatch = payload.match(
        /["']?(?:longitude|lng|lon)["']?\s*[:=]\s*["']?(-?\d+\.\d+)["']?/i
      );
      if (latMatch && lngMatch) {
        return {
          lat: parseFloat(latMatch[1]),
          lng: parseFloat(lngMatch[1]),
          vehicleNo: vehicleFilter || "Bus",
          speed: null,
          location: null,
          timestamp: null,
        };
      }
      return null;
    }
  }

  const normalizeRecord = (rec) => {
    if (!rec || typeof rec !== "object") return null;
    const rawLat = rec.latitude ?? rec.lattitude ?? rec.lat ?? rec.latlng?.lat;
    const rawLng = rec.longitude ?? rec.lng ?? rec.lon ?? rec.latlng?.lng;
    const lat = parseFloat(rawLat);
    const lng = parseFloat(rawLng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return {
      lat,
      lng,
      vehicleNo:
        rec.vehicleNumber ??
        rec.Vehicle_No ??
        rec.vehicle_no ??
        rec.vehicleno ??
        rec.vehicle_name ??
        rec.name ??
        "Bus",
      speed: rec.speed ?? rec.Speed ?? null,
      location: rec.location ?? rec.CurrentLocation ?? rec.address ?? null,
      timestamp: rec.timestamp ?? rec.Datetime ?? rec.gps_time ?? null,
      status: rec.Status ?? rec.status ?? rec.vehicle_status ?? null,
    };
  };

  const pickFromList = (list) => {
    if (!Array.isArray(list) || list.length === 0) return null;
    const filter = vehicleFilter.trim().toLowerCase();
    if (filter) {
      const matched = list.find((item) => {
        const v = String(
          item?.vehicleNumber ??
            item?.Vehicle_No ??
            item?.vehicle_no ??
            item?.vehicleno ??
            item?.vehicle_name ??
            item?.name ??
            ""
        ).toLowerCase();
        return v.includes(filter);
      });
      if (matched) return normalizeRecord(matched);
    }
    return normalizeRecord(list[0]);
  };

  if (Array.isArray(data)) return pickFromList(data.flat());
  if (Array.isArray(data.data)) return pickFromList(data.data.flat());
  if (Array.isArray(data?.root)) {
    return pickFromList(data.root.flat());
  }
  if (Array.isArray(data?.root?.detaildata)) {
    return pickFromList(data.root.detaildata);
  }
  if (data?.root?.detaildata && typeof data.root.detaildata === "object") {
    return normalizeRecord(data.root.detaildata);
  }
  return normalizeRecord(data);
}

module.exports = {
  haversineDistanceMeters,
  checkGeofence,
  extractBusLocation,
  extractTrakzeeError,
};
