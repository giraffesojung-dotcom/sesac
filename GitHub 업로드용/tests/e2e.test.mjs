// 브라우저 검수 테스트 (기획서 9장 TC-01~16)
// 실행: npm run test:e2e   (개발용 의존성 playwright 필요: npm i -D playwright && npx playwright install chromium)
// 실제 카카오 쿼터를 쓰지 않도록 브라우저의 /api/* 요청을 가짜 응답으로 바꿔 끼운다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const SERVER = fileURLToPath(new URL('../server.js', import.meta.url));
const NOW = Date.parse('2026-12-20T10:00:00+09:00'); // 테스트 기준 현재 시각
const PLACES = [
  { id: 'gangnam', name: '강남역 2호선', address: '서울 강남구 강남대로 396', lat: 37.4979, lng: 127.0276 },
  { id: 'cityhall', name: '서울시청', address: '서울 중구 세종대로 110', lat: 37.5663, lng: 126.9779 },
  { id: 'hongdae', name: '홍대입구역 2호선', address: '서울 마포구 양화로 160', lat: 37.5572, lng: 126.9245 },
];

let browser;
let child;
let base;
test.before(async () => {
  const port = 5900 + Math.floor(Math.random() * 90);
  const env = { ...process.env, PORT: String(port) };
  delete env.KAKAO_REST_API_KEY;
  child = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => child.stdout.once('data', r));
  base = `http://127.0.0.1:${port}/`;
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
});
test.after(async () => { await browser?.close(); child?.kill(); });

/**
 * 페이지 열기. api: null이면 키 없는 실제 서버 응답 그대로, 객체면 가짜 응답.
 *  api.route(params) → { seconds, basis } | { status, error } | Promise
 */
async function open({ api = {}, onboarded = true, storage, geo } = {}) {
  const context = await browser.newContext({
    locale: 'ko-KR', timezoneId: 'Asia/Seoul', viewport: { width: 1280, height: 900 },
    ...(geo ? { geolocation: geo, permissions: ['geolocation'] } : {}),
  });
  const page = await context.newPage();
  await page.clock.install({ time: NOW });
  const calls = [];
  if (api) {
    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const q = Object.fromEntries(url.searchParams);
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
      calls.push({ path: url.pathname, q });
      if (url.pathname === '/api/health') return json({ service: 'appointment-calculator', enabled: true });
      if (url.pathname === '/api/places') return json({ places: PLACES.filter((p) => p.name.includes(q.q) || p.address.includes(q.q)) });
      if (url.pathname === '/api/reverse') return json({ address: '서울 중구 태평로1가 31' });
      if (url.pathname === '/api/route') {
        const r = await (api.route ? api.route(q) : { seconds: 2400, basis: 'current' });
        return r.error ? json({ error: r.error }, r.status || 502) : json(r);
      }
      return json({ error: { code: 'NOT_FOUND' } }, 404);
    });
  }
  const init = storage ?? (onboarded ? { base: 50, extra: 5, people: [0, -5, 10, 20, 10, 0], types: [-5, 0, 20, 30], home: null, mode: 0 } : null);
  if (init) await page.addInitScript((v) => { if (!localStorage.getItem('ready.kst.v2')) localStorage.setItem('ready.kst.v2', JSON.stringify(v)); }, init);
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector('#who button'));
  page.calls = calls;
  return page;
}

const text = (page, sel) => page.locator(sel).innerText();
const routeCalls = (page) => page.calls.filter((c) => c.path === '/api/route');
async function setHour(page, hhmm) {
  const [H, M] = hhmm.split(':').map(Number);
  await page.selectOption('#ampm', H >= 12 ? 'pm' : 'am');
  await page.selectOption('#hh', String(H % 12 || 12));
  await page.selectOption('#mm', String(M).padStart(2, '0'));
}
async function appointment(page, day, hour) {
  await page.fill('#day', day);
  await setHour(page, hour);
}
async function pick(page, input, query, name) {
  await page.fill(input, query);
  await page.clock.runFor(300); // 검색 입력 디바운스
  await page.locator(input).locator('xpath=..').locator('.suggest li', { hasText: name }).click();
}
async function manual(page, minutes) {
  await page.click('[data-tm=manual]');
  await page.fill('#travel', String(minutes));
}
const tick = (page) => page.clock.runFor(1100);

test('TC-01 최초 진입 시 기본 준비 시간 팝업 → 저장 후 계산기 진입', async () => {
  const page = await open({ onboarded: false });
  assert.ok(await page.locator('#onboard').evaluate((d) => d.open), '팝업이 열려야 함');
  assert.ok(await page.locator('#fields').evaluate((el) => el.inert), '설정 전 입력 잠금');
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#onboard').evaluate((d) => d.open), 'Esc로 닫히지 않음');
  await page.fill('#initial', '60');
  await page.click('#onboard .primary');
  assert.equal(await page.locator('#onboard').evaluate((d) => d.open), false);
  assert.equal(await page.locator('#fields').evaluate((el) => el.inert), false);
  assert.equal(await page.inputValue('#prep'), '60');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('ready.kst.v2')));
  assert.equal(saved.base, 60);
  await page.context().close();
});

test('TC-02 앱 재실행 시 마이 설정 유지', async () => {
  const page = await open({ onboarded: false });
  await page.fill('#initial', '65');
  await page.click('#onboard .primary');
  await page.click('#settings');
  await page.fill('#extra', '15');
  await page.click('#prefs .primary');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#who button'));
  assert.equal(await page.locator('#onboard').evaluate((d) => d.open), false, '재실행 시 팝업 없음');
  assert.equal(await page.inputValue('#prep'), '65');
  await appointment(page, '2026-12-20', '18:00');
  await manual(page, 40);
  assert.match(await text(page, '#timeline'), /여유 15분/);
  await page.context().close();
});

test('TC-03 필수값 일부 누락 시 결과 미노출', async () => {
  const page = await open();
  await page.fill('#day', '2026-12-20'); // 시간 미선택
  await manual(page, 40);
  assert.equal(await text(page, '#start'), '--:--');
  assert.match(await text(page, '#status'), /입력하면 준비 시작 시간을 알려드려요/);
  await setHour(page, '18:00');
  await page.fill('#travel', ''); // 이동 시간 누락
  assert.equal(await text(page, '#start'), '--:--');
  await page.context().close();
});

test('TC-04 5.1 예시 조건 → 준비 80분, 출발 17:15, 준비 시작 15:55', async () => {
  const page = await open();
  await page.locator('#who button', { hasText: '애인' }).click();
  await page.locator('#kind button', { hasText: '특별한 약속' }).click();
  await appointment(page, '2026-12-20', '18:00');
  await manual(page, 40);
  assert.equal(await page.inputValue('#prep'), '80');
  assert.equal(await text(page, '#start'), '15:55');
  const tl = await text(page, '#timeline');
  assert.match(tl, /출발\s*12\/20 17:15/);
  assert.match(tl, /예상 도착\s*12\/20 17:55/);
  await page.context().close();
});

test('TC-05 기본 50분, 가족, 가벼운 약속 → 준비 40분', async () => {
  const page = await open();
  await page.locator('#who button', { hasText: '가족' }).click();
  await page.locator('#kind button', { hasText: '가벼운 약속' }).click();
  assert.equal(await page.inputValue('#prep'), '40');
  await page.context().close();
});

test('TC-06 가중치 합산 결과가 음수면 준비 0분', async () => {
  const page = await open();
  await page.click('#settings');
  await page.fill('#base', '10');
  await page.fill('#p0', '-180');
  await page.click('#prefs .primary');
  assert.equal(await page.inputValue('#prep'), '0');
  assert.match(await text(page, '#who'), /친구\s*−180분/);
  await page.context().close();
});

test('TC-07 API 이동 시간 40분 1초 → 41분', async () => {
  const page = await open({ api: { route: () => ({ seconds: 2401, basis: 'current' }) } });
  await appointment(page, '2026-12-20', '18:00');
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '시청', '서울시청');
  await page.waitForFunction(() => /41분/.test(document.querySelector('#routeMsg').textContent));
  assert.match(await text(page, '#timeline'), /이동 41분 \(자동 조회\)/);
  assert.match(await text(page, '#routeMsg'), /현재 시각 기준/);
  assert.deepEqual(routeCalls(page)[0].q.mode, 'transit');
  await page.context().close();
});

test('TC-08 사람·약속 유형 변경 시 API 재호출 없이 준비 시간 재계산', async () => {
  const page = await open();
  await appointment(page, '2026-12-20', '18:00');
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '시청', '서울시청');
  await page.waitForFunction(() => /40분/.test(document.querySelector('#routeMsg').textContent));
  const before = routeCalls(page).length;
  await page.locator('#who button', { hasText: '소개팅 상대' }).click();
  await page.locator('#kind button', { hasText: '격식 있는 약속' }).click();
  assert.equal(await page.inputValue('#prep'), '100');
  assert.equal(await text(page, '#start'), '15:35');
  assert.equal(routeCalls(page).length, before);
  await page.context().close();
});

test('TC-09 도착지 변경 시 이전 결과 무효화 후 새 경로 조회', async () => {
  let release;
  const page = await open({
    api: { route: (q) => (q.toLng === '126.9245' ? new Promise((r) => { release = () => r({ seconds: 1800, basis: 'current' }); }) : { seconds: 2400, basis: 'current' }) },
  });
  await appointment(page, '2026-12-20', '18:00');
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '시청', '서울시청');
  await page.waitForFunction(() => document.querySelector('#start').textContent !== '--:--');
  await pick(page, '#destination', '홍대', '홍대입구역');
  assert.equal(await text(page, '#start'), '--:--', '이전 결과 무효화');
  assert.match(await text(page, '#routeMsg'), /확인하고 있어요/);
  await page.waitForFunction(() => typeof window !== 'undefined');
  release();
  await page.waitForFunction(() => /30분/.test(document.querySelector('#routeMsg').textContent));
  assert.equal(routeCalls(page).at(-1).q.toLng, '126.9245');
  await page.context().close();
});

test('TC-10 API 실패 후 이동 시간 직접 입력 → 입력 시간 기준 자동 계산', async () => {
  let fail = true;
  const page = await open({ api: { route: () => (fail ? { status: 502, error: { code: 'API', message: 'x' } } : { seconds: 1200, basis: 'current' }) } });
  await appointment(page, '2026-12-20', '18:00');
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '시청', '서울시청');
  await page.locator('#retry').waitFor();
  assert.match(await text(page, '#routeMsg'), /조회하지 못했어요/);
  assert.ok(await page.locator('#toManual').isVisible());
  await page.click('#toManual');
  await page.fill('#travel', '30');
  assert.equal(await text(page, '#start'), '16:35'); // 18:00 − 5 − 30 − 50
  assert.match(await text(page, '#timeline'), /이동 30분 \(직접 입력\)/);
  // 자동 조회로 돌아오면 다시 조회 (CAL-10)
  fail = false;
  await page.click('[data-tm=route]');
  await page.waitForFunction(() => /20분/.test(document.querySelector('#routeMsg').textContent));
  assert.equal(await page.inputValue('#travel'), '30', '직접 입력값은 그대로 보존');
  await page.context().close();
});

test('TC-11 약속 00:30, 준비 50, 이동 40, 여유 5 → 전날 22:55 준비 시작', async () => {
  const page = await open();
  await appointment(page, '2026-12-21', '00:30');
  await manual(page, 40);
  assert.equal(await text(page, '#start'), '22:55');
  assert.equal(await text(page, '#startDay'), '2026. 12. 20');
  assert.match(await text(page, '#timeline'), /준비 시작\s*12\/20 22:55/);
  await page.context().close();
});

test('TC-12 준비 시작·출발 시간 경과 시 상태 안내', async () => {
  const page = await open();
  await page.locator('#who button', { hasText: '애인' }).click();
  await page.locator('#kind button', { hasText: '특별한 약속' }).click();
  await appointment(page, '2026-12-20', '18:00'); // 준비 15:55, 출발 17:15
  await manual(page, 40);
  assert.match(await text(page, '#status'), /준비 시작까지 5시간 55분 남았어요/);
  assert.equal(await page.locator('#status.go, #status.late').count(), 0, '준비 전은 기본색');
  await page.clock.setSystemTime(Date.parse('2026-12-20T15:55:00+09:00'));
  await tick(page);
  assert.match(await text(page, '#status'), /^지금 바로 준비를 시작하세요!/);
  assert.equal(await page.locator('#status').evaluate((el) => getComputedStyle(el).color), 'rgb(29, 127, 70)', '준비 시작은 초록색');
  await page.clock.setSystemTime(Date.parse('2026-12-20T17:20:30+09:00'));
  await tick(page);
  assert.match(await text(page, '#status'), /예상 출발 시간이 \d+분 지났어요/);
  assert.equal(await page.locator('#status').evaluate((el) => getComputedStyle(el).color), 'rgb(180, 50, 67)', '출발 경과는 빨간색');
  assert.equal(await page.locator('#status.go').count(), 0);
  await page.context().close();
});

test('TC-13 과거 약속 일시 → 유효성 오류, 결과 미노출', async () => {
  const page = await open();
  await appointment(page, '2026-12-20', '09:00');
  await manual(page, 40);
  assert.match(await text(page, '#dateError'), /미래 일시를 선택해 주세요/);
  assert.equal(await text(page, '#start'), '--:--');
  assert.equal(await text(page, '#status'), '약속 시간을 다시 설정해 주세요.');
  await page.context().close();
});

test('TC-14 이전 API 응답이 늦게 도착해도 최신 입력 결과 유지', async () => {
  const page = await open({
    api: {
      route: (q) => (q.toLng === '126.9779'
        ? new Promise((r) => setTimeout(() => r({ seconds: 5940, basis: 'current' }), 800)) // 늦게 오는 이전 요청 (99분)
        : { seconds: 1200, basis: 'current' }), // 최신 요청 (20분)
    },
  });
  await appointment(page, '2026-12-20', '18:00');
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '시청', '서울시청');
  await pick(page, '#destination', '홍대', '홍대입구역');
  await page.waitForFunction(() => /20분/.test(document.querySelector('#routeMsg').textContent));
  await new Promise((r) => setTimeout(r, 1200)); // 이전 응답이 도착할 시간
  assert.match(await text(page, '#routeMsg'), /예상 이동 시간 20분/);
  assert.match(await text(page, '#timeline'), /이동 20분/);
  await page.context().close();
});

test('TC-15 위치 권한 거부 시 장소 검색·직접 입력 사용 가능', async () => {
  const page = await open();
  await page.click('#here');
  await page.waitForFunction(() => /위치 권한이 없어/.test(document.querySelector('#origin').closest('.place').querySelector('.addr').textContent));
  await appointment(page, '2026-12-20', '18:00');
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '시청', '서울시청');
  await page.waitForFunction(() => document.querySelector('#start').textContent !== '--:--');
  await manual(page, 25);
  assert.equal(await text(page, '#start'), '16:40');
  await page.context().close();
});

test('TC-16 준비 시간 수동 수정 후 사람 변경 → 자동 산정값 복원', async () => {
  const page = await open();
  await page.fill('#prep', '99');
  assert.equal(await text(page, '#source'), '직접 입력');
  await page.locator('#who button', { hasText: '애인' }).click();
  assert.equal(await page.inputValue('#prep'), '60');
  assert.equal(await text(page, '#source'), '자동 계산');
  await page.context().close();
});

// ---- 추가 확인 ----

test('현재 위치 허용 시 출발지로 사용하고 주소 표시', async () => {
  const page = await open({ geo: { latitude: 37.5665, longitude: 126.978 } });
  await page.click('#here');
  await page.waitForFunction(() => document.querySelector('#origin').value === '현재 위치');
  assert.match(await page.locator('#origin').locator('..').locator('.addr').innerText(), /태평로/);
  await page.context().close();
});

test('EX-04 같은 장소 → 확인 후 이동 시간 0분', async () => {
  const page = await open();
  await appointment(page, '2026-12-20', '18:00');
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '강남', '강남역');
  await page.locator('#same').waitFor();
  assert.equal(routeCalls(page).length, 0);
  await page.click('#same');
  assert.match(await text(page, '#timeline'), /이동 0분 \(같은 장소\)/);
  await page.context().close();
});

test('목록에서 고르지 않은 검색어는 유효한 장소가 아님', async () => {
  const page = await open();
  await page.fill('#origin', '아무데나');
  await page.locator('#destination').focus();
  assert.match(await page.locator('#origin').locator('..').locator('.addr').innerText(), /목록에서 장소를 선택해 주세요/);
  assert.equal(routeCalls(page).length, 0);
  await page.context().close();
});

test('자동차: 약속 일시 변경 시 재조회, 미래 예측 기준 안내', async () => {
  const page = await open({ api: { route: (q) => ({ seconds: 1800, basis: q.arriveBy !== '0' ? 'future' : 'current' }) } });
  await appointment(page, '2026-12-20', '18:00');
  await page.locator('#mode button', { hasText: '자동차' }).click();
  await pick(page, '#origin', '강남', '강남역');
  await pick(page, '#destination', '시청', '서울시청');
  await page.waitForFunction(() => /교통 예측 기준/.test(document.querySelector('#routeMsg').textContent));
  const n = routeCalls(page).length;
  await setHour(page, '19:00');
  await page.clock.runFor(700);
  await page.waitForFunction((k) => document.querySelector('#routeMsg').textContent.includes('예측'), n);
  assert.equal(routeCalls(page).length, n + 1);
  assert.equal(routeCalls(page).at(-1).q.arriveBy, String(Date.parse('2026-12-20T19:00:00+09:00')));
  await page.context().close();
});

test('기본 출발지: 검색어+ID만 저장하고 재실행 시 다시 검색해 복원', async () => {
  const page = await open();
  await page.click('#settings');
  await pick(page, '#home', '강남', '강남역');
  await page.click('#prefs .primary');
  assert.equal(await page.inputValue('#origin'), '강남역 2호선');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('ready.kst.v2')).home);
  assert.deepEqual(saved, { q: '강남', id: 'gangnam' });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#origin').value === '강남역 2호선');
  await page.context().close();
});

test('API 키 없음: 경로로 선택 시 선택 창 + 빨간 안내, 직접 입력 시 안내 없음', async () => {
  const page = await open({ api: null });
  await page.waitForFunction(() => document.querySelector('#origin').disabled);
  assert.ok(await page.locator('#manualBox').isVisible(), '기본은 직접 입력');
  assert.equal(await page.locator('#apiNote').isVisible(), false);
  await page.click('[data-tm=route]');
  assert.ok(await page.locator('#routeBox').isVisible(), '선택 창 노출');
  assert.ok(await page.locator('#apiNote').isVisible());
  assert.equal(await page.locator('#apiNote').evaluate((el) => getComputedStyle(el).color), 'rgb(180, 50, 67)');
  await page.click('[data-tm=manual]');
  assert.equal(await page.locator('#apiNote').isVisible(), false);
  await appointment(page, '2026-12-20', '18:00');
  await page.fill('#travel', '40');
  assert.equal(await text(page, '#start'), '16:25');
  await page.context().close();
});

test('타이틀과 새로고침: 설정은 유지하고 입력 초기화', async () => {
  const page = await open();
  assert.equal(await text(page, 'h1'), '약속 준비 시작 시간 계산기');
  await page.locator('#who button', { hasText: '애인' }).click();
  await setHour(page, '18:00');
  assert.equal(await page.inputValue('#hour'), '18:00');
  await Promise.all([page.waitForEvent('load'), page.click('#refresh')]);
  await page.waitForFunction(() => document.querySelector('#who button'));
  assert.equal(await page.inputValue('#hour'), '');
  assert.equal(await page.locator('#who [aria-pressed=true]').innerText(), '친구0분');
  assert.equal(await page.locator('#onboard').evaluate((d) => d.open), false, '설정 유지');
  await page.context().close();
});

test('선택 칩에 가중치 표기', async () => {
  const page = await open();
  assert.match(await text(page, '#who'), /가족\s*−5분/);
  assert.match(await text(page, '#kind'), /격식 있는 약속\s*\+30분/);
  await page.context().close();
});

test('일러스트: 결과 전 아침, 준비 시작 시간대에 따라 아침·해질녘·밤', async () => {
  const page = await open();
  const time = () => page.locator('#hero').getAttribute('data-time');
  assert.equal(await time(), 'morning');
  await page.fill('#day', '2026-12-21');
  await manual(page, 40);
  for (const [hour, want] of [['11:00', 'morning'], ['18:00', 'dusk'], ['23:00', 'night']]) {
    await setHour(page, hour);
    assert.equal(await time(), want, hour);
  }
  await page.context().close();
});

test('약속 시간 드롭다운: 오전/오후·시·분 → 24시간, 시만 고르면 정각', async () => {
  const page = await open();
  await page.selectOption('#ampm', 'am');
  await page.selectOption('#hh', '12');
  assert.equal(await page.inputValue('#mm'), '00');
  assert.equal(await page.inputValue('#hour'), '00:00', '오전 12시 = 자정');
  await page.selectOption('#ampm', 'pm');
  assert.equal(await page.inputValue('#hour'), '12:00', '오후 12시 = 정오');
  await page.selectOption('#hh', '6');
  await page.selectOption('#mm', '45');
  assert.equal(await page.inputValue('#hour'), '18:45');
  await page.selectOption('#hh', '');
  assert.equal(await page.inputValue('#hour'), '');
  await page.context().close();
});
