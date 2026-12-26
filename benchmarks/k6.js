import http from 'k6/http';

export const options = {
  vus: __ENV.SCENARIO === 'fast' ? 50 : 10,
  duration: '10s',
  summaryTrendStats: ['med', 'p(95)', 'p(99)'],
};

export default function () {
  http.get(`http://127.0.0.1:9100/${__ENV.SCENARIO}`);
}
