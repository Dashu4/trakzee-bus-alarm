const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const {
  checkGeofence,
  extractBusLocation,
  extractTrakzeeError,
} = require("./lib/geofence");

const PORT = Number(process.env.PORT) || 3080;
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// Demo bus state so users can test the geofence + sound alarm immediately
let demoStep = 0;

function getDemoBusLocation(centerLat = 12.9716, centerLng = 77.5946) {
  // Oscillates from ~900m away into the center and back out over 24 steps
  demoStep = (demoStep + 1) % 24;
  const phase = demoStep <= 12 ? demoStep / 12 : (24 - demoStep) / 12;
  const offsetLat = (1 - phase) * 0.008; // ~890m north at phase=0, 0m at phase=1
  const offsetLng = (1 - phase) * 0.003;
  return {
    lat: Number((centerLat + offsetLat).toFixed(6)),
    lng: Number((centerLng + offsetLng).toFixed(6)),
    vehicleNo: "BUS-DEMO-01",
    speed: phase > 0.1 && phase < 0.95 ? "32 km/h" : "0 km/h",
    location: phase > 0.75 ? "Approaching Stop (Inside Zone)" : "En Route",
    timestamp: new Date().toLocaleTimeString(),
    status: "RUNNING",
  };
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 64) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

const DEFAULT_TRAKZEE_URL = "https://trakzee.uffizio.com";

function normalizeBaseUrl(rawUrl, fallbackUrl = "") {
  const trimmed = String(rawUrl || fallbackUrl || "")
    .trim()
    .replace(/\/+$/, "");
  if (!trimmed) throw new Error("Trakzee Base URL is required");
  const parsed = new URL(trimmed);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("URL must use http or https");
  }
  return trimmed;
}

async function fetchWithTimeout(url, options = {}) {
  return fetch(url, {
    ...options,
    signal: AbortSignal.timeout(10000),
  });
}

const tokenCache = new Map();
const webSessionCache = new Map();

async function fetchWithWebPortalSession(base, username, password, vehicleNo) {
  const cacheKey = `${base}|${username}`;
  let session = webSessionCache.get(cacheKey);

  if (!session) {
    const loginRes = await fetchWithTimeout(`${base}/UserLogin`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username, password }).toString(),
      redirect: "manual",
    });
    const loc = loginRes.headers.get("location") || "";
    const setCookies = typeof loginRes.headers.getSetCookie === "function"
      ? loginRes.headers.getSetCookie()
      : [loginRes.headers.get("set-cookie") || ""];
    const cookiePairs = setCookies
      .map((c) => c.split(";")[0].trim())
      .filter(Boolean);
    const cookieNames = cookiePairs.map((c) => c.split("=")[0]);
    console.log(
      `[trakzee-weblogin] status=${loginRes.status} loc=${loc} cookies=${cookieNames.join(",")}`
    );
    if (cookiePairs.length === 0 || loc.includes("login.jsp") || loc.includes("relogin")) {
      return null;
    }
    session = {
      cookie: cookiePairs.join("; "),
      authCode: null,
      accessToken: null,
      liveServer: "https://livetracking.uffizio.com:443/LiveTrackingDashBoardMicroService",
      userId: "",
      projectId: "",
      vehicleRights: "",
      subAccountOf: "",
      driverIds: "",
    };
    const tokenCookie = cookiePairs.find((c) => c.startsWith("accessToken="));
    if (tokenCookie) session.accessToken = tokenCookie.split("=").slice(1).join("=");
    webSessionCache.set(cacheKey, session);

    // Initialize JSP session (goindex.jsp sets session attributes & portal globals)
    try {
      const goRes = await fetchWithTimeout(`${base}/jsp/goindex.jsp`, {
        headers: { Cookie: session.cookie, Referer: `${base}/jsp/index.html` },
        redirect: "manual",
      });
      const goCookies = typeof goRes.headers.getSetCookie === "function"
        ? goRes.headers.getSetCookie()
        : [];
      for (const c of goCookies) {
        const pair = c.split(";")[0].trim();
        if (pair.startsWith("accessToken=")) {
          session.accessToken = pair.split("=").slice(1).join("=");
        }
        if (pair && !session.cookie.includes(pair.split("=")[0] + "=")) {
          session.cookie += `; ${pair}`;
        }
      }
      const goText = await goRes.text();
      const pickVar = (name) => {
        const m = goText.match(new RegExp(`(?:top\\.)?${name}\\s*=\\s*["']([^"']*)["']`, "i"));
        return m ? m[1] : "";
      };
      session.userId = pickVar("userId");
      session.projectId = pickVar("projectId");
      session.vehicleRights = pickVar("vehicleRights");
      session.subAccountOf = pickVar("subAccountOf");
      session.driverIds = pickVar("driverIds");
      const liveSrv = pickVar("liveTrackingServerIp");
      if (liveSrv) session.liveServer = liveSrv;
      console.log(
        `[trakzee-goindex] status=${goRes.status} userId=${session.userId} projectId=${session.projectId}`
      );
    } catch (e) {
      console.log(`[trakzee-goindex] err=${e.message}`);
    }
  }

  const ajaxHeaders = {
    Cookie: session.cookie,
    Origin: base,
    Referer: `${base}/jsp/goindex.jsp`,
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "X-Requested-With": "XMLHttpRequest",
  };

  // Obtain JWT access_token via generateNewJWTToken (from cookies.js)
  if (!session.accessToken && session.userId) {
    try {
      const jwtBody = new URLSearchParams({
        userId: session.userId,
        javaclassname: "com.uffizio.tools.projectmanager.GenerateJSONAjax",
        javaclassmethodname: "generateNewJWTToken",
      }).toString();
      const jwtRes = await fetchWithTimeout(
        `${base}/GenerateJSON?method=generateNewJWTToken`,
        { method: "POST", headers: ajaxHeaders, body: jwtBody }
      );
      const jwtText = await jwtRes.text();
      const jwtJson = JSON.parse(jwtText);
      if (jwtJson?.result === 1 && jwtJson?.data?.access_token) {
        session.accessToken = jwtJson.data.access_token;
      }
      console.log(`[trakzee-jwt] status=${jwtRes.status} gotToken=${Boolean(session.accessToken)}`);
    } catch (e) {
      console.log(`[trakzee-jwt] err=${e.message}`);
    }
  }

  // Call LiveTrackingDashBoardMicroService/api/livetracking (from NewLiveTracking.js)
  if (session.accessToken) {
    try {
      const payload = {
        filterObject: {
          projectId: session.projectId,
          vehicleRights: session.vehicleRights,
          selectedVehicle: "",
          selectedImeiNo: "",
          sourceJsp: "LiveTracking",
          allObjectFlag: true,
          refreshCall: true,
          gzip: false,
          calling_From: "",
          durationColumn: "",
          columnIds: "",
          subaccountOf: session.subAccountOf,
          driverIds: session.driverIds,
        },
        callFor: "objectListData",
      };
      const msRes = await fetchWithTimeout(`${session.liveServer}/api/livetracking`, {
        method: "POST",
        headers: {
          Authorization: session.accessToken,
          "Content-Type": "application/json",
          Origin: base,
          Referer: `${base}/`,
        },
        body: JSON.stringify(payload),
      });
      const msText = await msRes.text();
      console.log(`[trakzee-ms] status=${msRes.status} len=${msText.length} sample=${msText.slice(0, 220).replace(/\s+/g, " ")}`);
      if (msRes.ok) {
        const bus = extractBusLocation(msText, vehicleNo);
        if (bus) return bus;
      }
    } catch (e) {
      console.log(`[trakzee-ms] err=${e.message}`);
    }
  }

  // Fallback: non-microservice GenerateJSON?method=getTrakzeeLiveTrackingAjaxJSON
  try {
    const fallbackBody = new URLSearchParams({
      sSelectedVehicle: "",
      sSelectedImeiNo: "",
      sourceJsp: "LiveTracking",
      lite: "true",
      allObjectFlag: "true",
      refreshCall: "true",
      javaclassname: "com.uffizio.tools.projectmanager.GenerateJSONAjax",
      javaclassmethodname: "getTrakzeeLiveTrackingAjaxJSON",
    }).toString();
    const r = await fetchWithTimeout(
      `${base}/GenerateJSON?method=getTrakzeeLiveTrackingAjaxJSON`,
      { method: "POST", headers: ajaxHeaders, body: fallbackBody }
    );
    const t = await r.text();
    console.log(`[trakzee-json:liveFallback] status=${r.status} len=${t.length} sample=${t.slice(0, 200).replace(/\s+/g, " ")}`);
    if (r.ok && t && t !== "null") {
      const bus = extractBusLocation(t, vehicleNo);
      if (bus) return bus;
    }
  } catch (e) {
    console.log(`[trakzee-json:liveFallback] err=${e.message}`);
  }

  // Try /api/livetracking with session cookie and/or extracted authCode
  if (session.authCode) {
    try {
      const r = await fetchWithTimeout(`${base}/api/livetracking`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "auth-code": session.authCode,
          Cookie: session.cookie,
        },
        body: JSON.stringify(vehicleNo ? { vehicle_no: vehicleNo } : {}),
      });
      const t = await r.text();
      console.log(`[trakzee-portal-live] status=${r.status} body=${t.slice(0, 220)}`);
      if (r.ok) {
        const bus = extractBusLocation(t, vehicleNo);
        if (bus) return bus;
      }
    } catch (e) {
      console.log(`[trakzee-portal-live] err=${e.message}`);
    }
  }

  webSessionCache.delete(cacheKey);
  return null;
}

async function fetchWithTokenApi(base, username, password, vehicleNo) {
  const cacheKey = `${base}|${username}`;
  let authCode = tokenCache.get(cacheKey);

  if (!authCode) {
    const authRes = await fetchWithTimeout(`${base}/webservice?token=generateAccessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const authText = await authRes.text();
    console.log(`[trakzee-auth] status=${authRes.status} body=${authText.slice(0, 120)}`);
    if (authRes.ok) {
      let authJson = null;
      try {
        authJson = JSON.parse(authText);
      } catch {
        authJson = null;
      }
      if (authJson && (authJson.result === 1 || authJson.result === "1" || authJson.status === 1) && authJson.data) {
        authCode =
          authJson.data.auth_code ||
          authJson.data.authCode ||
          authJson.data.access_token ||
          authJson.data.token ||
          (typeof authJson.data === "string" ? authJson.data : null);
        if (authCode) tokenCache.set(cacheKey, authCode);
      } else if (authJson?.message) {
        throw new Error(`Trakzee (${base}): ${authJson.message}`);
      }
    }
  }

  if (authCode) {
    // 1a. Try modern portal /api/livetracking endpoint first
    try {
      const apiRes = await fetchWithTimeout(`${base}/api/livetracking`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "auth-code": authCode,
        },
        body: JSON.stringify(vehicleNo ? { vehicle_no: vehicleNo } : {}),
      });
      const apiText = await apiRes.text();
      console.log(
        `[trakzee-loc:api/livetracking] status=${apiRes.status} body=${apiText.slice(0, 220)}`
      );
      if (apiRes.ok) {
        const bus = extractBusLocation(apiText, vehicleNo);
        if (bus) return bus;
      }
    } catch (e) {
      console.log(`[trakzee-loc:api/livetracking] err=${e.message}`);
    }

    const endpointsToTry = vehicleNo
      ? [
          {
            token: "getVehicleCurrentLocation",
            body: { vehicle_no: vehicleNo },
          },
          { token: "getVehicleLocationData", body: {} },
        ]
      : [
          { token: "getVehicleLocationData", body: {} },
          { token: "getVehicleCurrentLocation", body: {} },
        ];

    let lastErr = null;
    for (const ep of endpointsToTry) {
      const locRes = await fetchWithTimeout(
        `${base}/webservice?token=${ep.token}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "auth-code": authCode,
          },
          body: JSON.stringify(ep.body),
        }
      );
      const locText = await locRes.text();
      console.log(
        `[trakzee-loc:${ep.token}] status=${locRes.status} body=${locText.slice(0, 180)}`
      );
      if (locRes.ok) {
        const bus = extractBusLocation(locText, vehicleNo);
        if (bus) return bus;
        const errMsg = extractTrakzeeError(locText);
        if (errMsg) lastErr = errMsg;
      }
    }

    // Token may have expired or failed; clear cache once
    tokenCache.delete(cacheKey);
    if (lastErr) {
      throw new Error(`Trakzee (${base}): ${lastErr}`);
    }
  }

  return null;
}

async function fetchTrakzeeLoginLocation(baseUrl, username, password, vehicleNo) {
  if (!username || !password) {
    throw new Error("Trakzee Username and Password are required");
  }
  const base = normalizeBaseUrl(baseUrl, DEFAULT_TRAKZEE_URL);

  // 1. Try web portal UserLogin session (works on school/parent accounts)
  const portalBus = await fetchWithWebPortalSession(base, username, password, vehicleNo);
  if (portalBus) return portalBus;

  // 2. Try modern token-based Trakzee login (generateAccessToken -> getVehicleCurrentLocation)
  const tokenBus = await fetchWithTokenApi(base, username, password, vehicleNo);
  if (tokenBus) return tokenBus;

  // 2. Fallback to legacy getObject webservice
  const objectUrl = new URL(`${base}/webservice`);
  objectUrl.searchParams.set("token", "getObject");
  objectUrl.searchParams.set("UserName", username);
  objectUrl.searchParams.set("Password", password);
  objectUrl.searchParams.set("format", "json");

  const res1 = await fetchWithTimeout(objectUrl.toString());
  if (!res1.ok) {
    throw new Error(`Trakzee server (${base}) returned HTTP ${res1.status}`);
  }
  const text1 = await res1.text();
  const bus1 = extractBusLocation(text1, vehicleNo);
  if (bus1) return bus1;

  const apiError = extractTrakzeeError(text1);
  if (apiError) {
    throw new Error(
      `Trakzee (${base}): ${apiError}. If your school/company uses a custom Trakzee portal URL, enter it in Server URL.`
    );
  }

  throw new Error(
    `No bus coordinates found from ${base}. Response: ${text1.slice(0, 140)}`
  );
}

async function fetchTrakzeeLocation(body) {
  const {
    mode = "getObject",
    baseUrl = "",
    username = "",
    password = "",
    authCode = "",
    vehicleNo = "",
    trackingUrl = "",
    centerLat = 12.9716,
    centerLng = 77.5946,
  } = body;

  if (mode === "demo") {
    return getDemoBusLocation(Number(centerLat), Number(centerLng));
  }

  if (mode === "getObject") {
    return fetchTrakzeeLoginLocation(baseUrl, username, password, vehicleNo);
  }

  let response;
  if (mode === "getVehicleCurrentLocation") {
    const base = normalizeBaseUrl(baseUrl, DEFAULT_TRAKZEE_URL);
    const endpoint = `${base}/webservice?token=getVehicleCurrentLocation`;
    response = await fetchWithTimeout(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "auth-code": authCode,
      },
      body: JSON.stringify({ vehicle_no: vehicleNo }),
    });
  } else if (mode === "url") {
    const target = normalizeBaseUrl(trackingUrl);
    response = await fetchWithTimeout(target, {
      headers: { Accept: "application/json, text/plain, text/html" },
    });
  } else {
    throw new Error(`Unsupported tracking mode: ${mode}`);
  }

  if (!response.ok) {
    throw new Error(`Trakzee server returned HTTP ${response.status}`);
  }

  const text = await response.text();
  const bus = extractBusLocation(text, vehicleNo);
  if (!bus) {
    throw new Error(
      "Could not find latitude/longitude in Trakzee response. Check credentials, vehicle number, or URL."
    );
  }
  return bus;
}

function serveStatic(req, res) {
  const reqPath = (req.url || "/").split("?")[0];
  const relativePath = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
  const safePath = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, "");
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(err.code === "ENOENT" ? 404 : 500);
      res.end(err.code === "ENOENT" ? "Not found" : "Server error");
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    });
    res.end(content);
  });
}

function createServer() {
  return http.createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/api/bus-location") {
      try {
        const body = await readJsonBody(req);
        const bus = await fetchTrakzeeLocation(body);
        const centerLat = Number(body.centerLat);
        const centerLng = Number(body.centerLng);
        const radiusMeters = Number(body.radiusMeters) || 300;
        const geofence =
          Number.isFinite(centerLat) && Number.isFinite(centerLng)
            ? checkGeofence(bus.lat, bus.lng, centerLat, centerLng, radiusMeters)
            : null;
        console.log(`[bus-location] mode=${body.mode} ok vehicle=${bus.vehicleNo} lat=${bus.lat} lng=${bus.lng}`);
        sendJson(res, 200, { ok: true, bus, geofence });
      } catch (err) {
        console.error(`[bus-location] error: ${err.message}`);
        sendJson(res, 400, { ok: false, error: err.message });
      }
      return;
    }

    if (req.method === "GET" && req.url === "/api/health") {
      sendJson(res, 200, { ok: true, service: "trakzee-bus-alarm" });
      return;
    }

    serveStatic(req, res);
  });
}

if (require.main === module) {
  const server = createServer();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Trakzee Bus Alarm PWA running at http://localhost:${PORT}`);
  });
}

module.exports = { createServer };
