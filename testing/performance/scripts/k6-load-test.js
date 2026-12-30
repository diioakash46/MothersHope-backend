import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '15s', target: 5 },
    { duration: '30s', target: 20 },
    { duration: '15s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

export default function () {
  const health = http.get(`${BASE_URL}/api/v1/health`);
  check(health, { 'health status 200': (r) => r.status === 200 });

  const alerts = http.get(`${BASE_URL}/api/v1/emergency`);
  check(alerts, { 'alerts status 200': (r) => r.status === 200 });

  sleep(1);
}
