// 서버 프록시 테스트: 가짜 카카오 서버를 띄워 요청 형식·응답 변환·오류 처리를 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../server.js', import.meta.url));
const seen = [];
let transitBody = { status: 'OK', routes: [{ properties: { totalTime: 2401 } }, { properties: { totalTime: 3000 } }] };

const fake = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  seen.push({ path: url.pathname, q: Object.fromEntries(url.searchParams), auth: req.headers.authorization });
  const json = (b, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  if (url.pathname === '/v2/local/search/keyword.json') {
    return json({ documents: [{ id: '1', place_name: '강남역 2호선', road_address_name: '서울 강남구 강남대로 396', address_name: '', x: '127.0276', y: '37.4979' }] });
  }
  if (url.pathname === '/v2/local/geo/coord2address.json') return json({ documents: [{ road_address: null, address: { address_name: '서울 중구 태평로1가 31' } }] });
  if (url.pathname === '/v2/routing/publictraffic') return json(transitBody);
  if (url.pathname === '/v2/routing/walk') return json({ status: 'OK', route: { properties: { totalTime: 600 } } });
  if (url.pathname === '/v1/directions') return json({ routes: [{ result_code: 0, summary: { duration: 1800 } }, { result_code: 0, summary: { duration: 1500 } }] });
  if (url.pathname === '/v1/future/directions') return json({ routes: [{ result_code: 0, summary: { duration: 2100 } }] });
  json({}, 404);
});

let base;
let child;
test.before(async () => {
  await new Promise((r) => fake.listen(0, r));
  const host = `http://127.0.0.1:${fake.address().port}`;
  const port = 5600 + Math.floor(Math.random() * 300);
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: String(port), KAKAO_REST_API_KEY: 'test-key', KAKAO_DAPI_HOST: host, KAKAO_NAVI_HOST: host },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => child.stdout.once('data', r));
  base = `http://127.0.0.1:${port}`;
});
test.after(() => { child.kill(); fake.close(); });

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
const route = (mode, extra = '') => get(`/api/route?mode=${mode}&fromLat=37.5&fromLng=127&toLat=37.56&toLng=126.97${extra}`);

test('health: 키가 있으면 enabled', async () => {
  const { body } = await get('/api/health');
  assert.equal(body.enabled, true);
  assert.equal(JSON.stringify(body).includes('test-key'), false, '키가 응답에 노출되면 안 됨');
});

test('장소 검색: 카카오 응답을 이름·주소·좌표로 변환하고 키는 서버 헤더로만 전달', async () => {
  const { body } = await get('/api/places?q=' + encodeURIComponent('강남역'));
  assert.deepEqual(body.places[0], { id: '1', name: '강남역 2호선', address: '서울 강남구 강남대로 396', lat: 37.4979, lng: 127.0276 });
  assert.equal(seen.at(-1).auth, 'KakaoAK test-key');
});

test('현재 위치 주소: 도로명이 없으면 지번 주소', async () => {
  const { body } = await get('/api/reverse?atLat=37.56&atLng=126.97');
  assert.equal(body.address, '서울 중구 태평로1가 31');
});

test('대중교통: x=경도, y=위도로 요청하고 최단 경로(초) 반환, 현재 기준', async () => {
  const { body } = await route('transit');
  assert.deepEqual(body, { seconds: 2401, basis: 'current' });
  assert.deepEqual(seen.at(-1).q, { start_x: '127', start_y: '37.5', end_x: '126.97', end_y: '37.56' });
});

test('대중교통: 결과 없음 → NO_ROUTE, 같은 지점 → SAME', async () => {
  transitBody = { status: 'NO_RESULTS' };
  let r = await route('transit');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'NO_ROUTE');
  transitBody = { status: 'EQUAL_POINTS' };
  r = await route('transit');
  assert.equal(r.body.error.code, 'SAME');
});

test('도보: route.properties.totalTime', async () => {
  assert.deepEqual((await route('walk')).body, { seconds: 600, basis: 'current' });
});

test('자동차: 약속 시각이 없으면 현재 기준 최단 경로', async () => {
  assert.deepEqual((await route('car')).body, { seconds: 1500, basis: 'current' });
});

test('자동차: 약속 시각이 있으면 역산한 출발 시각으로 미래 운행 정보 조회', async () => {
  const at = Date.parse('2030-01-01T18:00:00+09:00');
  const { body } = await route('car', `&arriveBy=${at}&buffer=5`);
  assert.deepEqual(body, { seconds: 2100, basis: 'future' });
  // 18:00 − 여유 5분 − 현재 소요 25분 = 17:30
  assert.equal(seen.at(-1).q.departure_time, '203001011730');
});

test('잘못된 좌표·교통수단은 400', async () => {
  assert.equal((await get('/api/route?mode=car&fromLat=abc&fromLng=1&toLat=1&toLng=1')).status, 400);
  assert.equal((await route('bike')).status, 400);
});

test('정적 파일은 허용 목록만 제공', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/server.js')).status, 404);
  assert.equal((await fetch(base + '/lib/kakao.js')).status, 404);
  assert.equal((await fetch(base + '/css/styles.css')).status, 200);
  assert.equal((await fetch(base + '/.env')).status, 404);
});

test('Vercel 함수 api/index.js: rewrite 의 ?path= 로 라우팅', async () => {
  const { default: fn } = await import('../api/index.js');
  const saved = { ...process.env };
  Object.assign(process.env, { KAKAO_REST_API_KEY: 'test-key', KAKAO_DAPI_HOST: `http://127.0.0.1:${fake.address().port}` });
  try {
    let r = await fn.fetch(new Request('https://app.vercel.app/api?path=health'));
    assert.equal((await r.json()).enabled, true);
    r = await fn.fetch(new Request('https://app.vercel.app/api?path=places&q=' + encodeURIComponent('강남')));
    assert.equal((await r.json()).places[0].name, '강남역 2호선');
    r = await fn.fetch(new Request('https://app.vercel.app/api?path=nope'));
    assert.equal(r.status, 404);
  } finally {
    process.env = saved;
  }
});

test('키가 없으면 health 는 enabled:false, 나머지는 NOT_CONFIGURED', async () => {
  const { handleApi } = await import('../lib/kakao.js');
  let r = await handleApi(new Request('http://x/api/health'), {});
  assert.equal((await r.json()).enabled, false);
  r = await handleApi(new Request('http://x/api/places?q=a'), {});
  assert.equal(r.status, 501);
});
