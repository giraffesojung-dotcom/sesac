// 장소 검색 드롭다운 (SCR-02). 출발지·도착지·기본 출발지에서 함께 쓴다.
// 목록에서 장소를 고르기 전의 검색어는 유효한 입력이 아니다. (4.4)
import { api, latest, cancel } from './api.js';

let uid = 0;

export function placeSearch(input, { onChange }) {
  const box = input.closest('.place');
  const list = box.querySelector('.suggest');
  const addr = box.querySelector('.addr');
  const key = 'places-' + ++uid;
  list.id = list.id || key;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');
  input.autocomplete = 'off';

  let selected = null;
  let query = '';
  let items = [];
  let active = -1;
  let timer;

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
  const show = (nodes) => { list.replaceChildren(...nodes); list.hidden = false; input.setAttribute('aria-expanded', 'true'); };
  const message = (text) => { const li = document.createElement('li'); li.className = 'msg'; li.textContent = text; show([li]); };

  function setHint(text = selected?.address || '', error = false) {
    addr.textContent = text;
    addr.classList.toggle('error', error);
    addr.hidden = !text;
  }

  function choose(place, q = query) {
    selected = place;
    query = q;
    input.value = place ? place.name : '';
    setHint();
    close();
    onChange(place, q);
  }

  function render() {
    if (!items.length) return message('검색 결과가 없어요. 다른 장소명이나 주소로 찾아보세요.');
    show(items.map((p, i) => {
      const li = document.createElement('li');
      li.role = 'option';
      li.id = `${list.id}-${i}`;
      li.setAttribute('aria-selected', String(i === active));
      li.innerHTML = '<b></b><small></small>';
      li.firstChild.textContent = p.name;
      li.lastChild.textContent = p.address;
      li.onmousedown = (e) => e.preventDefault(); // blur 전에 선택
      li.onclick = () => choose(p);
      return li;
    }));
    input.setAttribute('aria-activedescendant', active >= 0 ? `${list.id}-${active}` : '');
  }

  async function search(q) {
    message('검색하고 있어요…');
    try {
      const r = await latest(key, (signal) => api.places(q, signal));
      if (!r) return;
      items = r.value;
      active = -1;
      render();
    } catch (e) {
      message(e.code === 'NETWORK' ? '네트워크 연결을 확인하고 다시 검색해 주세요.' : '장소를 검색하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  input.addEventListener('input', () => {
    if (selected) { selected = null; setHint(''); onChange(null, ''); }
    query = input.value.trim();
    clearTimeout(timer);
    if (!query) { cancel(key); items = []; return close(); }
    timer = setTimeout(() => search(query), 250);
  });

  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[Math.max(active, 0)]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  input.addEventListener('blur', () => {
    close();
    if (!selected && input.value.trim()) setHint('목록에서 장소를 선택해 주세요.', true);
  });
  input.addEventListener('focus', () => { if (!selected && items.length && input.value.trim()) render(); });

  return {
    get value() { return selected; },
    get query() { return query; },
    /** 코드에서 값 지정 (onChange는 호출하지 않음) */
    set(place, q = '') {
      clearTimeout(timer);
      cancel(key);
      selected = place;
      query = q;
      items = [];
      input.value = place ? place.name : q;
      setHint();
      close();
    },
    hint: setHint,
  };
}
