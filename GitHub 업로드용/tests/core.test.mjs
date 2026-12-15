// 계산·검증 로직 단위 테스트 (기획서 9장 검수 기준 중 계산 관련)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultConfig, normalizeConfig, prepMinutes, secondsToMinutes, parseMinutes, schedule,
  kstToEpoch, clock, date, statusMessage, formatWeight, isSamePlace, timeOfDay, MINUTE,
} from '../public/js/core.js';

const cfg = defaultConfig();

test('TC-04 5.1 예시: 준비 80분, 출발 17:15, 준비 시작 15:55, 도착 17:55', () => {
  const prep = prepMinutes(cfg, 2, 2); // 애인 +10, 특별한 약속 +20
  assert.equal(prep, 80);
  const s = schedule(kstToEpoch('2026-12-20', '18:00'), prep, 40, 5);
  assert.equal(clock(s.leave), '17:15');
  assert.equal(clock(s.start), '15:55');
  assert.equal(clock(s.arrival), '17:55');
});

test('TC-05 기본 50분 + 가족 −5 + 가벼운 약속 −5 = 40분', () => {
  assert.equal(prepMinutes(cfg, 1, 0), 40);
});

test('TC-06 가중치 합산이 음수면 0분', () => {
  assert.equal(prepMinutes({ ...cfg, base: 10, people: [-180, 0, 0, 0, 0, 0] }, 0, 0), 0);
});

test('TC-07 API 이동 시간 40분 1초 → 41분 (분 단위 올림)', () => {
  assert.equal(secondsToMinutes(40 * 60 + 1), 41);
  assert.equal(secondsToMinutes(40 * 60), 40);
  assert.equal(secondsToMinutes(0), 0);
});

test('TC-11 약속 00:30, 준비 50, 이동 40, 여유 5 → 전날 22:55 준비 시작', () => {
  const s = schedule(kstToEpoch('2026-12-21', '00:30'), 50, 40, 5);
  assert.equal(date(s.start), '2026-12-20');
  assert.equal(clock(s.start), '22:55');
});

test('TC-12 상태 우선순위와 정각 처리', () => {
  const s = schedule(kstToEpoch('2026-12-20', '18:00'), 80, 40, 5);
  assert.match(statusMessage(s.start - 30 * MINUTE, s), /준비 시작까지 30분 남았어요/);
  assert.equal(statusMessage(s.start, s), '지금 바로 준비를 시작하세요!');
  assert.match(statusMessage(s.start + 10 * MINUTE, s), /준비 시작 후 10분 경과/);
  assert.equal(statusMessage(s.leave, s), '지금 출발하세요.');
  assert.equal(statusMessage(s.leave + 5 * MINUTE, s), '예상 출발 시간이 5분 지났어요.');
  assert.equal(statusMessage(s.at, s), '약속 시간을 다시 설정해 주세요.');
});

test('CAL-08 직접 입력은 0~1440 정수만', () => {
  assert.equal(parseMinutes('0'), 0);
  assert.equal(parseMinutes('1440'), 1440);
  for (const bad of ['', '1441', '-1', '4.5', 'abc', ' ']) assert.equal(parseMinutes(bad), null, bad);
});

test('설정 검증: 범위·단위를 벗어나면 null, 기본 출발지는 검색어+ID만 유지', () => {
  assert.deepEqual(normalizeConfig({ ...cfg }), cfg);
  assert.equal(normalizeConfig({ ...cfg, base: 7 }), null);
  assert.equal(normalizeConfig({ ...cfg, people: [0, 0, 0, 0, 0, 185] }), null);
  const c = normalizeConfig({ ...cfg, home: { q: '강남역', id: '21160803', lat: 1, lng: 2, name: 'x' } });
  assert.deepEqual(c.home, { q: '강남역', id: '21160803' });
});

test('가중치 표기', () => {
  assert.equal(formatWeight(10), '+10분');
  assert.equal(formatWeight(-5), '−5분');
  assert.equal(formatWeight(0), '0분');
});

test('EX-04 같은 장소: 같은 ID 또는 30m 이내', () => {
  assert.ok(isSamePlace({ id: 'a', lat: 37.5, lng: 127 }, { id: 'a', lat: 0, lng: 0 }));
  assert.ok(isSamePlace({ id: 'here', lat: 37.5, lng: 127 }, { id: 'b', lat: 37.5001, lng: 127 }));
  assert.ok(!isSamePlace({ id: 'a', lat: 37.5, lng: 127 }, { id: 'b', lat: 37.501, lng: 127 }));
});

test('준비 시작 시간대: 05~11시 아침, 12~17시 해질녘, 그 외 밤', () => {
  const t = (h) => kstToEpoch('2026-12-20', h);
  assert.equal(timeOfDay(t('05:00')), 'morning');
  assert.equal(timeOfDay(t('11:59')), 'morning');
  assert.equal(timeOfDay(t('12:00')), 'dusk');
  assert.equal(timeOfDay(t('17:59')), 'dusk');
  assert.equal(timeOfDay(t('18:00')), 'night');
  assert.equal(timeOfDay(t('04:59')), 'night');
});
