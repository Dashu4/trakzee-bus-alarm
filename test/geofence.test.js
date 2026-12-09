const test = require("node:test");
const assert = require("node:assert/strict");
const {
  haversineDistanceMeters,
  checkGeofence,
  extractBusLocation,
} = require("../lib/geofence");
const { createServer } = require("../server");

test("haversineDistanceMeters computes accurate short-range distance", () => {
  // ~111.2 m per 0.001 deg latitude
  const dist = haversineDistanceMeters(12.9716, 77.5946, 12.9726, 77.5946);
  assert.ok(dist > 105 && dist < 118, `Unexpected distance: ${dist}`);
});

test("checkGeofence detects inside vs outside circle", () => {
  const inside = checkGeofence(12.9718, 77.5946, 12.9716, 77.5946, 300);
  assert.equal(inside.inside, true);
  assert.ok(inside.distanceMeters < 50);

  const outside = checkGeofence(12.9816, 77.5946, 12.9716, 77.5946, 300);
  assert.equal(outside.inside, false);
  assert.ok(outside.distanceMeters > 1000);
});

test("extractBusLocation parses Trakzee getVehicleCurrentLocation payload", () => {
  const payload = {
    status: 1,
    data: [
      {
        vehicleNumber: "KA-01-BUS-9",
        latitude: 22.3039,
        longitude: 70.8022,
        speed: "42.0",
        location: "Main Road",
        timestamp: "2026-12-08 17:00:00",
      },
    ],
  };
  const res = extractBusLocation(payload);
  assert.equal(res.lat, 22.3039);
  assert.equal(res.lng, 70.8022);
  assert.equal(res.vehicleNo, "KA-01-BUS-9");
});

test("extractBusLocation parses Trakzee getObject payload with lattitude typo and vehicle filter", () => {
  const payload = {
    root: {
      detaildata: [
        { Vehicle_No: "BUS-1", lattitude: "12.9000", longitude: "77.5000" },
        { Vehicle_No: "BUS-2", lattitude: "12.9716", longitude: "77.5946", Speed: "28" },
      ],
    },
  };
  const res = extractBusLocation(payload, "bus-2");
  assert.equal(res.lat, 12.9716);
  assert.equal(res.lng, 77.5946);
  assert.equal(res.vehicleNo, "BUS-2");
  assert.equal(res.speed, "28");
});

test("extractBusLocation parses LiveTrackingDashBoardMicroService root[][] payload", () => {
  const payload = {
    root: [
      [
        {
          vehicleno: "KA20AB3781-ROUTE-26",
          latitude: 13.342926,
          longitude: 74.771321,
          speed: "0",
          location: "At Anandathirtha Vidyalaya Campus",
        },
      ],
    ],
  };
  const res = extractBusLocation(payload);
  assert.equal(res.lat, 13.342926);
  assert.equal(res.lng, 74.771321);
  assert.equal(res.vehicleNo, "KA20AB3781-ROUTE-26");
});

test("extractBusLocation falls back to regex on HTML/JS share pages", () => {
  const html = `<script>var busPos = { latitude: 13.0827, longitude: 80.2707 };</script>`;
  const res = extractBusLocation(html, "SchoolBus");
  assert.equal(res.lat, 13.0827);
  assert.equal(res.lng, 80.2707);
});

test("HTTP server /api/health and /api/bus-location demo mode work", async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    const busRes = await fetch(`http://127.0.0.1:${port}/api/bus-location`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "demo",
        centerLat: 12.9716,
        centerLng: 77.5946,
        radiusMeters: 300,
      }),
    });
    assert.equal(busRes.status, 200);
    const busJson = await busRes.json();
    assert.equal(busJson.ok, true);
    assert.equal(busJson.bus.vehicleNo, "BUS-DEMO-01");
    assert.equal(typeof busJson.geofence.distanceMeters, "number");
  } finally {
    server.close();
  }
});
