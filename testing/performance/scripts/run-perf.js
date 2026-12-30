#!/usr/bin/env node
/**
 * Controlled Load & Performance Runner for Mother's Hope (Local/Staging Only).
 * Executes gradual virtual-user profiles against http://localhost:3000 and writes JSON, CSV, and JUnit XML reports.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const REPORTS_DIR = path.join(__dirname, '..', 'reports');
fs.mkdirSync(REPORTS_DIR, { recursive: true });

if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(BASE_URL)) {
  console.error('SAFETY BLOCK: Performance runner only targets localhost/127.0.0.1.');
  process.exit(1);
}

const profiles = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'scenarios', 'profiles.json'), 'utf8')
).profiles;

function hitEndpoint(urlPath) {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const req = http.get(new URL(urlPath, BASE_URL), { timeout: 5000 }, (res) => {
      res.resume();
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, ms });
      });
    });
    req.on('error', () => {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      resolve({ ok: false, ms });
    });
  });
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

async function runProfile(profile) {
  const latencies = [];
  let errors = 0;
  const start = Date.now();

  const workers = Array.from({ length: profile.virtualUsers }, async () => {
    for (let i = 0; i < profile.requestsPerVU; i++) {
      const r1 = await hitEndpoint('/api/v1/health');
      const r2 = await hitEndpoint('/api/v1/emergency');
      [r1, r2].forEach((r) => {
        latencies.push(r.ms);
        if (!r.ok) errors++;
      });
    }
  });

  await Promise.all(workers);
  const durationMs = Date.now() - start;
  latencies.sort((a, b) => a - b);
  const totalRequests = latencies.length;
  const rps = Number(((totalRequests / durationMs) * 1000).toFixed(2));

  return {
    profile: profile.name,
    virtualUsers: profile.virtualUsers,
    totalRequests,
    errors,
    errorRatePct: Number(((errors / totalRequests) * 100).toFixed(2)),
    durationMs,
    throughputRps: rps,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
  };
}

async function main() {
  const results = [];
  for (const p of profiles) {
    results.push(await runProfile(p));
  }

  fs.writeFileSync(path.join(REPORTS_DIR, 'perf-report.json'), JSON.stringify({ baseUrl: BASE_URL, results }, null, 2));

  const csv = [
    'Profile,VirtualUsers,TotalRequests,Errors,ErrorRatePct,DurationMs,ThroughputRPS,P50Ms,P95Ms,P99Ms',
    ...results.map(
      (r) => `${r.profile},${r.virtualUsers},${r.totalRequests},${r.errors},${r.errorRatePct},${r.durationMs},${r.throughputRps},${r.p50Ms},${r.p95Ms},${r.p99Ms}`
    ),
  ];
  fs.writeFileSync(path.join(REPORTS_DIR, 'perf-report.csv'), csv.join('\n'));

  const junit = results
    .map(
      (r) =>
        `  <testcase classname="Performance" name="${r.profile} (${r.virtualUsers} VUs)">${
          r.p95Ms > 300 || r.errorRatePct > 1 ? `<failure message="SLA exceeded: p95=${r.p95Ms}ms, err=${r.errorRatePct}%"/>` : ''
        }</testcase>`
    )
    .join('\n');
  fs.writeFileSync(path.join(REPORTS_DIR, 'perf-junit.xml'), `<testsuite name="Performance" tests="${results.length}">\n${junit}\n</testsuite>`);

  console.log('Performance test summary:', JSON.stringify(results));
}

main();
