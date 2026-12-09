const STORAGE_KEY = "trakzee_bus_alarm_v1";
const THEME_KEY = "trakzee_theme_v1";

const els = {
  zoneBadge: document.getElementById("zoneBadge"),
  zoneBadgeText: document.getElementById("zoneBadgeText"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),
  themeIcon: document.getElementById("themeIcon"),
  alarmBanner: document.getElementById("alarmBanner"),
  stopAlarmBtn: document.getElementById("stopAlarmBtn"),
  useMyLocationBtn: document.getElementById("useMyLocationBtn"),
  centerLat: document.getElementById("centerLat"),
  centerLng: document.getElementById("centerLng"),
  radiusRange: document.getElementById("radiusRange"),
  radiusLabel: document.getElementById("radiusLabel"),
  setAreaBtn: document.getElementById("setAreaBtn"),
  areaStatus: document.getElementById("areaStatus"),
  statVehicle: document.getElementById("statVehicle"),
  statDistance: document.getElementById("statDistance"),
  statSpeed: document.getElementById("statSpeed"),
  statTime: document.getElementById("statTime"),
  statLocationText: document.getElementById("statLocationText"),
  errorBox: document.getElementById("errorBox"),
  errorText: document.getElementById("errorText"),
  startTrackingBtn: document.getElementById("startTrackingBtn"),
  startTrackingLabel: document.getElementById("startTrackingLabel"),
  checkNowBtn: document.getElementById("checkNowBtn"),
  checkNowLabel: document.getElementById("checkNowLabel"),
  soundEnabled: document.getElementById("soundEnabled"),
  wakeLockEnabled: document.getElementById("wakeLockEnabled"),
  notifEnabled: document.getElementById("notifEnabled"),
  alarmTone: document.getElementById("alarmTone"),
  testSoundBtn: document.getElementById("testSoundBtn"),
  trackingMode: document.getElementById("trackingMode"),
  apiBaseFields: document.getElementById("apiBaseFields"),
  loginFields: document.getElementById("loginFields"),
  tokenFields: document.getElementById("tokenFields"),
  urlFields: document.getElementById("urlFields"),
  baseUrl: document.getElementById("baseUrl"),
  vehicleNo: document.getElementById("vehicleNo"),
  username: document.getElementById("username"),
  password: document.getElementById("password"),
  authCode: document.getElementById("authCode"),
  trackingUrl: document.getElementById("trackingUrl"),
  pollInterval: document.getElementById("pollInterval"),
  saveLoginBtn: document.getElementById("saveLoginBtn"),
  loginStatus: document.getElementById("loginStatus"),
};

let map = null;
let centerMarker = null;
let geoCircle = null;
let busMarker = null;

let pollTimer = null;
let isTracking = false;
let wasInside = false;
let alarmLoopTimer = null;
let audioCtx = null;
let wakeLock = null;

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(THEME_KEY, theme);
  if (els.themeIcon) {
    els.themeIcon.innerHTML =
      theme === "dark"
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"/>';
  }
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") {
    applyTheme(saved);
    return;
  }
  const prefersDark =
    window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(prefersDark ? "dark" : "light");
}

function hapticTap() {
  if (navigator.vibrate) navigator.vibrate(10);
}

function ensureAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playAlarmBurst(style = "siren") {
  const ctx = ensureAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);

  if (style === "siren") {
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.linearRampToValueAtTime(990, now + 0.35);
    osc.frequency.linearRampToValueAtTime(660, now + 0.7);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.45, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.75);
    osc.start(now);
    osc.stop(now + 0.78);
  } else if (style === "bell") {
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1046.5, now);
    osc.frequency.setValueAtTime(1318.5, now + 0.15);
    osc.frequency.setValueAtTime(1046.5, now + 0.3);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.5, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    osc.start(now);
    osc.stop(now + 0.62);
  } else {
    osc.type = "sine";
    osc.frequency.setValueAtTime(523.25, now);
    osc.frequency.setValueAtTime(659.25, now + 0.18);
    osc.frequency.setValueAtTime(783.99, now + 0.36);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.35, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    osc.start(now);
    osc.stop(now + 0.68);
  }
}

function startAlarm() {
  els.alarmBanner.classList.remove("hidden");
  if (navigator.vibrate) {
    navigator.vibrate([400, 200, 400, 200, 400]);
  }
  if (
    els.notifEnabled.checked &&
    "Notification" in window &&
    Notification.permission === "granted"
  ) {
    new Notification("Trakzee Bus Geo-Alarm", {
      body: "Your bus has entered your alert circle!",
      icon: "/icon.svg",
    });
  }
  if (!els.soundEnabled.checked) return;

  stopAlarmAudioOnly();
  const playOnce = () => playAlarmBurst(els.alarmTone.value);
  playOnce();
  alarmLoopTimer = setInterval(playOnce, 1000);
}

function stopAlarmAudioOnly() {
  if (alarmLoopTimer) {
    clearInterval(alarmLoopTimer);
    alarmLoopTimer = null;
  }
}

function stopAlarm() {
  stopAlarmAudioOnly();
  els.alarmBanner.classList.add("hidden");
  if (navigator.vibrate) navigator.vibrate(0);
}

function initMap() {
  if (!window.L) return;
  const lat = Number(els.centerLat.value) || 12.9716;
  const lng = Number(els.centerLng.value) || 77.5946;
  const radius = Number(els.radiusRange.value) || 300;

  map = L.map("map").setView([lat, lng], 15);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap",
  }).addTo(map);

  centerMarker = L.marker([lat, lng]).addTo(map).bindPopup("Alert Circle Center");
  geoCircle = L.circle([lat, lng], {
    radius,
    color: "#2563eb",
    fillColor: "#2563eb",
    fillOpacity: 0.18,
  }).addTo(map);

  map.on("click", (e) => {
    els.centerLat.value = e.latlng.lat.toFixed(6);
    els.centerLng.value = e.latlng.lng.toFixed(6);
    syncMapCircle();
    saveSettings();
  });
}

function syncMapCircle() {
  const lat = Number(els.centerLat.value);
  const lng = Number(els.centerLng.value);
  const radius = Number(els.radiusRange.value) || 300;
  els.radiusLabel.textContent = `${radius} m`;

  if (!map || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
  centerMarker.setLatLng([lat, lng]);
  geoCircle.setLatLng([lat, lng]);
  geoCircle.setRadius(radius);
}

function updateBusMarker(lat, lng, label) {
  if (!map || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
  const busIcon = L.divIcon({
    className: "bus-pin",
    html: '<div style="background:#ea580c;color:#ffffff;font-weight:700;padding:4px 8px;border-radius:8px;border:2px solid #0f172a;font-size:12px;white-space:nowrap;">BUS</div>',
    iconSize: [46, 26],
    iconAnchor: [23, 13],
  });
  if (!busMarker) {
    busMarker = L.marker([lat, lng], { icon: busIcon }).addTo(map);
  } else {
    busMarker.setLatLng([lat, lng]);
  }
  busMarker.bindPopup(label || "Bus");
}

function updateModeVisibility() {
  const mode = els.trackingMode.value;
  const usesBase = mode === "getObject" || mode === "getVehicleCurrentLocation";
  els.apiBaseFields.classList.toggle("hidden", !usesBase);
  els.loginFields.classList.toggle("hidden", mode !== "getObject");
  els.tokenFields.classList.toggle("hidden", mode !== "getVehicleCurrentLocation");
  els.urlFields.classList.toggle("hidden", mode !== "url");
}

function saveSettings() {
  const data = {
    centerLat: els.centerLat.value,
    centerLng: els.centerLng.value,
    radius: els.radiusRange.value,
    soundEnabled: els.soundEnabled.checked,
    notifEnabled: els.notifEnabled.checked,
    alarmTone: els.alarmTone.value,
    trackingMode: els.trackingMode.value,
    baseUrl: els.baseUrl.value,
    vehicleNo: els.vehicleNo.value,
    username: els.username.value,
    password: els.password.value,
    authCode: els.authCode.value,
    trackingUrl: els.trackingUrl.value,
    pollInterval: els.pollInterval.value,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    if (d.centerLat) els.centerLat.value = d.centerLat;
    if (d.centerLng) els.centerLng.value = d.centerLng;
    if (d.radius) els.radiusRange.value = d.radius;
    if (typeof d.soundEnabled === "boolean") els.soundEnabled.checked = d.soundEnabled;
    if (typeof d.notifEnabled === "boolean") els.notifEnabled.checked = d.notifEnabled;
    if (d.alarmTone) els.alarmTone.value = d.alarmTone;
    if (d.trackingMode) els.trackingMode.value = d.trackingMode;
    if (d.baseUrl) els.baseUrl.value = d.baseUrl;
    if (d.vehicleNo) els.vehicleNo.value = d.vehicleNo;
    if (d.username) els.username.value = d.username;
    if (d.password) els.password.value = d.password;
    if (d.authCode) els.authCode.value = d.authCode;
    if (d.trackingUrl) els.trackingUrl.value = d.trackingUrl;
    if (d.pollInterval) els.pollInterval.value = d.pollInterval;
  } catch {
    // ignore corrupt storage
  }
}

async function toggleWakeLock(enable) {
  if (!("wakeLock" in navigator)) return;
  try {
    if (enable && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
        els.wakeLockEnabled.checked = false;
      });
    } else if (!enable && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    els.wakeLockEnabled.checked = false;
  }
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return "—";
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  return `${Math.round(meters)} m`;
}

function setZoneStatus(state, label) {
  els.zoneBadge.className = `status-pill ${state}`.trim();
  els.zoneBadgeText.textContent = label;
}

async function pollBusLocation(showLoading = false) {
  els.errorBox.classList.add("hidden");
  if (showLoading) {
    els.checkNowBtn.disabled = true;
    els.checkNowLabel.textContent = "Checking...";
  }

  const payload = {
    mode: els.trackingMode.value,
    baseUrl: els.baseUrl.value,
    username: els.username.value,
    password: els.password.value,
    authCode: els.authCode.value,
    vehicleNo: els.vehicleNo.value,
    trackingUrl: els.trackingUrl.value,
    centerLat: Number(els.centerLat.value),
    centerLng: Number(els.centerLng.value),
    radiusMeters: Number(els.radiusRange.value),
  };

  try {
    const res = await fetch("/api/bus-location", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "Failed to fetch bus location");
    }

    const { bus, geofence } = data;
    els.statVehicle.textContent = bus.vehicleNo || "Bus";
    els.statSpeed.textContent = bus.speed ?? "—";
    els.statTime.textContent = bus.timestamp || new Date().toLocaleTimeString();
    els.statLocationText.textContent = `Location: ${
      bus.location || `${bus.lat}, ${bus.lng}`
    }`;

    updateBusMarker(bus.lat, bus.lng, `${bus.vehicleNo} (${bus.speed || ""})`);

    if (geofence) {
      els.statDistance.textContent = formatDistance(geofence.distanceMeters);
      if (geofence.inside) {
        setZoneStatus("inside", "INSIDE ZONE");
        if (!wasInside) {
          startAlarm();
        }
        wasInside = true;
      } else {
        setZoneStatus("outside", "OUTSIDE");
        wasInside = false;
      }
    }
  } catch (err) {
    els.errorText.textContent = err.message;
    els.errorBox.classList.remove("hidden");
  } finally {
    if (showLoading) {
      els.checkNowBtn.disabled = false;
      els.checkNowLabel.textContent = "Check Once";
    }
  }
}

function toggleTracking() {
  hapticTap();
  if (isTracking) {
    clearInterval(pollTimer);
    pollTimer = null;
    isTracking = false;
    els.startTrackingLabel.textContent = "Start Tracking";
    els.startTrackingBtn.className = "success";
    setZoneStatus("", "PAUSED");
    stopAlarm();
    return;
  }

  ensureAudioContext();
  if (
    els.notifEnabled.checked &&
    "Notification" in window &&
    Notification.permission === "default"
  ) {
    Notification.requestPermission().catch(() => {});
  }
  saveSettings();
  isTracking = true;
  wasInside = false;
  els.startTrackingLabel.textContent = "Stop Tracking";
  els.startTrackingBtn.className = "danger";

  pollBusLocation(false);
  const intervalMs = (Number(els.pollInterval.value) || 5) * 1000;
  pollTimer = setInterval(() => pollBusLocation(false), intervalMs);
}

function showStatus(el, msg, isError = false) {
  if (!el) return;
  el.textContent = msg;
  el.className = `feedback-msg ${isError ? "err" : "ok"}`;
  setTimeout(() => {
    if (el.textContent === msg) el.textContent = "";
  }, 4000);
}

// Event bindings
els.themeToggleBtn.addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  applyTheme(current === "dark" ? "light" : "dark");
});

els.useMyLocationBtn.addEventListener("click", () => {
  if (!navigator.geolocation) {
    showStatus(els.areaStatus, "Geolocation not supported.", true);
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      els.centerLat.value = pos.coords.latitude.toFixed(6);
      els.centerLng.value = pos.coords.longitude.toFixed(6);
      syncMapCircle();
      if (map) map.setView([pos.coords.latitude, pos.coords.longitude], 16);
      saveSettings();
      hapticTap();
      showStatus(els.areaStatus, "GPS location applied!");
    },
    (err) => showStatus(els.areaStatus, `GPS error: ${err.message}`, true),
    { enableHighAccuracy: true, timeout: 10000 }
  );
});

els.centerLat.addEventListener("change", () => {
  syncMapCircle();
  saveSettings();
});
els.centerLng.addEventListener("change", () => {
  syncMapCircle();
  saveSettings();
});
els.radiusRange.addEventListener("input", () => {
  syncMapCircle();
  saveSettings();
});
els.trackingMode.addEventListener("change", () => {
  updateModeVisibility();
  saveSettings();
});
els.testSoundBtn.addEventListener("click", () => {
  ensureAudioContext();
  playAlarmBurst(els.alarmTone.value);
});
els.stopAlarmBtn.addEventListener("click", stopAlarm);
els.startTrackingBtn.addEventListener("click", toggleTracking);
els.checkNowBtn.addEventListener("click", () => {
  ensureAudioContext();
  saveSettings();
  pollBusLocation(true);
});
els.wakeLockEnabled.addEventListener("change", (e) => {
  toggleWakeLock(e.target.checked);
});

els.setAreaBtn.addEventListener("click", () => {
  const lat = Number(els.centerLat.value);
  const lng = Number(els.centerLng.value);
  const radius = Number(els.radiusRange.value) || 300;
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    showStatus(els.areaStatus, "Enter valid latitude and longitude.", true);
    return;
  }
  syncMapCircle();
  if (map && geoCircle) {
    map.fitBounds(geoCircle.getBounds(), { padding: [24, 24] });
  }
  saveSettings();
  hapticTap();
  showStatus(els.areaStatus, `Area set (${radius} m) & saved!`);
});

els.saveLoginBtn.addEventListener("click", () => {
  saveSettings();
  hapticTap();
  showStatus(els.loginStatus, "Login settings saved!");
});

[
  els.soundEnabled,
  els.notifEnabled,
  els.alarmTone,
  els.baseUrl,
  els.vehicleNo,
  els.username,
  els.password,
  els.authCode,
  els.trackingUrl,
  els.pollInterval,
].forEach((el) => {
  el.addEventListener("change", saveSettings);
  el.addEventListener("input", saveSettings);
});

// Initialize
initTheme();
loadSettings();
updateModeVisibility();
initMap();
syncMapCircle();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
