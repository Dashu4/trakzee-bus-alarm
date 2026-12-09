# Trakzee Bus Geo-Alarm

Mobile-friendly PWA that tracks a bus via Trakzee (Uffizio) and triggers a loud sound alarm + push notification + vibration when the bus enters your custom geolocation circle.

## Features
- Interactive Leaflet map to place your alert circle center (tap map or use device GPS) and set radius (50 m – 5,000 m).
- **Trakzee Login** integration (`UserLogin` → `generateNewJWTToken` → `LiveTrackingDashBoardMicroService/api/livetracking`) plus Demo Bus Simulator, Auth-Code API, and Custom URL modes.
- Web Audio API alarm synthesizer (*Emergency Siren*, *School Bus Bell*, *Gentle Chime*) with **Test Sound**, **Wake Lock**, and Light/Dark theme toggle.
- Zero external runtime dependencies (pure Node.js `http` + built-in `fetch`).

## Run Locally
```bash
npm start
# Open http://localhost:3080
```

Run tests:
```bash
npm test
```

## Hosting Note
GitHub Pages only serves static HTML/CSS/JS and cannot run `server.js` (the Node.js Trakzee proxy). To host this full app online from your GitHub repo:
- **Render / Railway / Fly.io:** Connect this GitHub repository as a Node.js Web Service with build command `npm test` (optional) and start command `npm start`. It automatically binds to `0.0.0.0` on `process.env.PORT || 3080`.
