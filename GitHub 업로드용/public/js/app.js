// 약속시간 계산기 — 화면 상태·렌더링 (SCR-01 계산기, SCR-02 장소 검색, SCR-03 마이 설정)
import {
  PEOPLE, TYPES, MODES, MODE_IDS, MINUTE, defaultConfig, normalizeConfig, prepMinutes, secondsToMinutes,
  parseMinutes, schedule, date, clock, short, kstToEpoch, statusMessage, formatWeight, isSamePlace, timeOfDay,
} from './core.js';
import { api, latest, cancel } from './api.js';
import { placeSearch } from './place-search.js';

const $ = (id) => document.getElementById(id);
const KEY = 'ready.kst.v2';

// ---- 설정 (기기 내 저장, 3장) ----
let cfg = defaultConfig();
let onboarded = false;
try {
  const saved = normalizeConfig(JSON.parse(localStorage.getItem(KEY)));
  if (saved) { cfg = saved; onboarded = true; }
} catch {
  $('warning').textContent = '설정을 읽지 못해 기본값을 사용해요.';
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); $('warning').textContent = ''; } catch { $('warning').textContent = '기기에 저장할 수 없어 이번 화면에만 적용돼요.'; }
  onboarded = true;
  lock();
}
function lock() {
  $('fields').inert = $('prep').disabled = $('settings').disabled = !onboarded;
}

// ---- 화면 상태 ----
const st = {
  person: 0,
  type: 1,
  mode: cfg.mode,
  tm: 'manual', // 이동 시간: 'route' 경로로 선택 | 'manual' 직접 입력
  enabled: false, // 서버에 카카오 키가 있는지
  route: { s: 'idle' }, // idle | loading | ok | same | error
  manualPrep: false,
  placeHint: '',
};

// ---- 선택 칩 ----
function choices(id, items, index, select, weights) {
  const box = $(id);
  box.replaceChildren(...items.map((name, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = name;
    if (weights) {
      const w = document.createElement('span');
      w.className = 'w';
      w.textContent = formatWeight(weights[i]);
      b.append(w);
    }
    b.setAttribute('aria-pressed', i === index);
    b.onclick = () => {
      if (index === i) return;
      box.children[index].setAttribute('aria-pressed', false);
      b.setAttribute('aria-pressed', true);
      index = i;
      select(i);
    };
    return b;
  }));
}
function renderChips() {
  choices('who', PEOPLE, st.person, (i) => { st.person = i; resetPrep(); }, cfg.people);
  choices('kind', TYPES, st.type, (i) => { st.type = i; resetPrep(); }, cfg.types);
}
function setMode() {
  choices('mode', MODES, st.mode, (i) => { st.mode = i; requestRoute(); });
}

// ---- 장소 ----
const origin = placeSearch($('origin'), { onChange: requestRoute });
const dest = placeSearch($('destination'), { onChange: requestRoute });

$('here').onclick = () => {
  if (!navigator.geolocation) return origin.hint('이 브라우저에서는 현재 위치를 쓸 수 없어요. 장소를 검색해 주세요.', true);
  origin.hint('현재 위치를 확인하고 있어요…');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const at = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    let address = '';
    try { address = (await latest('reverse', (s) => api.reverse(at, s)))?.value || ''; } catch { /* 주소 없이도 좌표로 조회 가능 */ }
    origin.set({ id: 'here', name: '현재 위치', address: address || '현재 위치 좌표', ...at });
    requestRoute();
  }, (err) => {
    // EX-08: 권한 거부 시에도 장소 검색은 그대로 사용
    origin.hint(err.code === 1
      ? '위치 권한이 없어 현재 위치를 쓸 수 없어요. 장소 검색으로 출발지를 설정해 주세요.'
      : '현재 위치를 확인하지 못했어요. 장소 검색으로 출발지를 설정해 주세요.', true);
  }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
};

// ---- 이동 시간 ----
function setTravelMode(tm) {
  st.tm = tm;
  for (const b of $('travelMode').children) b.setAttribute('aria-pressed', b.dataset.tm === tm);
  $('routeBox').hidden = tm !== 'route';
  $('manualBox').hidden = tm !== 'manual';
  $('apiNote').hidden = tm !== 'route' || st.enabled; // 키가 없으면 경로 화면에서만 빨간 안내
  if (tm === 'route') requestRoute(); // CAL-10: 자동 조회로 돌아오면 다시 조회
  else { cancel('route'); render(); }
}
$('travelMode').onclick = (e) => {
  const b = e.target.closest('button');
  if (b && !b.disabled && b.dataset.tm !== st.tm) setTravelMode(b.dataset.tm);
};

let routeTimer;
/** 출발지·도착지·교통수단(자동차는 약속 일시 포함) 변경 시 재조회. 이전 결과는 즉시 무효화. (7.1) */
function requestRoute() {
  clearTimeout(routeTimer);
  cancel('route');
  const from = origin.value;
  const to = dest.value;
  if (st.tm !== 'route' || !st.enabled || !from || !to) { st.route = { s: 'idle' }; return render(); }
  if (isSamePlace(from, to)) { st.route = { s: 'same' }; return render(); }
  st.route = { s: 'loading' };
  render();
  const mode = MODE_IDS[st.mode];
  const at = appointmentAt();
  const arriveBy = mode === 'car' && at > Date.now() ? at : 0;
  latest('route', (signal) => api.route({ mode, from, to, arriveBy, buffer: cfg.extra }, signal))
    .then((r) => {
      if (!r) return;
      st.route = { s: 'ok', minutes: secondsToMinutes(r.value.seconds), basis: r.value.basis, mode };
      render();
    })
    .catch((e) => {
      st.route = e.code === 'SAME' ? { s: 'same' } : { s: 'error', code: e.code };
      render();
    });
}
$('same').onclick = () => { st.route = { s: 'ok', minutes: 0, basis: 'same' }; render(); };
$('retry').onclick = requestRoute;
$('toManual').onclick = () => setTravelMode('manual');

// 약속 시간: 오전/오후 + 시 + 분 드롭다운 → #hour 에 24시간 'HH:MM' 으로 보관
function syncHour(changed) {
  if (changed === $('hh') && $('hh').value && !$('mm').value) $('mm').value = '00'; // 시만 고르면 정각
  const h = Number($('hh').value);
  const m = $('mm').value;
  $('hour').value = h && m ? String((h % 12) + ($('ampm').value === 'pm' ? 12 : 0)).padStart(2, '0') + ':' + m : '';
}

function appointmentAt() {
  return kstToEpoch($('day').value, $('hour').value);
}
function travelMinutes() {
  if (st.tm === 'manual') return parseMinutes($('travel').value);
  return st.route.s === 'ok' ? st.route.minutes : null;
}

const ERRORS = {
  NO_ROUTE: '경로를 찾지 못했어요. 이동 시간을 직접 입력해 주세요.',
  NETWORK: '네트워크에 연결하지 못했어요. 다시 시도하거나 이동 시간을 직접 입력해 주세요.',
  QUOTA: '오늘 조회할 수 있는 횟수를 모두 사용했어요. 이동 시간을 직접 입력해 주세요.',
};
function renderRouteStatus() {
  const r = st.route;
  let msg = '';
  let error = false;
  if (r.s === 'idle') msg = !st.enabled || (origin.value && dest.value) ? '' : '출발지와 도착지를 검색해서 선택하면 이동 시간을 조회해요.';
  if (r.s === 'loading') msg = '예상 이동 시간을 확인하고 있어요.';
  if (r.s === 'same') msg = '출발지와 도착지가 같은 장소예요.';
  if (r.s === 'error') { msg = ERRORS[r.code] || '이동 시간을 조회하지 못했어요. 다시 시도하거나 직접 입력해 주세요.'; error = true; }
  if (r.s === 'ok') {
    msg = r.basis === 'same' ? '같은 장소로 확인해 이동 시간 0분을 적용했어요.'
      : `예상 이동 시간 ${r.minutes}분 · ` + (r.basis === 'future' ? '약속 시간대 교통 예측 기준이에요.' : '현재 시각 기준 예상 시간이에요.');
  }
  $('routeMsg').textContent = msg;
  $('routeMsg').className = error ? 'error' : 'note';
  $('same').hidden = r.s !== 'same';
  $('retry').hidden = $('toManual').hidden = r.s !== 'error';
}

// ---- 준비 시간 ----
function resetPrep() {
  st.manualPrep = false; // CAL-09: 기본 준비 시간·사람·유형 변경 시 자동값으로 복원
  $('prep').value = prepMinutes(cfg, st.person, st.type);
  render();
}
$('prep').oninput = () => { st.manualPrep = true; render(); };

// ---- 렌더링 ----
function render() {
  const now = Date.now();
  const d = $('day');
  const p = $('prep');
  d.min = date(now);
  const at = appointmentAt();
  const past = d.validity.rangeUnderflow || at <= now;
  $('dateError').textContent = past ? '약속 시간이 지났어요. 미래 일시를 선택해 주세요.' : '';

  const error = '0~1440분 사이의 정수를 입력해 주세요.';
  const travelInput = $('travel');
  const travel = travelMinutes();
  $('numberError').textContent = st.tm === 'manual' && (travelInput.validity.badInput || (travelInput.value !== '' && travel === null)) ? error : '';
  const prep = parseMinutes(p.value);
  $('prepError').textContent = p.validity.badInput || (p.value !== '' && prep === null) ? error : '';

  if (st.tm === 'route') renderRouteStatus();
  $('source').textContent = st.manualPrep ? '직접 입력' : '자동 계산';
  const signed = (x) => (x >= 0 ? ' + ' : ' − ') + Math.abs(x);
  $('formula').textContent = st.manualPrep ? '이번 계산에만 적용돼요.' : '기본 ' + cfg.base + '분' + signed(cfg.people[st.person]) + '분' + signed(cfg.types[st.type]) + '분';

  const ok = onboarded && !past && Number.isFinite(at) && travel !== null && prep !== null;
  const s = ok ? schedule(at, prep, travel, cfg.extra) : null;
  $('start').textContent = ok ? clock(s.start) : '--:--';
  $('startDay').textContent = ok ? date(s.start).replaceAll('-', '. ') : '';
  $('hero').dataset.time = ok ? timeOfDay(s.start) : 'morning'; // 결과 전에는 아침 이미지
  const via = st.tm === 'manual' ? '직접 입력' : st.route.basis === 'same' ? '같은 장소' : '자동 조회';
  const gaps = ok ? ['준비 ' + prep + '분', '이동 ' + travel + '분 (' + via + ')', '여유 ' + cfg.extra + '분'] : ['준비', '이동', '여유'];
  $('timeline').innerHTML = ['준비 시작', '출발', '예상 도착', '약속 시간'].map((label, i) => {
    const time = ok ? [s.start, s.leave, s.arrival, s.at][i] : 0;
    return '<div class="event">' + label + '<span>' + (ok ? '<i>' + short(time) + '</i> ' + clock(time) : '--:--') + '</span></div>' + (i < 3 ? '<div class="gap">' + gaps[i] + '</div>' : '');
  }).join('');

  const status = past ? '약속 시간을 다시 설정해 주세요.'
    : ok ? statusMessage(now, s)
      : st.tm === 'route' && st.route.s === 'loading' ? '예상 이동 시간을 확인하고 있어요.'
        : '약속 시간과 이동 시간을 입력하면 준비 시작 시간을 알려드려요.';
  if ($('status').textContent !== status) $('status').textContent = status;
  $('status').classList.toggle('late', ok && now - s.leave >= MINUTE && now < s.at); // 예상 출발 시간 경과
  $('status').classList.toggle('go', ok && now >= s.start && now < s.leave); // 지금 바로 준비 시작
}

// 약속 일시 변경: 결과는 즉시 재계산, 자동차는 시간 지정 조회라 재조회 (7.1)
let lastAt = NaN;
$('fields').addEventListener('input', (e) => {
  if (e.target.closest('#timeRow')) syncHour(e.target);
  if (e.target === $('day') || e.target.closest('#timeRow')) {
    const at = appointmentAt();
    if (at !== lastAt && st.tm === 'route' && MODE_IDS[st.mode] === 'car' && origin.value && dest.value && at > Date.now()) {
      clearTimeout(routeTimer);
      routeTimer = setTimeout(requestRoute, 600);
    }
    lastAt = at;
  }
  render();
});

// ---- 최초 진입: 기본 준비 시간 팝업 ----
$('onboard').addEventListener('cancel', (e) => e.preventDefault()); // 설정 전에는 닫지 않음
$('onboardForm').onsubmit = (e) => {
  e.preventDefault();
  cfg.base = +$('initial').value;
  save();
  $('onboard').close();
  resetPrep();
  $('hh').focus();
};

// ---- 마이 설정 (SCR-03) ----
const home = placeSearch($('home'), { onChange: () => {} });
let draftMode;
function field(id, label, value, min = -180, max = 180) {
  return '<label class="line">' + label + '<span><input required type="number" step="5" min="' + min + '" max="' + max + '" id="' + id + '" value="' + value + '"> 분</span></label>';
}
$('settings').onclick = () => {
  $('numbers').innerHTML = field('base', '기본 준비 시간', cfg.base, 10, 180) + field('extra', '여유 시간', cfg.extra, 0, 60)
    + '<h3>만나는 사람별 가중치</h3><p>5분 단위로 최대 180분까지 더하거나 뺄 수 있어요.</p>'
    + PEOPLE.map((x, i) => field('p' + i, x, cfg.people[i])).join('')
    + '<h3>약속 유형별 가중치</h3>' + TYPES.map((x, i) => field('t' + i, x, cfg.types[i])).join('');
  home.set(homePlace, cfg.home?.q || '');
  if (cfg.home && !homePlace) home.hint('기본 출발지를 다시 선택해 주세요.', true);
  draftMode = cfg.mode;
  choices('defaultMode', MODES, draftMode, (i) => { draftMode = i; });
  $('modal').showModal();
  $('modal').scrollTop = 0;
};
$('closePrefs').onclick = () => $('modal').close();
$('prefs').onsubmit = (e) => {
  e.preventDefault();
  const picked = home.value;
  const typed = $('home').value.trim();
  if (typed && !picked && st.enabled) { home.hint('목록에서 장소를 선택하거나 입력을 지워 주세요.', true); $('home').focus(); return; }
  const nextHome = picked ? { q: home.query || picked.name, id: picked.id } : typed && !st.enabled ? cfg.home : null;
  const next = {
    base: +$('base').value,
    extra: +$('extra').value,
    people: PEOPLE.map((_, i) => +$('p' + i).value),
    types: TYPES.map((_, i) => +$('t' + i).value),
    home: nextHome,
    mode: draftMode,
  };
  const reset = next.base !== cfg.base || next.people[st.person] !== cfg.people[st.person] || next.types[st.type] !== cfg.types[st.type];
  const homeChanged = (next.home?.id || '') !== (cfg.home?.id || '');
  const modeChanged = next.mode !== cfg.mode;
  cfg = next;
  save();
  $('modal').close();
  renderChips();
  if (homeChanged) { homePlace = picked; origin.set(picked); }
  if (modeChanged) { st.mode = next.mode; setMode(); }
  if (homeChanged || modeChanged) requestRoute();
  if (reset) resetPrep(); else render();
};

// 기본 출발지 복원: 저장한 검색어로 다시 검색해 같은 장소 ID를 찾는다 (장소 데이터는 저장하지 않음)
let homePlace = null;
async function restoreHome() {
  if (!cfg.home || !st.enabled) return;
  try {
    const places = await api.places(cfg.home.q);
    homePlace = places.find((p) => p.id === cfg.home.id) || null;
  } catch { homePlace = null; }
  if (homePlace && !origin.value && !$('origin').value) { origin.set(homePlace, cfg.home.q); requestRoute(); }
}

// ---- 새로고침: 저장된 마이 설정은 유지하고 입력을 처음 상태로 ----
$('refresh').onclick = () => location.reload();

// ---- 시작 ----
$('day').value = date(Date.now());
renderChips();
setMode();
lock();
resetPrep();
setTravelMode('manual');
if (!onboarded) $('onboard').showModal();
setInterval(render, 1000);

api.health().then((h) => {
  st.enabled = !!h.enabled;
  $('apiNote').hidden = st.tm !== 'route' || st.enabled;
  for (const id of ['origin', 'destination', 'here']) $(id).disabled = !st.enabled;
  if (st.enabled) {
    $('home').placeholder = '장소명 또는 주소 검색';
    if ($('travel').value === '') setTravelMode('route');
    restoreHome();
  } else {
    $('home').disabled = true;
    $('home').placeholder = '지도 API 연결 후 사용할 수 있어요';
  }
});
