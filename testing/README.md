# Mother's Hope — Complete Software Testing Framework

An isolated, production-quality QA, Security, Performance, and CI/CD testing framework for the **Mother's Hope** Android app, Web portal, and shared Node.js backend.

## Directory Structure

```text
testing/
├── mobile/          # Appium Page Objects, capabilities & specs (MOB-001..300)
├── website/         # Playwright E2E suite, POM & HTML/JSON/JUnit reports (WEB-001..300)
├── security/        # Safe local security audit, ZAP/Semgrep/MobSF configs (SEC-001..300)
├── performance/     # k6 & Node controlled load runners + VU profiles (PERF-001..300)
├── test-data/       # Non-production fixtures
├── test-cases/      # Complete_Software_Testing_Suite.xlsx (1,200 cases) + generator
├── documentation/   # Architecture & defect log
└── README.md
```

## Prerequisites
- **Node.js 20+** (`C:\Program Files\nodejs\node.exe`)
- **Python 3.10+** with `openpyxl`, `pyyaml`, `requests` (for regenerating the Excel suite)
- **JDK 17 + Android SDK** (for building the Android APK)
- **Appium 2 + Android Emulator / Physical Device** (for executing mobile UI tests)

## Setup
```powershell
cd MothersHope\testing
npm install
npx playwright install chromium
```

## Running Tests
1. **Ensure Backend is running** on `http://localhost:3000`:
   ```powershell
   cd ..\backend
   node server.js
   ```
2. **Website E2E (Playwright):**
   ```powershell
   cd ..\testing
   npm run test:web
   ```
   Reports: `testing/website/reports/html/index.html`, `results.json`, `junit.xml`.
3. **Security Audit (Local Only):**
   ```powershell
   npm run test:security
   ```
   Reports: `testing/security/reports/security-report.json`, `security-report.csv`, `security-junit.xml`.
4. **Load & Performance (Controlled Local):**
   ```powershell
   npm run test:perf
   ```
   Reports: `testing/performance/reports/perf-report.json`, `perf-report.csv`, `perf-junit.xml`.
5. **Mobile Syntax & APK Build:**
   ```powershell
   npm run test:mobile:syntax
   ```
   Full Appium execution requires a running Appium server (`127.0.0.1:4723`) and an Android device/emulator matching `mobile/config/capabilities.json`.

## Excel Test Case Management
Open `testing/test-cases/Complete_Software_Testing_Suite.xlsx` (1,200 unique test cases across 5 worksheets with frozen headers, filters, dropdowns, conditional formatting, and formula-driven `Summary Dashboard`).
To regenerate:
```powershell
python testing/test-cases/generate_workbook.py
```

## GitHub Actions Workflows
Workflows are located in `.github/workflows/`:
- `mobile-tests.yml` — Builds debug APK and validates mobile Page Objects.
- `website-tests.yml` — Runs Playwright E2E against the backend and uploads reports.
- `security-tests.yml` — Weekly + manual (`workflow_dispatch`) security audit.
- `performance-tests.yml` — Manual (`workflow_dispatch`) controlled load benchmark.

## Known Limitations
- Mobile UI execution (`testing/mobile/tests/*.spec.js`) requires a physical Android device or AVD emulator + Appium server.
- BLE 10-hop mesh relay and physical GPS hardware require 2+ physical Android devices.
- Backend currently runs in `local-json-fallback` mode when PostgreSQL + PostGIS is not installed.
