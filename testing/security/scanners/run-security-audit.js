#!/usr/bin/env node
/**
 * Safe, Controlled Security & Vulnerability Audit Runner for Mother's Hope.
 * Targets ONLY local/staging backend (default: http://localhost:3000) and local source files.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const REPORTS_DIR = path.join(__dirname, '..', 'reports');
fs.mkdirSync(REPORTS_DIR, { recursive: true });

if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(BASE_URL)) {
  console.error('SAFETY BLOCK: Security audit only runs against localhost/127.0.0.1.');
  process.exit(1);
}

function request(method, urlPath, body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlPath, BASE_URL);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
        timeout: 5000,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runAudit() {
  const start = Date.now();
  const results = [];

  const record = (id, name, status, severity, evidence, recommendation) => {
    results.push({ id, name, status, severity, evidence, recommendation });
  };

  // 1. Security Headers Check
  try {
    const res = await request('GET', '/api/v1/health');
    const missing = ['x-content-type-options', 'x-frame-options', 'content-security-policy'].filter(
      (h) => !res.headers[h]
    );
    record(
      'SEC-HDR-001',
      'OWASP Secure HTTP Headers',
      missing.length === 0 ? 'PASSED' : 'FAILED',
      'Medium',
      missing.length ? `Missing headers: ${missing.join(', ')}` : 'All checked headers present',
      'Add helmet() middleware in Express to enforce CSP, X-Frame-Options, and X-Content-Type-Options.'
    );

    const corsHeader = res.headers['access-control-allow-origin'];
    record(
      'SEC-CORS-001',
      'CORS Origin Restriction',
      corsHeader === '*' ? 'FAILED' : 'PASSED',
      'Medium',
      `Access-Control-Allow-Origin: ${corsHeader || 'none'}`,
      'Restrict CORS origin to trusted web domains in production.'
    );
  } catch (err) {
    record('SEC-HDR-001', 'OWASP Secure HTTP Headers', 'BLOCKED', 'Medium', err.message, 'Start backend first.');
  }

  // 2. Auth Token Enforcement Check
  try {
    const res = await request('GET', '/api/v1/auth/me', null, { Authorization: 'Bearer invalid-forged-token' });
    record(
      'SEC-AUTH-001',
      'Forged Bearer Token Rejection',
      res.status === 401 ? 'PASSED' : 'FAILED',
      'Critical',
      `GET /api/v1/auth/me returned HTTP ${res.status}`,
      'Ensure protected endpoints reject invalid Bearer tokens with 401.'
    );
  } catch (err) {
    record('SEC-AUTH-001', 'Forged Bearer Token Rejection', 'BLOCKED', 'Critical', err.message, 'Start backend first.');
  }

  // 3. Invalid Login Check
  try {
    const res = await request('POST', '/api/v1/auth/login', {
      email: "' OR '1'='1",
      password: 'invalid',
    });
    record(
      'SEC-INJ-001',
      'SQLi Probe on Login Email',
      res.status === 401 ? 'PASSED' : 'FAILED',
      'Critical',
      `POST /api/v1/auth/login SQLi probe returned HTTP ${res.status}`,
      'Keep parameterized queries and strict email normalization.'
    );
  } catch (err) {
    record('SEC-INJ-001', 'SQLi Probe on Login Email', 'BLOCKED', 'Critical', err.message, 'Start backend first.');
  }

  // 4. Static Check: AndroidManifest cleartext traffic
  const manifestPath = path.resolve(__dirname, '..', '..', '..', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    const xml = fs.readFileSync(manifestPath, 'utf8');
    const hasCleartext = xml.includes('android:usesCleartextTraffic="true"');
    record(
      'SEC-MOB-001',
      'Android Cleartext Traffic Flag',
      hasCleartext ? 'FAILED' : 'PASSED',
      'Medium',
      hasCleartext ? 'usesCleartextTraffic="true" found in AndroidManifest.xml (dev setting)' : 'Cleartext disabled',
      'Set usesCleartextTraffic="false" and use HTTPS/WSS before production release.'
    );
  }

  // 5. Dependency Audit (npm audit on backend)
  try {
    const backendDir = path.resolve(__dirname, '..', '..', '..', 'backend');
    const npmBin = process.platform === 'win32' ? 'C:\\Program Files\\nodejs\\npm.cmd' : 'npm';
    const out = execSync(`"${npmBin}" audit --json`, { cwd: backendDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const audit = JSON.parse(out);
    const vulns = audit.metadata?.vulnerabilities || {};
    const highOrCrit = (vulns.high || 0) + (vulns.critical || 0);
    record(
      'SEC-DEP-001',
      'Backend npm Dependency Audit',
      highOrCrit === 0 ? 'PASSED' : 'FAILED',
      'High',
      `Vulnerabilities: ${JSON.stringify(vulns)}`,
      'Run npm audit fix for any high/critical advisories.'
    );
  } catch (err) {
    record('SEC-DEP-001', 'Backend npm Dependency Audit', 'FAILED', 'High', 'Audit exited non-zero (review advisories)', 'Run npm audit in backend/.');
  }

  const durationMs = Date.now() - start;
  const summary = {
    total: results.length,
    passed: results.filter((r) => r.status === 'PASSED').length,
    failed: results.filter((r) => r.status === 'FAILED').length,
    blocked: results.filter((r) => r.status === 'BLOCKED').length,
    durationMs,
    results,
  };

  fs.writeFileSync(path.join(REPORTS_DIR, 'security-report.json'), JSON.stringify(summary, null, 2));

  const csvRows = ['ID,Name,Status,Severity,Evidence,Recommendation', ...results.map((r) => `"${r.id}","${r.name}","${r.status}","${r.severity}","${r.evidence.replace(/"/g, '""')}","${r.recommendation.replace(/"/g, '""')}"`)];
  fs.writeFileSync(path.join(REPORTS_DIR, 'security-report.csv'), csvRows.join('\n'));

  const junitCases = results
    .map((r) => `  <testcase classname="SecurityAudit" name="${r.id}: ${r.name}">${r.status === 'FAILED' ? `<failure message="${r.evidence}"/>` : ''}</testcase>`)
    .join('\n');
  fs.writeFileSync(
    path.join(REPORTS_DIR, 'security-junit.xml'),
    `<testsuite name="SecurityAudit" tests="${results.length}" failures="${summary.failed}">\n${junitCases}\n</testsuite>`
  );

  console.log(`Security audit completed in ${durationMs}ms: ${summary.passed} passed, ${summary.failed} failed, ${summary.blocked} blocked.`);
}

runAudit();
