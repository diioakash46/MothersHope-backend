# Architecture Summary & Documented Findings

## Detected Project Architecture
- **Mobile App (`MothersHope/app`):** Native Android (Java + Kotlin + XML), Gradle 9.1.0, AGP 9.0.1, MinSDK 26 / TargetSDK 34. Uses `osmdroid` for maps, `FusedLocationProviderClient` for GPS, `OkHttp` + `Retrofit` for REST, `WebSocketManager` for WS, `BLEMeshService` for 10-hop offline mesh, and Firebase (Auth/Messaging/Analytics/Database).
- **Backend (`MothersHope/backend/server.js`):** Node.js + Express + `ws` WebSocket + `pg` (PostgreSQL/PostGIS with automatic `data.json` fallback when PostgreSQL is unavailable).
- **Website (`MothersHope/backend/public/`):** HTML5 + CSS3 + Vanilla JS + Leaflet (OpenStreetMap), served on `http://localhost:3000` by the same Express backend.

## Documented Findings / Defects (Observed Without Modifying App Logic)
1. **Android `usesCleartextTraffic="true"`:** Enabled in `AndroidManifest.xml` for local `http://10.58.122.77:3000` development; must be disabled (`false`) with HTTPS/WSS before production.
2. **Missing HTTP Security Headers & Rate Limiting:** Express server does not yet use `helmet` or `express-rate-limit` on `/api/v1/auth/login`.
3. **Permissive CORS (`app.use(cors())`):** Allows all origins in development; should be restricted in production.
4. **No Git Repository Initialized:** Workspace has no `.git` directory or configured GitHub remote yet.
