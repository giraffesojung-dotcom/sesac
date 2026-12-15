// 서버(/api/*) 호출. 카카오 키는 서버에만 있고, 브라우저는 이 프록시만 부른다.

export class ApiError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code; // NETWORK | NO_ROUTE | SAME | QUOTA | API | NOT_CONFIGURED | BAD_REQUEST
  }
}

async function get(path, signal) {
  let res;
  try {
    res = await fetch(path, { signal, headers: { Accept: 'application/json' } });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError('NETWORK', '네트워크 연결을 확인해 주세요.');
  }
  let body = null;
  try { body = await res.json(); } catch { /* 아래에서 처리 */ }
  if (!res.ok || !body) throw new ApiError(body?.error?.code || 'API', body?.error?.message);
  return body;
}

const qs = (o) => new URLSearchParams(o).toString();

export const api = {
  /** 서버가 없거나(file://) 키가 없으면 enabled:false */
  async health() {
    try {
      const b = await get('api/health');
      return b.service === 'appointment-calculator' ? b : { enabled: false };
    } catch {
      return { enabled: false };
    }
  },
  places: (q, signal) => get('api/places?' + qs({ q }), signal).then((b) => b.places || []),
  reverse: (at, signal) => get('api/reverse?' + qs({ atLat: at.lat, atLng: at.lng }), signal).then((b) => b.address || ''),
  route: ({ mode, from, to, arriveBy = 0, buffer = 0 }, signal) =>
    get('api/route?' + qs({ mode, fromLat: from.lat, fromLng: from.lng, toLat: to.lat, toLng: to.lng, arriveBy, buffer }), signal),
};

// 같은 key의 요청은 마지막 것만 유효하다. 이전 요청은 취소하고, 늦게 도착해도 무시한다. (7.1, TC-14)
const slots = new Map();
export function latest(key, run) {
  slots.get(key)?.abort();
  const ctrl = new AbortController();
  slots.set(key, ctrl);
  const mine = () => slots.get(key) === ctrl;
  return run(ctrl.signal).then(
    (v) => (mine() ? { value: v } : null),
    (e) => { if (!mine() || e.name === 'AbortError') return null; throw e; },
  );
}
export function cancel(key) {
  slots.get(key)?.abort();
  slots.delete(key);
}
