// Vercel 함수: 카카오 API 프록시. 브라우저는 /api?path=health|places|reverse|route 로 호출한다.
// Vercel 프로젝트 환경 변수 KAKAO_REST_API_KEY 에 키를 넣는다. (로컬 server.js 도 이 파일을 사용)
//
// API 키는 서버 환경 변수로만 받고 브라우저에는 절대 전달하지 않는다. (기획서 7장)
//   KAKAO_REST_API_KEY            카카오디벨로퍼스 REST API 키 (카카오맵 API 사용 설정 ON 필요)
//                                 - 장소 검색 / 좌표→주소 / 대중교통 경로 / 도보 경로
//                                 - 자동차 길찾기(카카오모빌리티)도 같은 키로 인증
//   KAKAO_MOBILITY_REST_API_KEY   (선택) 자동차 길찾기에 다른 키를 쓸 때만
//
// 키가 없으면 /api/health 가 enabled:false 를 돌려주고, 화면은 이동 시간 직접 입력만 제공한다.
//
// 토스페이먼츠 결제위젯 (pay.html 에서 사용)
//   TOSS_CLIENT_KEY   결제위젯 연동 클라이언트 키 (test_gck_… / live_gck_…). 브라우저에 내려줘도 되는 키
//   TOSS_SECRET_KEY   결제위젯 연동 시크릿 키 (test_gsk_… / live_gsk_…). 결제 승인에만 쓰고 브라우저에 전달하지 않는다
// 두 키가 모두 있어야 /api?path=pay-config 가 enabled:true 를 돌려준다.
//
// 카카오 로그인 (같은 카카오디벨로퍼스 앱의 REST API 키를 client_id 로 사용)
//   KAKAO_CLIENT_SECRET   (선택) 카카오 로그인 > 보안 > Client Secret 을 켠 경우
//   SESSION_SECRET        세션 쿠키 서명용 임의 문자열. 없으면 로그인을 끈다
// Redirect URI 는 요청 주소 기준 <origin>/api?path=callback 이며 카카오 콘솔에 등록해야 한다.
// DB 가 없어서 세션은 서명한 쿠키(카카오 회원번호, 닉네임, 프로필 사진)로만 유지한다.
//
// Claude API (문장으로 자동 입력, POST /api?path=parse)
//   ANTHROPIC_API_KEY   Claude API 키. 없으면 /api?path=health 가 ai:false 를 돌려주고 화면에서 입력칸을 숨긴다

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';

const TIMEOUT_MS = 8000;
const SESSION_MAX_AGE = 7 * 24 * 3600; // 초
const STATE_MAX_AGE = 600;

// 결제 상품. 금액은 서버에서만 정하고, 승인 요청의 amount 가 이 값과 다르면 거절해 금액 위변조를 막는다.
export const PRODUCT = { name: '프리미엄 이용권', amount: 1000 };

class ApiError extends Error {
  // code: BAD_REQUEST | NOT_CONFIGURED | NOT_FOUND | NO_ROUTE | SAME | QUOTA | API | PAYMENT
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function config(env) {
  const key = (env.KAKAO_REST_API_KEY || '').trim();
  return {
    key,
    mobilityKey: (env.KAKAO_MOBILITY_REST_API_KEY || key).trim(),
    // 테스트에서 가짜 서버로 바꿔 끼우기 위한 값. 운영에서는 설정하지 않는다.
    dapi: env.KAKAO_DAPI_HOST || 'https://dapi.kakao.com',
    navi: env.KAKAO_NAVI_HOST || 'https://apis-navi.kakaomobility.com',
    tossClientKey: (env.TOSS_CLIENT_KEY || '').trim(),
    tossSecretKey: (env.TOSS_SECRET_KEY || '').trim(),
    toss: env.TOSS_API_HOST || 'https://api.tosspayments.com',
    kakaoClientSecret: (env.KAKAO_CLIENT_SECRET || '').trim(),
    sessionSecret: (env.SESSION_SECRET || '').trim(),
    kauth: env.KAKAO_AUTH_HOST || 'https://kauth.kakao.com',
    kapi: env.KAKAO_API_HOST || 'https://kapi.kakao.com',
    anthropicKey: (env.ANTHROPIC_API_KEY || '').trim(),
  };
}

// ---- 문장으로 자동 입력: Claude API ----
// 화면(index.html)의 PEOPLE, TYPES 와 같은 순서·문구여야 한다.
const PEOPLE = ['친구', '가족', '애인', '소개팅 상대', '직장 동료 / 업무 관계자', '기타'];
const TYPES = ['가벼운 약속', '일반 약속', '특별한 약속', '격식 있는 약속'];
const PARSE_MAX_CHARS = 200; // 공개 주소라 남이 긴 글로 요금을 쓰지 못하게 제한

// 모르는 항목은 null 대신 빈 문자열로 받는다. 화면은 빈 값인 칸을 건드리지 않는다.
const PARSE_SCHEMA = {
  type: 'object',
  properties: {
    date: { type: 'string', description: '약속 날짜 YYYY-MM-DD. 문장에 없으면 빈 문자열' },
    time: { type: 'string', description: '약속 시각 24시간 HH:MM. 문장에 없으면 빈 문자열' },
    person: { type: 'string', enum: [...PEOPLE, ''], description: '만나는 사람. 알 수 없으면 빈 문자열' },
    kind: { type: 'string', enum: [...TYPES, ''], description: '약속 유형. 알 수 없으면 빈 문자열' },
    origin: { type: 'string', description: '출발지 장소 이름. 문장에 없으면 빈 문자열' },
    place: { type: 'string', description: '약속 장소 이름(도착지). 문장에 없으면 빈 문자열' },
    travelMinutes: { type: 'integer', description: '이동에 걸리는 시간(분). 문장에 없으면 -1' },
  },
  required: ['date', 'time', 'person', 'kind', 'origin', 'place', 'travelMinutes'],
  additionalProperties: false,
};

function kstToday(ms = Date.now()) {
  const t = new Date(ms + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} (${'일월화수목금토'[t.getUTCDay()]}요일)`;
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // 2월 30일 같은 날짜 거르기
}

async function parseAppointment(c, body) {
  const text = String(body?.text || '').trim();
  if (!text || text.length > PARSE_MAX_CHARS) throw new ApiError(400, 'BAD_REQUEST', `문장을 1~${PARSE_MAX_CHARS}자로 입력해 주세요.`);

  // handleApi 는 env 를 인자로 받으므로 키를 process.env 에서 자동으로 읽게 두지 않고 직접 넘긴다.
  // Vercel 함수 시간 안에 끝나도록 재시도는 1번만 한다.
  const client = new Anthropic({ apiKey: c.anthropicKey, timeout: 20000, maxRetries: 1 });
  let msg;
  try {
    msg = await client.beta.messages.parse({
      model: 'claude-opus-5-5',
      max_tokens: 4000,
      // 안전 분류기가 거절하면 서버가 다른 모델로 다시 시도한다.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: betaJSONSchemaOutputFormat(PARSE_SCHEMA) },
      system: [
        '사용자가 쓴 약속 문장에서 약속 정보를 뽑아 주어진 형식으로만 답한다.',
        `오늘은 한국 시간으로 ${kstToday()}이다. "내일", "다음 주 금요일" 같은 표현은 이 날짜를 기준으로 계산한다.`,
        '시각에 오전, 오후가 없으면 약속으로 자연스러운 쪽을 고른다. 예: "7시 저녁" → 19:00, "점심 12시 반" → 12:30.',
        '이동 시간은 "40분 걸려", "1시간 거리"처럼 문장에 나온 경우만 분으로 바꿔 넣는다. 예: "1시간 반" → 90.',
        '출발지, 도착지는 지도에서 검색할 수 있는 장소 이름만 넣는다. "집", "회사"처럼 어디인지 알 수 없는 말은 빈 문자열로 둔다.',
        '문장에 없거나 확실하지 않은 항목은 추측하지 말고 빈 문자열(이동 시간은 -1)로 둔다.',
      ].join('\n'),
      messages: [{ role: 'user', content: text }],
    });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) throw new ApiError(429, 'QUOTA', 'AI 사용량이 많아요. 잠시 후 다시 시도해 주세요.');
    if (e instanceof Anthropic.AuthenticationError) {
      console.warn('[claude] API 키 인증 실패');
      throw new ApiError(502, 'API', 'AI 서버에 연결하지 못했어요.');
    }
    if (e instanceof Anthropic.APIError) {
      console.warn('[claude]', e.status, e.message);
      throw new ApiError(502, 'API', 'AI 서버에서 오류가 발생했어요.');
    }
    throw e;
  }

  if (msg.stop_reason === 'refusal') throw new ApiError(422, 'BAD_REQUEST', '이 문장은 해석할 수 없어요. 직접 입력해 주세요.');
  const out = msg.parsed_output;
  if (msg.stop_reason !== 'end_turn' || !out) {
    console.warn('[claude] stop_reason', msg.stop_reason);
    throw new ApiError(502, 'API', 'AI 응답을 읽지 못했어요.');
  }
  // 형식이 지정돼 있어도 값 자체는 다시 확인하고, 틀린 항목은 비워서 보낸다.
  return {
    date: validDate(out.date) ? out.date : '',
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(out.time) ? out.time : '',
    person: PEOPLE.includes(out.person) ? out.person : '',
    kind: TYPES.includes(out.kind) ? out.kind : '',
    origin: String(out.origin || '').trim().slice(0, 50),
    place: String(out.place || '').trim().slice(0, 50),
    // 화면의 직접 입력 칸과 같은 범위(0~1440분)만 인정한다. 없으면 null
    travel: Number.isInteger(out.travelMinutes) && out.travelMinutes >= 0 && out.travelMinutes <= 1440 ? out.travelMinutes : null,
  };
}

// ---- 카카오 로그인 ----
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sign = (secret, data) => createHmac('sha256', secret).update(data).digest('base64url');

function readCookies(request) {
  const out = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name, value, maxAge, secure) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function sameText(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function readSession(c, request) {
  const raw = readCookies(request).sid || '';
  const [body, mac] = raw.split('.');
  if (!body || !mac || !sameText(mac, sign(c.sessionSecret, body))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return s.exp > Date.now() ? s : null;
  } catch {
    return null;
  }
}

function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
}

async function kakaoUser(c, code, redirectUri) {
  const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: c.key, redirect_uri: redirectUri, code });
  if (c.kakaoClientSecret) form.set('client_secret', c.kakaoClientSecret);
  const tokenRes = await fetch(`${c.kauth}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const token = await tokenRes.json().catch(() => null);
  if (!tokenRes.ok || !token?.access_token) throw new Error(`token ${tokenRes.status} ${token?.error_code || token?.error || ''}`);

  const meRes = await fetch(`${c.kapi}/v2/user/me`, {
    headers: { Authorization: `Bearer ${token.access_token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const me = await meRes.json().catch(() => null);
  if (!meRes.ok || !me?.id) throw new Error(`me ${meRes.status}`);
  const profile = me.kakao_account?.profile || {};
  return {
    id: String(me.id),
    nickname: profile.nickname || me.properties?.nickname || '카카오 사용자',
    // 카카오가 http 주소를 주는 경우가 있는데, https 페이지에서는 http 이미지가 차단돼서 https 로 바꾼다.
    image: String(profile.thumbnail_image_url || me.properties?.thumbnail_image || '').replace(/^http:\/\//, 'https://'),
  };
}

async function auth(name, request, url, c) {
  const enabled = !!(c.key && c.sessionSecret);
  const secure = url.protocol === 'https:';
  const redirectUri = `${url.origin}/api?path=callback`;

  if (name === 'me') {
    if (request.method !== 'GET') throw new ApiError(405, 'BAD_REQUEST', 'GET only');
    const s = enabled ? readSession(c, request) : null;
    return json(200, { enabled, user: s ? { nickname: s.nickname, image: s.image } : null });
  }
  if (name === 'logout') {
    if (request.method !== 'POST') throw new ApiError(405, 'BAD_REQUEST', 'POST only');
    const res = json(200, { ok: true });
    res.headers.append('Set-Cookie', cookie('sid', '', 0, secure));
    return res;
  }
  if (request.method !== 'GET') throw new ApiError(405, 'BAD_REQUEST', 'GET only');
  if (!enabled) return redirect('/?login=unavailable');

  if (name === 'login') {
    const state = b64url(randomBytes(16));
    const q = new URLSearchParams({ client_id: c.key, redirect_uri: redirectUri, response_type: 'code', state });
    return redirect(`${c.kauth}/oauth/authorize?${q}`, [cookie('oauth_state', state, STATE_MAX_AGE, secure)]);
  }

  // callback: 카카오가 ?code=…&state=… (실패 시 ?error=…) 로 돌려보낸다
  const clearState = cookie('oauth_state', '', 0, secure);
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  const saved = readCookies(request).oauth_state || '';
  if (url.searchParams.has('error')) return redirect('/?login=cancel', [clearState]);
  if (!code || !state || !saved || !sameText(state, saved)) return redirect('/?login=fail', [clearState]);
  let user;
  try {
    user = await kakaoUser(c, code, redirectUri);
  } catch (e) {
    // 실패 원인(키 오류, Redirect URI 미등록 등)은 서버 로그에만 남긴다.
    console.warn('[kakao-login]', e.message);
    return redirect('/?login=fail', [clearState]);
  }
  const body = b64url(JSON.stringify({ ...user, exp: Date.now() + SESSION_MAX_AGE * 1000 }));
  return redirect('/', [clearState, cookie('sid', `${body}.${sign(c.sessionSecret, body)}`, SESSION_MAX_AGE, secure)]);
}

// ---- 결제 승인: 토스페이먼츠 결제 승인 API ----
async function confirmPayment(c, body) {
  const paymentKey = String(body?.paymentKey || '');
  const orderId = String(body?.orderId || '');
  const amount = Number(body?.amount);
  if (!paymentKey || paymentKey.length > 200 || !/^[A-Za-z0-9_-]{6,64}$/.test(orderId)) {
    throw new ApiError(400, 'BAD_REQUEST', '결제 정보가 올바르지 않아요.');
  }
  if (amount !== PRODUCT.amount) throw new ApiError(400, 'BAD_REQUEST', '결제 금액이 올바르지 않아요.');

  let res;
  try {
    res = await fetch(`${c.toss}/v1/payments/confirm`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${c.tossSecretKey}:`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ paymentKey, orderId, amount }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(502, 'API', '결제 서버에 연결하지 못했어요.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // 토스 오류 메시지는 사용자에게 보여 줘도 되는 문구라 그대로 전달한다.
    console.warn(`[toss] ${res.status} ${data?.code}`);
    throw new ApiError(res.status >= 500 ? 502 : 400, 'PAYMENT', data?.message || '결제 승인에 실패했어요.');
  }
  return { orderId: data.orderId, orderName: data.orderName, amount: data.totalAmount, method: data.method, approvedAt: data.approvedAt };
}

async function upstream(url, key) {
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `KakaoAK ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(502, 'API', '지도 서버에 연결하지 못했어요.');
  }
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 형식 오류는 아래에서 처리 */ }
  if (res.status === 429) throw new ApiError(429, 'QUOTA', '오늘 조회할 수 있는 횟수를 모두 사용했어요.');
  if (!res.ok) {
    // 401/403: 키 오류 또는 카카오맵 API 미활성화. 원인은 서버 로그에만 남긴다.
    console.warn(`[kakao] ${res.status} ${new URL(url).pathname}: ${text.slice(0, 200)}`);
    throw new ApiError(502, 'API', '지도 서버에서 오류가 발생했어요.');
  }
  if (!data) throw new ApiError(502, 'API', '지도 서버 응답을 읽지 못했어요.');
  return data;
}

function shortest(seconds) {
  const valid = seconds.map(Number).filter((s) => Number.isFinite(s) && s >= 0);
  if (!valid.length) throw new ApiError(404, 'NO_ROUTE', '경로를 찾지 못했어요.');
  return Math.min(...valid);
}

/** KST 기준 YYYYMMDDHHmm (카카오모빌리티 departure_time 형식) */
function kstStamp(ms) {
  const t = new Date(ms + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}${p(t.getUTCHours())}${p(t.getUTCMinutes())}`;
}

const xy = (prefix, c) => `${prefix}_x=${c.lng}&${prefix}_y=${c.lat}`;

// ---- 장소 검색: 카카오맵 키워드로 장소 검색 ----
async function searchPlaces(c, q) {
  const data = await upstream(`${c.dapi}/v2/local/search/keyword.json?size=15&query=${encodeURIComponent(q)}`, c.key);
  return (data.documents || []).map((d) => ({
    id: String(d.id),
    name: d.place_name,
    address: d.road_address_name || d.address_name || '',
    lat: Number(d.y),
    lng: Number(d.x),
  })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

// ---- 현재 위치 주소: 카카오맵 좌표로 주소 변환 ----
async function reverseGeocode(c, at) {
  const data = await upstream(`${c.dapi}/v2/local/geo/coord2address.json?x=${at.lng}&y=${at.lat}`, c.key);
  const doc = data.documents?.[0];
  return doc?.road_address?.address_name || doc?.address?.address_name || '';
}

// ---- 대중교통: 카카오맵 대중교통 경로 조회 (시각 지정 파라미터 없음 → 현재 기준) ----
async function transitRoute(c, from, to) {
  const data = await upstream(`${c.dapi}/v2/routing/publictraffic?${xy('start', from)}&${xy('end', to)}`, c.key);
  if (data.status === 'EQUAL_POINTS') throw new ApiError(422, 'SAME', '출발지와 도착지가 같아요.');
  if (data.status !== 'OK') {
    if (data.status === 'INVALID_REQUEST') throw new ApiError(502, 'API', '대중교통 경로 요청이 올바르지 않아요.');
    throw new ApiError(404, 'NO_ROUTE', '대중교통 경로를 찾지 못했어요.');
  }
  return { seconds: shortest((data.routes || []).map((r) => r.properties?.totalTime)), basis: 'current' };
}

// ---- 도보: 카카오맵 도보 경로 조회 (단일 경로, 현재 기준) ----
async function walkRoute(c, from, to) {
  const data = await upstream(`${c.dapi}/v2/routing/walk?${xy('start', from)}&${xy('end', to)}`, c.key);
  if (data.status === 'SAME_POINT') throw new ApiError(422, 'SAME', '출발지와 도착지가 같아요.');
  if (data.status !== 'OK') throw new ApiError(404, 'NO_ROUTE', '도보 경로를 찾지 못했어요.');
  return { seconds: shortest([data.route?.properties?.totalTime]), basis: 'current' };
}

// ---- 자동차: 카카오모빌리티 길찾기 / 미래 운행 정보 길찾기 ----
async function carSeconds(c, from, to, departAt) {
  const qs = `origin=${from.lng},${from.lat}&destination=${to.lng},${to.lat}&priority=TIME&alternatives=true`;
  const url = departAt
    ? `${c.navi}/v1/future/directions?${qs}&departure_time=${kstStamp(departAt)}`
    : `${c.navi}/v1/directions?${qs}`;
  const data = await upstream(url, c.mobilityKey);
  const routes = data.routes || [];
  if (routes.some((r) => r.result_code === 104)) throw new ApiError(422, 'SAME', '출발지와 도착지가 같아요.');
  return shortest(routes.filter((r) => r.result_code === 0).map((r) => r.summary?.duration));
}

async function carRoute(c, from, to, arriveBy, bufferMin) {
  // 1차: 현재 기준 소요 시간. 2차: 그만큼 거슬러 올라간 출발 시각으로 미래 교통 예측 조회.
  const nowSec = await carSeconds(c, from, to, null);
  const departAt = arriveBy ? arriveBy - bufferMin * 60000 - nowSec * 1000 : 0;
  if (departAt > Date.now() + 10 * 60000) {
    try {
      return { seconds: await carSeconds(c, from, to, departAt), basis: 'future' };
    } catch (e) {
      console.warn('[car] future directions failed, using current:', e.message);
    }
  }
  return { seconds: nowSec, basis: 'current' };
}

function coord(params, prefix) {
  const lat = Number(params.get(`${prefix}Lat`));
  const lng = Number(params.get(`${prefix}Lng`));
  if (!params.has(`${prefix}Lat`) || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new ApiError(400, 'BAD_REQUEST', '좌표가 올바르지 않아요.');
  }
  return { lat, lng };
}

async function route(name, p, c) {
  if (name === 'health') {
    return { service: 'appointment-calculator', enabled: !!c.key, ai: !!c.anthropicKey, future: { transit: false, walk: false, car: !!c.mobilityKey } };
  }
  if (!c.key) throw new ApiError(501, 'NOT_CONFIGURED', '지도 API 키가 설정되지 않았어요.');

  if (name === 'places') {
    const q = (p.get('q') || '').trim();
    if (!q || q.length > 100) throw new ApiError(400, 'BAD_REQUEST', '검색어를 확인해 주세요.');
    return { places: await searchPlaces(c, q) };
  }
  if (name === 'reverse') return { address: await reverseGeocode(c, coord(p, 'at')) };
  if (name === 'route') {
    const from = coord(p, 'from');
    const to = coord(p, 'to');
    const mode = p.get('mode');
    if (mode === 'transit') return transitRoute(c, from, to);
    if (mode === 'walk') return walkRoute(c, from, to);
    if (mode === 'car') {
      const arriveBy = Number(p.get('arriveBy')) || 0;
      const buffer = Math.max(0, Math.min(60, Number(p.get('buffer')) || 0));
      return carRoute(c, from, to, arriveBy, buffer);
    }
    throw new ApiError(400, 'BAD_REQUEST', '교통수단이 올바르지 않아요.');
  }
  throw new ApiError(404, 'NOT_FOUND', 'Not found');
}

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

/**
 * /api/* 요청 처리 (Web 표준 Request → Response).
 * 경로 이름은 Vercel rewrite 가 붙여 주는 ?path= 를 우선 쓰고, 없으면 URL 경로에서 읽는다.
 */
export async function handleApi(request, env = process.env) {
  const url = new URL(request.url);
  const name = url.searchParams.get('path') || url.pathname.replace(/^\/api\/?/, '');
  try {
    const c = config(env);
    if (['login', 'callback', 'me', 'logout'].includes(name)) return await auth(name, request, url, c);
    if (name === 'pay-config' || name === 'pay-confirm') {
      const enabled = !!(c.tossClientKey && c.tossSecretKey);
      if (name === 'pay-config') {
        if (request.method !== 'GET') throw new ApiError(405, 'BAD_REQUEST', 'GET only');
        return json(200, { enabled, clientKey: enabled ? c.tossClientKey : '', product: PRODUCT });
      }
      if (request.method !== 'POST') throw new ApiError(405, 'BAD_REQUEST', 'POST only');
      if (!enabled) throw new ApiError(501, 'NOT_CONFIGURED', '결제 키가 설정되지 않았어요.');
      return json(200, await confirmPayment(c, await request.json().catch(() => null)));
    }
    if (name === 'parse') {
      if (request.method !== 'POST') throw new ApiError(405, 'BAD_REQUEST', 'POST only');
      if (!c.anthropicKey) throw new ApiError(501, 'NOT_CONFIGURED', 'AI 키가 설정되지 않았어요.');
      return json(200, await parseAppointment(c, await request.json().catch(() => null)));
    }
    if (request.method !== 'GET') throw new ApiError(405, 'BAD_REQUEST', 'GET only');
    return json(200, await route(name, url.searchParams, c));
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(500, 'API', '서버 오류가 발생했어요.');
    if (!(e instanceof ApiError)) console.error('[api]', name, e);
    return json(err.status, { error: { code: err.code, message: err.message } });
  }
}

export default {
  fetch(request) {
    return handleApi(request, process.env);
  },
};
