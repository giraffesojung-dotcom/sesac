// 약속시간 계산기 — 계산·검증 순수 로직 (DOM·네트워크 없음, 단위 테스트 대상)
// 시간대는 MVP 기준 한국 표준시(KST, UTC+9) 고정.

export const MINUTE = 60000;
const KST = 9 * 60 * MINUTE;

export const PEOPLE = ['친구', '가족', '애인', '소개팅 상대', '직장 동료 / 업무 관계자', '기타'];
export const TYPES = ['가벼운 약속', '일반 약속', '특별한 약속', '격식 있는 약속'];
export const MODES = ['대중교통', '자동차', '도보'];
export const MODE_IDS = ['transit', 'car', 'walk'];

export function defaultConfig() {
  return { base: 50, extra: 5, people: [0, -5, 10, 20, 10, 0], types: [-5, 0, 20, 30], home: null, mode: 0 };
}

const stepped = (v, min, max, step) => Number.isInteger(v) && v >= min && v <= max && (v - min) % step === 0;

/** 저장된 설정 검증. 형식이 하나라도 틀리면 null (최초 설정부터 다시). */
export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const w = (v) => stepped(v, -180, 180, 5);
  const ok = stepped(raw.base, 10, 180, 5) && stepped(raw.extra, 0, 60, 5)
    && Array.isArray(raw.people) && raw.people.length === PEOPLE.length && raw.people.every(w)
    && Array.isArray(raw.types) && raw.types.length === TYPES.length && raw.types.every(w)
    && Number.isInteger(raw.mode) && MODES[raw.mode] !== undefined;
  if (!ok) return null;
  // 기본 출발지는 카카오 정책상 장소 데이터 대신 '검색어 + 장소 ID'만 저장한다.
  const h = raw.home;
  const home = h && typeof h.q === 'string' && h.q.trim() && typeof h.id === 'string' ? { q: h.q.trim(), id: h.id } : null;
  return { base: raw.base, extra: raw.extra, people: [...raw.people], types: [...raw.types], home, mode: raw.mode };
}

/** CAL-01·02: 준비 필요 시간 = max(0, 기본 + 사람 가중치 + 약속 유형 가중치) */
export const prepMinutes = (cfg, person, type) => Math.max(0, cfg.base + cfg.people[person] + cfg.types[type]);

/** CAL-03: API 이동 시간(초)은 분 단위로 올림 */
export function secondsToMinutes(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.ceil(Math.round(seconds * 1000) / MINUTE);
}

/** CAL-08: 직접 입력은 0~1440분 정수. 아니면 null */
export function parseMinutes(text) {
  const s = String(text ?? '').trim();
  if (!/^\d{1,4}$/.test(s)) return null;
  const v = Number(s);
  return v <= 1440 ? v : null;
}

/** 5장 계산식 */
export function schedule(at, prep, travel, extra) {
  const arrival = at - extra * MINUTE;
  const leave = arrival - travel * MINUTE;
  const start = leave - prep * MINUTE;
  return { start, leave, arrival, at };
}

// ---- KST 날짜·시각 ----
const iso = (t) => new Date(t + KST).toISOString();
export const date = (t) => iso(t).slice(0, 10);
export const clock = (t) => iso(t).slice(11, 16);
export const short = (t) => date(t).slice(5).replace('-', '/');

/** 'YYYY-MM-DD' + 'HH:MM'(KST) → epoch ms. 형식이 틀리면 NaN */
export const kstToEpoch = (day, hour) => (/^\d{4}-\d{2}-\d{2}$/.test(day) && /^\d{2}:\d{2}$/.test(hour) ? Date.parse(`${day}T${hour}:00+09:00`) : NaN);

export function duration(ms) {
  const n = Math.ceil(Math.abs(ms) / MINUTE);
  return (n >= 60 ? Math.floor(n / 60) + '시간 ' : '') + (n % 60) + '분';
}

/** 준비 시작 시각(KST)의 시간대: 05~11시 아침, 12~17시 해질녘, 그 외 밤 (제안 기준) */
export function timeOfDay(t) {
  const h = Number(clock(t).slice(0, 2));
  return h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 18 ? 'dusk' : 'night';
}

/** 가중치 표기: +10분, −5분, 0분 */
export const formatWeight = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + '분';

/**
 * 8장 상태 안내. 우선순위: 약속 경과 > 출발 경과 > 준비 시작 경과 > 준비 시작 전.
 * 시각이 정확히 같으면 해당 단계의 시작 안내(>=).
 */
export function statusMessage(now, s) {
  if (now >= s.at) return '약속 시간을 다시 설정해 주세요.';
  if (now >= s.leave) return now - s.leave < MINUTE ? '지금 출발하세요.' : '예상 출발 시간이 ' + duration(now - s.leave) + ' 지났어요.';
  if (now >= s.start) return '지금 바로 준비를 시작하세요!' + (now - s.start >= MINUTE ? ' 준비 시작 후 ' + duration(now - s.start) + ' 경과' : '');
  return '준비 시작까지 ' + duration(s.start - now) + ' 남았어요.';
}

/** EX-04: 같은 장소 ID이거나 30m 이내면 같은 장소로 본다 (제안 정책) */
export function isSamePlace(a, b) {
  if (!a || !b) return false;
  if (a.id && a.id === b.id) return true;
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h)) <= 30;
}
