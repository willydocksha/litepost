// tiny dom helper
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x != null));
  return el;
};
const $ = (s) => document.querySelector(s);
// api call: sends the selected workspace, handles login and shows errors as a toast
async function api(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), 'X-Workspace': state.ws } });
  // session expired: sign in again, then reload so nothing stale stays on screen
  if (r.status === 401) {
    await authScreen();
    location.reload();
    return new Promise(() => {});
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    // vercel rejects big bodies before the app runs
    if (r.status === 413) data.error = 'File is too large (limit is about 4 MB on this host)';
    if (r.status !== 404) toast(data.error || 'Request failed');
    throw new Error(data.error || 'request failed');
  }
  return data;
}
const put = (url, body) => api(url, { method: 'PUT', body: JSON.stringify(body, stripFile) });
const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body) });

// app state
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const newReq = () => ({
  name: 'New request', method: 'GET', url: '', params: [], headers: [],
  body: { type: 'none', content: '', form: [], contentType: '' },
  auth: { type: 'inherit', token: '', user: '', pass: '', keyName: '', keyValue: '', addTo: 'HEADERS' },
});
const state = {
  items: [], folders: {}, env: { active: '', envs: {} },
  ws: '', wsList: [], user: null, teams: false,
  reqTab: 'params', resTab: 'body', side: 'col', q: '', openDirs: new Set(),
};

// ---------- tabs ----------
// every open request is a tab; state.cur, curPath, histId and res always read and write the active tab
let tabSeq = 0;
let tabsReady = false;
const stripFile = (k, v) => (k === 'fileData' ? undefined : v);
// empty tail rows added by the editors do not count as changes
const emptyRow = (x) => x && typeof x === 'object' && x.on === true && !x.key && !x.value && !x.fileName;
const snap = (c) => JSON.stringify(c, (k, v) => (k === 'fileData' ? undefined : Array.isArray(v) ? v.filter((x) => !emptyRow(x)) : v));
const normReq = (data) => {
  const base = newReq();
  const cur = { ...base, ...structuredClone(data) };
  cur.body = { ...base.body, ...cur.body };
  cur.auth = { ...base.auth, ...cur.auth };
  return cur;
};
const mkTab = (data = newReq(), path = null, histId = null) => {
  const cur = normReq(data);
  return { id: ++tabSeq, cur, curPath: path, histId, res: null, sending: false, saved: snap(cur) };
};
state.tabs = [mkTab()];
state.tab = state.tabs[0];
for (const k of ['cur', 'curPath', 'histId', 'res']) {
  Object.defineProperty(state, k, { get: () => state.tab[k], set: (v) => { state.tab[k] = v; }, enumerable: true });
}
const isDirty = (t) => t.saved !== snap(t.cur);

// ask before a refresh or close while any tab has unsaved changes
window.addEventListener('beforeunload', (e) => {
  if (!state.tabs.some(isDirty)) return;
  e.preventDefault();
  e.returnValue = '';
});

// ---------- icons ----------

// svg icon paths (static strings, never user input)
const ICONS = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  wand: '<path d="m15 4 1 2.5L18.5 7.5 16 8.5 15 11l-1-2.5L11.5 7.5 14 6.5z"/><path d="m4 20 10-10"/><path d="M18 14l.6 1.4L20 16l-1.4.6L18 18l-.6-1.4L16 16l1.4-.6z"/>',
  swap: '<path d="M7 7h13m0 0-3-3m3 3-3 3M17 17H4m0 0 3-3m-3 3 3 3"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  folderPlus: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v6M9 14h6"/>',
  folderOpen: '<path d="M3 8V6a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1"/><path d="M3.5 19.5 6 10h15.5L19 18.5a1.5 1.5 0 0 1-1.4 1H4.6a1 1 0 0 1-1.1-1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  collapse: '<path d="m7 11 5-5 5 5M7 18l5-5 5 5"/>',
  import: '<path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  kebab: '<circle cx="12" cy="5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="19" r="1.3"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-up': '<path d="m18 15-6-6-6 6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  wrap: '<path d="M3 6h18M3 12h14a3 3 0 0 1 0 6h-4m0 0 2-2m-2 2 2 2M3 18h5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  fill: '<path d="M4 12h11m0 0-4-4m4 4-4 4M20 5v14"/>',
  save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8V3M7 21v-7h10v7"/>',
  terminal: '<path d="m5 8 5 4-5 4M12 17h7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14a6.5 6.5 0 0 1 3.5 6"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  export: '<path d="M12 15V3m0 0L8 7m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.3-2.5 4"/><path d="M12 17.2h.01"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="2"/><path d="M2.5 19h19"/>',
  env: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
};
const svg = (n, size = 17) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`;
const icon = (n, size) => h('span', { class: 'ico', innerHTML: svg(n, size) });
// friendly empty state with icon, title and hint
const emptyState = (ic, title, hint) =>
  h('div', { class: 'empty' }, h('div', { class: 'empty-ico' }, icon(ic, 26)), h('div', { class: 'empty-t' }, title), hint ? h('div', { class: 'empty-h' }, hint) : null);


// ---------- button icons ----------

// label to icon, applied to every button and menu row that does not have an icon yet
const BTN_ICONS = [
  [/^send$/i, 'send'], [/^save\b/i, 'save'], [/^curl$/i, 'terminal'], [/^stress$/i, 'bolt'], [/^manage envs$/i, 'env'],
  [/^\+\s*(variable|environment)/i, 'plus'], [/^import\b/i, 'import'], [/^export\b/i, 'export'],
  [/^(cancel|close)$/i, 'close'], [/^(delete|clear all|remove)\b/i, 'trash'],
  [/^(create|add|invite|new workspace)\b/i, 'plus'], [/^(ok|yes|done|apply|rename)\b/i, 'check'],
  [/^members/i, 'users'], [/^change password/i, 'key'], [/^sign out$/i, 'logout'],
  [/^(everything|collections only|environments only|postman collection|insomnia)/i, 'export'],
];
const NO_ICON = '.x, .kebab, .eye, .ib, .dd, .acct-btn, .side-tabs button, .tabs button, .ghost, .fill, .oauth-btn, .auth-switch button';
function decorate(btn) {
  if (btn.dataset.ic || btn.closest('dialog.auth') || btn.matches(NO_ICON) || btn.querySelector('svg')) return;
  const isRow = btn.closest('.menu');
  const lbl = isRow ? btn.querySelector('.lbl') : null;
  const text = (lbl || btn).textContent.trim();
  const hit = BTN_ICONS.find(([re]) => re.test(text));
  if (!hit) return;
  btn.dataset.ic = '1';
  const ic = icon(hit[1], 15);
  if (isRow) {
    btn.classList.add('has-ico');
    lbl?.before(ic);
    return;
  }
  // drop a leading "+" because the plus icon replaces it
  const t = [...btn.childNodes].find((n) => n.nodeType === 3);
  if (t) t.textContent = t.textContent.replace(/^\s*\+\s*/, '');
  btn.classList.add('with-ico');
  btn.prepend(ic);
}
const decorateAll = (root) => root.querySelectorAll?.('button').forEach(decorate);
// watch for dialogs, menus and re-rendered panels
new MutationObserver((muts) => {
  for (const m of muts) m.addedNodes.forEach((n) => { if (n.nodeType === 1) { if (n.tagName === 'BUTTON') decorate(n); decorateAll(n); } });
}).observe(document.body, { childList: true, subtree: true });

// ---------- shared ui: popup, dropdown, modal, toast ----------

// element that new popups and toasts attach to (inside an open dialog they would be hidden otherwise)
const hostEl = () => [...document.querySelectorAll('dialog[open]')].pop() || document.body;

// one popup at a time, closes on outside click, escape, scroll and resize
let pop = null;
function closePopup() {
  if (!pop) return;
  pop.el.remove();
  document.removeEventListener('mousedown', pop.onDown, true);
  document.removeEventListener('keydown', pop.onKey, true);
  document.removeEventListener('scroll', pop.onScroll, true);
  removeEventListener('resize', closePopup);
  pop.anchor.classList.remove('open');
  pop = null;
}

// entries: { label, cls, selected, danger, disabled, header, onpick }
function popup(anchor, entries, opts = {}) {
  // clicking the anchor again closes it
  if (pop && pop.anchor === anchor) return closePopup();
  closePopup();
  const el = h('div', { class: 'menu', role: 'listbox' });
  const rows = [];
  let hi = 0;
  const highlight = (i, scroll) => {
    hi = i;
    rows.forEach((b, j) => b.classList.toggle('hi', j === i));
    if (scroll) rows[i]?.scrollIntoView({ block: 'nearest' });
  };
  entries.filter(Boolean).forEach((e) => {
    if (e.header) return el.append(h('div', { class: 'menu-h' }, e.header));
    const b = h('button', {
      type: 'button', disabled: !!e.disabled, class: [e.danger ? 'danger' : '', e.selected ? 'sel' : ''].join(' ').trim(),
      onmouseenter: () => highlight(rows.indexOf(b)),
      onclick: () => { closePopup(); e.onpick?.(); },
    }, h('span', { class: 'tick' }, e.selected ? icon('check', 15) : null), h('span', { class: 'lbl ' + (e.cls || '') }, e.label));
    if (e.selected) hi = rows.length;
    rows.push(b);
    el.append(b);
  });

  // place below the anchor, flip above when there is no room
  hostEl().append(el);
  const r = anchor.getBoundingClientRect();
  el.style.minWidth = Math.max(opts.matchWidth ? r.width : 0, 160) + 'px';
  const top = r.bottom + 4 + el.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - el.offsetHeight - 4) : r.bottom + 4;
  const left = opts.align === 'right' ? r.right - el.offsetWidth : r.left;
  el.style.top = top + 'px';
  el.style.left = Math.min(Math.max(8, left), innerWidth - el.offsetWidth - 8) + 'px';
  highlight(hi, true);
  anchor.classList.add('open');

  // keyboard: arrows move, enter picks, escape closes
  const onKey = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closePopup(); anchor.focus?.(); }
    else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && rows.length) {
      ev.preventDefault();
      let i = hi;
      do { i = (i + (ev.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length; } while (rows[i].disabled && i !== hi);
      highlight(i, true);
    } else if ((ev.key === 'Enter' || ev.key === ' ') && rows[hi]) { ev.preventDefault(); ev.stopPropagation(); rows[hi].click(); }
  };
  const onDown = (ev) => { if (!el.contains(ev.target) && !anchor.contains(ev.target)) closePopup(); };
  const onScroll = (ev) => { if (!el.contains(ev.target)) closePopup(); };
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('scroll', onScroll, true);
  addEventListener('resize', closePopup);
  pop = { el, anchor, onDown, onKey, onScroll };
}

// kebab style menu: [label, fn, danger] entries
const menu = (anchor, entries) =>
  popup(anchor, entries.map(([label, fn, danger]) => ({ label, danger, onpick: fn })), { align: 'right' });

// custom dropdown that replaces the native select
function dropdown({ id, cls = '', options, value, onchange }) {
  let opts = [];
  let val = value;
  const label = h('span', { class: 'dd-label' });
  const btn = h('button', {
    type: 'button', class: 'dd ' + cls, ...(id ? { id } : {}),
    onclick: () => popup(btn, opts.map((o) => ({
      label: o.label, cls: o.cls, selected: o.value === val,
      onpick: () => { if (o.value !== val) { val = o.value; paint(); onchange?.(val); } },
    })), { matchWidth: true }),
  }, label, icon('chevron', 15));
  const paint = () => {
    const o = opts.find((x) => x.value === val) || opts[0];
    label.textContent = o ? o.label : '';
    label.className = 'dd-label ' + (o?.cls || '');
  };
  btn.setOptions = (list) => { opts = list.map((o) => (typeof o === 'string' ? { value: o, label: o } : o)); paint(); };
  btn.set = (v) => { val = v; paint(); };
  btn.setOptions(options);
  return btn;
}

// number field with − / + steppers in place of the native spinner, arrow keys still work
function numInput({ value, min = 1, max = Infinity, step = 1, unit = '', onchange }) {
  const input = h('input', { type: 'number', inputmode: 'numeric', min, step, value, ...(Number.isFinite(max) ? { max } : {}) });
  const clamp = (v) => Math.min(max, Math.max(min, Math.round(v)));
  const set = (v) => { input.value = clamp(v); onchange?.(+input.value); };
  // typing reports clamped values, leaving the field fixes what is shown
  input.addEventListener('input', () => { if (input.value !== '') onchange?.(clamp(+input.value)); });
  input.addEventListener('blur', () => set(+input.value || min));
  // a step button counts once on press and keeps counting while held, speeding up 10x every 20 repeats
  const stepBtn = (dir, ic, title) => {
    let t;
    let n = 0;
    const stop = () => { clearTimeout(t); clearInterval(t); };
    const bump = () => {
      const d = step * 10 ** Math.floor(n++ / 20);
      // land on a multiple of the bigger step so the numbers stay round
      const v = +input.value || 0;
      set(d > step ? (dir > 0 ? Math.floor(v / d) + 1 : Math.ceil(v / d) - 1) * d : v + dir * d);
    };
    return h('button', {
      type: 'button', class: 'num-step', title, tabIndex: -1,
      onpointerdown: (e) => { e.preventDefault(); n = 0; bump(); t = setTimeout(() => (t = setInterval(bump, 60)), 400); },
      onpointerup: stop, onpointerleave: stop, onpointercancel: stop,
    }, icon(ic, 14));
  };
  return h('div', { class: 'num' }, stepBtn(-1, 'minus', 'Decrease'),
    h('label', { class: 'num-val' }, input, unit ? h('span', { class: 'num-unit' }, unit) : null),
    stepBtn(1, 'plus', 'Increase'));
}

// generic modal, resolves with the value of the clicked button
function modal({ title, content, buttons, onOpen, cls = '' }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'modal ' + cls });
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.append(h('div', { class: 'modal-title' }, title), content,
      h('div', { class: 'row-end' }, buttons.map((b) => h('button', { class: b.cls || '', onclick: () => done(b.value) }, b.label))));
    // escape counts as the cancel button
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(buttons.find((b) => b.cancel)?.value ?? null); });
    document.body.append(dlg);
    dlg.showModal();
    onOpen?.(dlg, done);
  });
}

// replacements for confirm, alert and prompt
const ask = (message, { title = 'Confirm', ok = 'OK', danger = false } = {}) =>
  modal({
    title, content: h('p', { class: 'modal-msg' }, message),
    buttons: [{ label: 'Cancel', value: false, cancel: true }, { label: ok, value: true, cls: danger ? 'danger-btn' : 'primary' }],
    onOpen: (d) => d.querySelector('.row-end button:last-child').focus(),
  });
const tell = (message, title = 'Notice') =>
  modal({
    title, content: h('p', { class: 'modal-msg' }, message),
    buttons: [{ label: 'OK', value: true, cls: 'primary', cancel: true }],
    onOpen: (d) => d.querySelector('.row-end button').focus(),
  });
async function askText(title, { value = '', placeholder = '', ok = 'OK', type = 'text', hint = '', selectFrom = 0 } = {}) {
  const input = h('input', { class: 'modal-input', type, value, placeholder, spellcheck: false });
  // optional helper text under the input
  const content = hint ? h('div', {}, input, h('p', { class: 'modal-hint' }, hint)) : input;
  const r = await modal({
    title, content,
    buttons: [{ label: 'Cancel', value: null, cancel: true }, { label: ok, value: '\0ok', cls: 'primary' }],
    onOpen: (d, done) => {
      input.focus();
      // select only the tail (e.g. the name) so the folder part stays untouched
      input.setSelectionRange(selectFrom, input.value.length);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done('\0ok'); } });
    },
  });
  return r === '\0ok' ? input.value : null;
}

// small message at the bottom
function toast(msg) {
  const t = h('div', { class: 'toast' }, msg);
  hostEl().append(t);
  setTimeout(() => t.classList.add('out'), 1800);
  setTimeout(() => t.remove(), 2200);
}

// ---------- variables and inheritance ----------

// replace {{var}} and <<var>> with active environment values
const sub = (s) => {
  const vars = state.env.envs[state.env.active] || {};
  return String(s ?? '').replace(/(?:\{\{|<<)\s*([\w.-]+)\s*(?:\}\}|>>)/g, (m, k) => (k in vars ? vars[k] : m));
};

// find unresolved variables left in a string
const unresolved = (s) => [...String(s).matchAll(/(?:\{\{|<<)\s*([\w.-]+)\s*(?:\}\}|>>)/g)].map((m) => m[1]);

// ---------- json body highlighting ----------
const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// color keys, strings, numbers, comments and {{vars}} of a json-ish text, returns safe html
function hlJson(text, vars) {
  const wrapVars = (s) => escHtml(s).replace(/(\{\{|&lt;&lt;)\s*([\w.-]+)\s*(\}\}|&gt;&gt;)/g,
    (m, o, k) => `<span class="${k in vars ? 'v-ok' : 'v-miss'}">${m}</span>`);
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\.|[^"\\\n])*"?)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|((?:\{\{|<<)\s*[\w.-]+\s*(?:\}\}|>>))/g;
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += escHtml(text.slice(last, m.index));
    const [all, com, str, colon, kw, num, v] = m;
    out += com ? `<span class="jc">${escHtml(com)}</span>`
      : str ? `<span class="${colon ? 'jk' : 'js'}">${wrapVars(str)}</span>${colon || ''}`
      : kw ? `<span class="jb">${all}</span>` : num ? `<span class="jn">${all}</span>` : wrapVars(v);
    last = m.index + all.length;
  }
  return out + escHtml(text.slice(last));
}

// ---------- variable highlighting in the url ----------
const VAR_G = /(\{\{|<<)\s*([\w.-]+)\s*(\}\}|>>)/g;
const syncUrl = () => { $('#url-hl').scrollLeft = $('#url').scrollLeft; };

// color {{vars}} green when the active environment has them, red when not, and show the resolved url
function paintUrl() {
  const text = $('#url').value;
  const vars = state.env.envs[state.env.active] || {};
  const hl = $('#url-hl');
  const prev = $('#url-prev');
  hl.replaceChildren();
  prev.replaceChildren();
  let last = 0;
  const missing = [];
  for (const m of text.matchAll(VAR_G)) {
    const ok = m[2] in vars;
    hl.append(text.slice(last, m.index), h('span', { class: ok ? 'v-ok' : 'v-miss' }, m[0]));
    if (!ok) missing.push(m[2]);
    last = m.index + m[0].length;
  }
  hl.append(text.slice(last));
  syncUrl();
  // only speak up when something is wrong
  if (!missing.length) return (prev.hidden = true);
  const note = !state.env.active ? 'No environment selected, pick one at the top right'
    : `Not found in "${state.env.active}": ${[...new Set(missing)].join(', ')}`;
  prev.append(h('span', { class: 'pv-note bad' }, note));
  prev.hidden = false;
}

// hovering a variable in the url shows its value
(function urlHover() {
  let ctx;
  document.addEventListener('mousemove', (e) => {
    const u = e.target;
    if (u.id !== 'url') return;
    const text = u.value;
    if (!text.includes('{{') && !text.includes('<<')) return window.lpTip?.hide();
    const cs = getComputedStyle(u);
    ctx ||= document.createElement('canvas').getContext('2d');
    ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
    // mouse x relative to the text start, then find the character under it
    const x = e.clientX - u.getBoundingClientRect().left - parseFloat(cs.paddingLeft) - parseFloat(cs.borderLeftWidth) + u.scrollLeft;
    let hit = null;
    for (const m of text.matchAll(VAR_G)) {
      const x0 = ctx.measureText(text.slice(0, m.index)).width;
      const x1 = ctx.measureText(text.slice(0, m.index + m[0].length)).width;
      if (x >= x0 && x <= x1) { hit = m; break; }
    }
    if (!hit) return window.lpTip?.hide();
    const vars = state.env.envs[state.env.active] || {};
    const k = hit[2];
    const msg = k in vars ? `${k} = ${vars[k] === '' ? '(empty)' : vars[k]}` : state.env.active ? `${k} is not defined in "${state.env.active}"` : `${k}: no environment selected`;
    const r = u.getBoundingClientRect();
    window.lpTip.at(e.clientX + 8, r.bottom + 6, msg);
  });
  document.addEventListener('mouseout', (e) => { if (e.target.id === 'url') window.lpTip?.hide(); });
})();

// resolve auth and headers inherited from parent folders of the current request
function inherited() {
  const parts = (state.curPath || '').split('/');
  parts.pop();
  let auth = null;
  let from = '';
  // nearest folder with a non-inherit auth wins
  for (let i = parts.length; i > 0 && !auth; i--) {
    const p = parts.slice(0, i).join('/');
    const a = state.folders[p]?.auth;
    if (a && a.type !== 'inherit') { auth = a; from = p; }
  }
  // headers merge from root down, deeper folders override
  const headers = [];
  for (let i = 1; i <= parts.length; i++) {
    const m = state.folders[parts.slice(0, i).join('/')];
    (m?.headers || []).filter((x) => x.on && x.key).forEach((x) => headers.push(x));
  }
  return { auth, from, headers };
}

// ---------- request editor ----------

// key/value editor with auto trailing row
function kvEditor(arr) {
  const box = h('div');
  const ensureTail = () => {
    const last = arr[arr.length - 1];
    if (!last || last.key || last.value) {
      const row = { on: true, key: '', value: '' };
      arr.push(row);
      box.append(rowEl(row));
    }
  };
  const rowEl = (row) =>
    h('div', { class: 'kvrow' },
      h('input', { type: 'checkbox', checked: row.on, onchange: (e) => (row.on = e.target.checked) }),
      h('input', { placeholder: 'key', value: row.key, oninput: (e) => { row.key = e.target.value; ensureTail(); } }),
      h('input', { placeholder: 'value', value: row.value, oninput: (e) => { row.value = e.target.value; ensureTail(); } }),
      h('button', { class: 'x', title: 'Remove row', onclick: () => { arr.splice(arr.indexOf(row), 1); draw(); } }, '×'));
  const draw = () => {
    box.replaceChildren();
    arr.forEach((r) => box.append(rowEl(r)));
    ensureTail();
  };
  draw();
  return box;
}

// small labeled input bound to an object field
const field = (label, obj, key, type = 'text') =>
  h('div', { class: 'field' }, h('label', { style: 'width:70px' }, label),
    h('input', { type, value: obj[key], oninput: (e) => (obj[key] = e.target.value) }));

// labeled dropdown bound to obj.type, re-renders the editor on change
// multipart rows: text or file, files are read in the browser and sent as base64
const MAX_FILE = 12 * 1024 * 1024;
const b64 = (f) => new Promise((ok, no) => {
  const fr = new FileReader();
  fr.onload = () => ok(String(fr.result).split(',')[1] || '');
  fr.onerror = no;
  fr.readAsDataURL(f);
});
function mpEditor(arr) {
  const box = h('div');
  // keep one empty row at the end
  const tail = () => {
    const l = arr[arr.length - 1];
    if (!l || l.key || l.value || l.fileName) {
      const row = { on: true, key: '', value: '', kind: 'text' };
      arr.push(row);
      box.append(rowEl(row));
    }
  };
  const rowEl = (row) => {
    const val = h('div', { class: 'mp-val' });
    // value cell switches between a text input and a file button
    const paint = () => {
      val.replaceChildren();
      if (row.kind === 'file') {
        const pick = h('input', { type: 'file', hidden: true, onchange: async (e) => {
          const f = e.target.files[0];
          if (!f) return;
          if (f.size > MAX_FILE) { e.target.value = ''; return toast(`File too large (max ${fmtSize(MAX_FILE)})`); }
          row.fileName = f.name; row.fileType = f.type || 'application/octet-stream'; row.fileSize = f.size;
          row.fileData = await b64(f);
          paint(); tail(); refreshTabs();
        } });
        const lost = row.fileName && !row.fileData;
        val.append(pick, h('button', { type: 'button', class: 'filebtn' + (lost ? ' warn' : ''), title: lost ? 'File contents are not saved, choose it again' : '', onclick: () => pick.click() },
          row.fileName ? `${row.fileName}${row.fileData ? ' · ' + fmtSize(row.fileSize) : ' · choose again'}` : 'Choose file…'));
      } else {
        val.append(h('input', { placeholder: 'value', value: row.value, oninput: (e) => { row.value = e.target.value; tail(); } }));
      }
    };
    paint();
    return h('div', { class: 'kvrow mp' },
      h('input', { type: 'checkbox', checked: row.on, onchange: (e) => (row.on = e.target.checked) }),
      h('input', { placeholder: 'key', value: row.key, oninput: (e) => { row.key = e.target.value; tail(); } }),
      val,
      dropdown({ cls: 'mp-kind', options: [{ value: 'text', label: 'Text' }, { value: 'file', label: 'File' }], value: row.kind || 'text', onchange: (v) => { row.kind = v; paint(); } }),
      h('button', { class: 'x', title: 'Remove row', onclick: () => { arr.splice(arr.indexOf(row), 1); draw(); } }, '×'));
  };
  const draw = () => {
    box.replaceChildren();
    arr.forEach((r) => box.append(rowEl(r)));
    tail();
  };
  draw();
  return box;
}

// ---------- json helpers (tolerate // comments and {{vars}}) ----------

// remove // and /* */ comments, strings are left alone
function jsonStrip(src) {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && src[i + 1] === '*') {
      const j = src.indexOf('*/', i + 2);
      i = j < 0 ? src.length : j + 1;
    } else out += c;
  }
  return out;
}

// converter: a pasted list (one per line or comma separated) to an array-like text
async function listToArray(ta) {
  // the dialog steals focus, remember where the caret was
  const [a, b] = [ta.selectionStart, ta.selectionEnd];
  const input = h('textarea', { class: 'lta-in', placeholder: 'Paste a list here, one item per line or separated by commas', spellcheck: false, value: ta.value.slice(a, b) });
  const out = h('textarea', { class: 'lta-out', readOnly: true, spellcheck: false, placeholder: '["…"]' });
  const count = h('span', { class: 'lta-n' });
  // radio group, returns its row and a getter
  const group = (name, title, opts, def) => {
    const els = opts.map(([v, label]) => h('label', { class: 'lta-opt' }, h('input', { type: 'radio', name: 'lta-' + name, value: v, checked: v === def, onchange: paint }), label));
    return [h('div', { class: 'lta-row' }, h('span', { class: 'lta-h' }, title), ...els), () => els.find((l) => l.firstChild.checked).firstChild.value];
  };
  const [qRow, quote] = group('q', 'Quotes', [['"', '"  "'], ["'", "'  '"], ['', 'None']], '"');
  const [bRow, brack] = group('b', 'Brackets', [['[', '[ ]'], ['{', '{ }'], ['(', '( )'], ['', 'None']], '[');
  const chk = (label, on) => { const c = h('input', { type: 'checkbox', checked: on, onchange: paint }); return [h('label', { class: 'lta-opt' }, c, label), c]; };
  const [lUniq, cUniq] = chk('Remove duplicates', true);
  const [lNum, cNum] = chk('Keep numbers unquoted', false);
  const [lOne, cOne] = chk('One item per line', true);
  const PAIRS = { '[': ']', '{': '}', '(': ')', '': '' };
  // split, trim, drop empty, quote and wrap
  function paint() {
    let items = input.value.split(/[\n,;]+/).map((x) => x.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
    if (cUniq.checked) items = [...new Set(items)];
    const qt = quote();
    const q = items.map((x) => {
      if (!qt || (cNum.checked && /^-?\d+(\.\d+)?$/.test(x))) return x;
      return qt === '"' ? JSON.stringify(x) : "'" + x.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
    });
    const [o, c] = [brack(), PAIRS[brack()]];
    out.value = !q.length ? '' : cOne.checked && q.length > 1 ? o + '\n' + q.map((x) => '\t' + x).join(',\n') + '\n' + c : o + q.join(', ') + c;
    count.textContent = q.length ? q.length + ' item' + (q.length > 1 ? 's' : '') : '';
  }
  input.addEventListener('input', paint);
  const r = await modal({
    title: 'List converter', cls: 'lta',
    content: h('div', { class: 'lta-box' },
      h('div', { class: 'lta-h' }, 'List'), input,
      qRow, bRow, h('div', { class: 'lta-row' }, lUniq, lNum, lOne),
      h('div', { class: 'lta-h' }, 'Result ', count), out),
    buttons: [{ label: 'Cancel', value: null, cancel: true }, { label: 'Copy', value: 'copy' }, { label: 'Insert', value: 'ins', cls: 'primary' }],
    onOpen: () => { paint(); input.focus(); },
  });
  if (!r || !out.value) return;
  if (r === 'copy') { navigator.clipboard?.writeText(out.value); return toast('Copied'); }
  // replace the selection, or insert at the caret
  ta.focus();
  ta.setSelectionRange(a, b);
  if (!document.execCommand('insertText', false, out.value)) {
    ta.setRangeText(out.value, a, b, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

// pretty print without parsing, so comments and {{vars}} survive
function jsonFormat(src) {
  const lines = [];
  let line = '', depth = 0, lineDepth = 0, nl = false;
  const add = (s) => { if (!line) lineDepth = depth; line += s; };
  const flush = () => { if (line.trim()) lines.push('\t'.repeat(lineDepth) + line.trim()); line = ''; };
  const nextCh = (i) => { while (i < src.length && /\s/.test(src[i])) i++; return src[i]; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\n') nl = true;
    if (/\s/.test(c)) continue;
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      add(src.slice(i, j + 1));
      i = j;
    } else if (c === '{' && src[i + 1] === '{') {
      // keep {{var}} in one piece
      const j = src.indexOf('}}', i);
      const e = j < 0 ? src.length : j + 2;
      add(src.slice(i, e));
      i = e - 1;
    } else if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      let e;
      if (src[i + 1] === '/') { e = src.indexOf('\n', i); if (e < 0) e = src.length; } else { e = src.indexOf('*/', i + 2); e = e < 0 ? src.length : e + 2; }
      const text = src.slice(i, e).trim();
      // trailing comment stays on the previous line, others get their own
      if (!line && !nl && lines.length) lines[lines.length - 1] += ' ' + text;
      else { if (nl) flush(); add(text); flush(); }
      i = e - 1;
    } else if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      if (nextCh(i + 1) === close) { add(c + close); i = src.indexOf(close, i + 1); } else { add(c); flush(); depth++; }
    } else if (c === '}' || c === ']') {
      flush(); depth = Math.max(0, depth - 1); add(c);
    } else if (c === ',') { add(','); flush(); }
    else if (c === ':') add(': ');
    else add(c);
    if (c !== '\n') nl = false;
  }
  flush();
  return lines.join('\n');
}

const TYPE_LABEL = {
  none: 'None', json: 'JSON', text: 'Text', form: 'Form (URL-encoded)', multipart: 'Multipart (files)',
  inherit: 'Inherit from folder', bearer: 'Bearer token', basic: 'Basic auth', apikey: 'API key',
};
const typeSelect = (obj, options) =>
  h('div', { class: 'field' }, h('label', { style: 'width:70px' }, 'Type'),
    dropdown({ options: options.map((o) => ({ value: o, label: TYPE_LABEL[o] || o })), value: obj.type, onchange: (v) => { obj.type = v; renderReq(); } }));

// remember collapsed state
const saveHide = () => { try { localStorage.setItem('lp-reqhide', state.reqHide ? '1' : ''); } catch {} };
try { state.reqHide = !!localStorage.getItem('lp-reqhide'); } catch {}

// click on the dark backdrop dismisses a dialog (never the login screen)
document.addEventListener('mousedown', (e) => {
  const d = e.target;
  if (!(d instanceof HTMLDialogElement) || !d.open || d.classList.contains('auth')) return;
  const r = d.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  if (inside) return;
  // same path as pressing Escape, so modals resolve their promise
  const ev = new Event('cancel', { cancelable: true });
  d.dispatchEvent(ev);
  if (!ev.defaultPrevented) d.close();
});

// custom tooltips: replaces native title popups
(function tips() {
  const tip = h('div', { id: 'tip' });
  document.body.append(tip);
  let timer, cur;
  // move into the open dialog, it would be hidden behind it otherwise
  const mount = () => { const host = hostEl(); if (tip.parentNode !== host) host.append(tip); };
  const hide = () => { clearTimeout(timer); tip.classList.remove('show'); cur = null; };
  // show a tip at a point, used for the variable values inside the url
  window.lpTip = {
    at(x, y, text) {
      clearTimeout(timer);
      mount();
      tip.textContent = text;
      tip.classList.add('show');
      const w = tip.offsetWidth;
      tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, x)) + 'px';
      tip.style.top = y + 'px';
    },
    hide,
  };
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest && e.target.closest('[title],[data-tip]');
    if (!el || el === cur) return;
    // move native title into data-tip so the browser stays quiet
    if (el.hasAttribute('title')) { el.dataset.tip = el.getAttribute('title'); el.removeAttribute('title'); }
    if (!el.dataset.tip) return;
    hide(); cur = el;
    timer = setTimeout(() => {
      mount();
      tip.textContent = el.dataset.tip;
      const r = el.getBoundingClientRect();
      tip.classList.add('show');
      const w = tip.offsetWidth;
      tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
      const below = r.bottom + 8 + tip.offsetHeight < innerHeight;
      tip.style.top = (below ? r.bottom + 8 : r.top - tip.offsetHeight - 8) + 'px';
    }, 120);
  });
  document.addEventListener('mouseout', (e) => { if (cur && !cur.contains(e.relatedTarget)) hide(); });
  document.addEventListener('mousedown', hide);
  document.addEventListener('scroll', hide, true);
})();

// render request editor tabs
function renderReq() {
  const r = state.cur;
  $('#method').set(r.method);
  $('#url').value = r.url;
  paintUrl();
  const tabs = ['params', 'headers', 'body', 'auth'];
  // tabs show how many rows are set
  const count = (t) => (t === 'params' || t === 'headers' ? r[t].filter((x) => x.on && x.key).length : 0);
  $('#req-tabs').replaceChildren(...tabs.map((t) =>
    h('button', { class: t === state.reqTab && !state.reqHide ? 'on' : '', onclick: () => {
      // clicking the active tab toggles the panel, other tabs open it
      state.reqHide = t === state.reqTab && !state.reqHide;
      state.reqTab = t; saveHide(); renderReq();
    } }, t[0].toUpperCase() + t.slice(1),
      count(t) ? h('span', { class: 'badge' }, String(count(t))) : null)));
  // collapse / expand toggle at the end of the tab row
  $('#req-tabs').append(h('span', { class: 'grow' }),
    h('button', { class: 'tab-fold', title: state.reqHide ? 'Expand request details' : 'Collapse request details',
      onclick: () => { state.reqHide = !state.reqHide; saveHide(); renderReq(); } },
      icon(state.reqHide ? 'chevron-down' : 'chevron-up', 15)));
  // clicking empty space in the tab row also toggles the panel
  $('#req-tabs').onclick = (e) => {
    if (e.target !== $('#req-tabs') && !e.target.classList.contains('grow')) return;
    state.reqHide = !state.reqHide; saveHide(); renderReq();
  };
  const body = $('#req-body');
  body.replaceChildren();
  body.hidden = !!state.reqHide;
  // folded panel shrinks to its tab row
  $('#req-panel').classList.toggle('folded', !!state.reqHide);
  $('#req-grip').classList.toggle('off', !!state.reqHide);
  body.classList.toggle('fill', state.reqTab === 'body' && (r.body.type === 'json' || r.body.type === 'text'));
  if (state.reqHide) return;
  const inh = inherited();
  if (state.reqTab === 'params') body.append(kvEditor(r.params));
  if (state.reqTab === 'headers') {
    if (inh.headers.length) body.append(h('p', { class: 'note' }, 'Inherited from folders: ' + inh.headers.map((x) => x.key).join(', ')));
    body.append(kvEditor(r.headers));
  }
  if (state.reqTab === 'auth') {
    body.append(typeSelect(r.auth, ['inherit', 'none', 'bearer', 'basic', 'apikey']));
    if (r.auth.type === 'inherit') {
      body.append(h('p', { class: 'note' }, !state.curPath ? 'Save into a folder to inherit its auth.'
        : inh.auth ? `Using ${inh.auth.type} auth from folder "${inh.from}"` : 'No auth set on parent folders.'));
    }
    if (r.auth.type === 'bearer') body.append(field('Token', r.auth, 'token'));
    if (r.auth.type === 'basic') body.append(field('User', r.auth, 'user'), field('Pass', r.auth, 'pass', 'password'));
    if (r.auth.type === 'apikey') {
      body.append(field('Key', r.auth, 'keyName'), field('Value', r.auth, 'keyValue'),
        h('div', { class: 'field' }, h('label', { style: 'width:70px' }, 'Add to'),
          dropdown({ options: ['HEADERS', 'QUERY_PARAMS'], value: r.auth.addTo, onchange: (v) => (r.auth.addTo = v) })));
    }
  }
  if (state.reqTab === 'body') {
    body.append(typeSelect(r.body, ['none', 'json', 'text', 'form', 'multipart']));
    if (r.body.type === 'json' || r.body.type === 'text') {
      const ta = h('textarea', { class: 'body', spellcheck: false, value: r.body.content, oninput: (e) => (r.body.content = e.target.value) });
      // format button for json bodies, also on Cmd/Ctrl+Shift+F
      const fmt = () => {
        if (!ta.value.trim()) return;
        ta.value = r.body.content = jsonFormat(ta.value);
        ta.dispatchEvent(new Event('input'));
        toast('JSON formatted');
      };
      if (r.body.type === 'json') {
        body.firstChild.append(
          h('button', { class: 'fmt', title: 'Format JSON (Cmd/Ctrl+Shift+F)', onclick: fmt }, icon('wand', 15), 'Format'),
          h('button', { class: 'fmt', title: 'Turn a list into an array with quotes and brackets', onclick: () => listToArray(ta) }, icon('swap', 15), 'List converter'));
        ta.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') { e.preventDefault(); fmt(); } });
      }
      // tab types a tab instead of moving focus, shift+tab removes one, multi line selections indent
      ta.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        const { selectionStart: a, selectionEnd: b, value: v } = ta;
        const multi = v.slice(a, b).includes('\n');
        if (!multi && !e.shiftKey) return void document.execCommand('insertText', false, '\t');
        // work on the whole lines touched by the selection
        const from = v.lastIndexOf('\n', a - 1) + 1;
        let to = v.indexOf('\n', b);
        if (to < 0) to = v.length;
        const lines = v.slice(from, to).split('\n');
        const out = lines.map((l) => (e.shiftKey ? l.replace(/^(\t| {1,4})/, '') : '\t' + l)).join('\n');
        ta.setSelectionRange(from, to);
        document.execCommand('insertText', false, out);
        ta.setSelectionRange(from, from + out.length);
      });
      // variables used in the body and whether the environment has them
      const note = h('div', { class: 'var-note' });
      const paintNote = () => {
        const vars = state.env.envs[state.env.active] || {};
        const names = [...new Set([...ta.value.matchAll(VAR_G)].map((m) => m[2]))];
        note.replaceChildren(...names.map((n) => h('span', { class: n in vars ? 'v-ok' : 'v-miss', title: n in vars ? 'Found in the environment' : state.env.active ? `Not in "${state.env.active}"` : 'No environment selected' }, (n in vars ? '✓ ' : '✗ ') + n)));
        note.hidden = !names.length;
      };
      ta.addEventListener('input', paintNote);
      paintNote();
      // json gets a color layer under a transparent textarea
      if (r.body.type === 'json') {
        const hl = h('pre', { class: 'body-hl', 'aria-hidden': 'true' });
        const wrap = h('div', { class: 'bodywrap' }, hl, ta);
        const paintNow = () => {
          hl.innerHTML = hlJson(ta.value, state.env.envs[state.env.active] || {}) + '\n';
          // keep text width equal to the textarea when its scrollbar shows
          hl.style.paddingRight = 11 + ta.offsetWidth - ta.clientWidth - 2 + 'px';
          hl.scrollTop = ta.scrollTop;
        };
        // fast typing repaints at most once per frame
        let queued = 0;
        const paint = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; paintNow(); }); };
        ta.addEventListener('input', paint);
        ta.addEventListener('scroll', () => { hl.scrollTop = ta.scrollTop; });
        new ResizeObserver(paint).observe(ta);
        paintNow();
        body.append(wrap, note);
      } else body.append(ta, note);
    }
    if (r.body.type === 'form') body.append(kvEditor(r.body.form));
    if (r.body.type === 'multipart') body.append(mpEditor(r.body.form));
  }
}

// build the final outgoing request from state
function build() {
  const r = state.cur;
  const inh = inherited();
  const headers = {};
  // case-insensitive header setter
  const setH = (k, v) => {
    for (const e of Object.keys(headers)) if (e.toLowerCase() === k.toLowerCase()) delete headers[e];
    headers[k] = v;
  };
  const has = (n) => Object.keys(headers).some((k) => k.toLowerCase() === n);

  // folder headers first, then auth, then request headers (most specific wins)
  inh.headers.forEach((x) => setH(sub(x.key), sub(x.value)));
  const query = r.params.filter((p) => p.on && p.key).map((p) => [sub(p.key), sub(p.value)]);
  const a = r.auth.type === 'inherit' ? inh.auth || { type: 'none' } : r.auth;
  if (a.type === 'bearer' && a.token) {
    // do not double the prefix when the token already has it
    const t = sub(a.token);
    setH('Authorization', /^bearer\s/i.test(t) ? t : 'Bearer ' + t);
  }
  if (a.type === 'basic') {
    const raw = sub(a.user) + ':' + sub(a.pass);
    setH('Authorization', 'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(raw))));
  }
  if (a.type === 'apikey' && a.keyName) {
    if (a.addTo === 'QUERY_PARAMS') query.push([sub(a.keyName), sub(a.keyValue)]);
    else setH(sub(a.keyName), sub(a.keyValue));
  }
  r.headers.filter((x) => x.on && x.key).forEach((x) => setH(sub(x.key), sub(x.value)));

  // url with query string
  let url = sub(r.url).trim();
  const qs = query.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  if (url && !/^https?:\/\//i.test(url)) url = 'http://' + url;

  // body by type
  let body;
  let multipart;
  const rows = (r.body.form || []).filter((x) => x.on && x.key).map((x) => ({ key: sub(x.key), value: sub(x.value) }));
  if (r.body.type === 'json' || r.body.type === 'text') {
    body = sub(r.body.content);
    // comments are fine in the editor but not valid in a json body
    if (r.body.type === 'json' && /\/[\/*]/.test(body)) body = jsonStrip(body);
    if (!has('content-type')) setH('Content-Type', r.body.contentType || (r.body.type === 'json' ? 'application/json' : 'text/plain'));
  }
  if (r.body.type === 'form') {
    body = rows.map((x) => encodeURIComponent(x.key) + '=' + encodeURIComponent(x.value)).join('&');
    if (!has('content-type')) setH('Content-Type', 'application/x-www-form-urlencoded');
  }
  if (r.body.type === 'multipart') {
    multipart = (r.body.form || []).filter((x) => x.on && x.key).map((x) => x.kind === 'file'
      ? { key: sub(x.key), value: '', fileName: x.fileName, file: x.fileData ? { name: x.fileName, type: x.fileType, data: x.fileData } : null }
      : { key: sub(x.key), value: sub(x.value) });
  }
  const lostFiles = (multipart || []).filter((f) => 'fileName' in f && !f.file).map((f) => f.key);

  // variables that no environment value could fill
  const missing = [...new Set(unresolved(url + JSON.stringify(headers)))];
  return { method: r.method, url, headers, body, multipart, missing, lostFiles };
}

// ---------- send and response ----------

// true when the url points at the user's own machine
function isLocalUrl(u) {
  try {
    const host = new URL(u).hostname;
    return ['localhost', '127.0.0.1', '[::1]'].includes(host) || host.endsWith('.localhost');
  } catch { return false; }
}

// headers most local servers accept in a cors preflight
const CORS_SAFE_HEADERS = new Set(['accept', 'accept-language', 'content-language', 'content-type', 'authorization']);

// split headers into the ones kept and the custom ones a strict cors config may reject
function splitCustomHeaders(headers) {
  const kept = {};
  const dropped = [];
  for (const [k, v] of Object.entries(headers || {})) {
    if (CORS_SAFE_HEADERS.has(k.toLowerCase())) kept[k] = v;
    else dropped.push(k);
  }
  return { kept, dropped };
}

// send from the browser, and for localhost retry without custom headers when cors blocks them
async function sendFromBrowser(r, signal) {
  const res = await sendFromBrowserOnce(r, signal);
  if (!res.error || !isLocalUrl(r.url)) return res;
  const { kept, dropped } = splitCustomHeaders(r.headers);
  if (!dropped.length) return res;
  const retry = await sendFromBrowserOnce({ ...r, headers: kept }, signal);
  if (retry.error) return res;
  // tell the user which headers were left out
  return { ...retry, note: `Sent without ${dropped.join(', ')}: the server's CORS rules did not allow ${dropped.length > 1 ? 'them' : 'it'}`, droppedHeaders: dropped };
}

// perform the request from the browser once, shaped like the server's response
async function sendFromBrowserOnce(r, signal) {
  const started = Date.now();
  try {
    const init = { method: r.method, headers: r.headers || {}, signal, redirect: 'follow' };
    if (!['GET', 'HEAD'].includes(r.method)) {
      if (r.multipart) {
        const fd = new FormData();
        r.multipart.forEach((f) => {
          if (f.file?.data) fd.append(f.key, new Blob([Uint8Array.from(atob(f.file.data), (c) => c.charCodeAt(0))], { type: f.file.type || 'application/octet-stream' }), f.file.name || 'file');
          else fd.append(f.key, f.value ?? '');
        });
        init.body = fd;
        // let fetch set the multipart boundary
        for (const k of Object.keys(init.headers)) if (k.toLowerCase() === 'content-type') delete init.headers[k];
      } else if (r.body) init.body = r.body;
    }
    const res = await fetch(r.url, init);
    const buf = new Uint8Array(await res.arrayBuffer());
    return {
      status: res.status,
      statusText: res.statusText,
      time: Date.now() - started,
      size: buf.length,
      headers: [...res.headers.entries()],
      body: new TextDecoder().decode(buf),
      truncated: false,
    };
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    return { error: `${e.message}. The browser could not reach ${r.url}: check the server is running and allows CORS, and allow local network access for this site if the browser asks.`, time: Date.now() - started };
  }
}

// history body limit on the server, see util.js
const HIST_BODY_MAX = 100 * 1024;

// send request and show response
async function send() {
  const tab = state.tab;
  if (tab.sending) return;
  const out = build();
  if (!out.url) return;
  if (out.missing.length) {
    state.res = { error: `Unresolved variables: ${out.missing.join(', ')}. Pick an environment (top right) or define them.`, time: 0 };
    return renderRes();
  }
  if (out.lostFiles.length) {
    state.res = { error: `Choose the file again for: ${out.lostFiles.join(', ')}. File contents are not saved with the request.`, time: 0 };
    return renderRes();
  }
  // an empty variable in the host part leaves a url without host
  if (/^https?:\/\/(\/|$)/i.test(out.url)) {
    state.res = { error: `URL has no host (${out.url}). A variable used in the url is probably empty in the active environment "${state.env.active || 'none'}". Open Manage envs and fill it in.`, time: 0 };
    return renderRes();
  }
  tab.sending = true;
  tab.sentAt = Date.now();
  tab.abort = new AbortController();
  // live timer, stops when the request ends
  tab.timer = setInterval(() => { const el = document.getElementById('el-time'); if (el && state.tab === tab) el.textContent = elapsed(tab); }, 100);
  applyRole();
  renderRes();
  renderTabs();
  // draft lets the server keep the editor state in history
  const { missing, lostFiles, ...sent } = out;
  let res;
  try {
    // a local url can only be reached from the browser, so call it from here
    const local = isLocalUrl(sent.url) && !isLocalUrl(location.href) ? await sendFromBrowser(sent, tab.abort.signal) : undefined;
    // the server keeps at most 100 KB per history entry, so a big body is not uploaded whole
    const clientResult = local && { ...local, body: (local.body || '').slice(0, HIST_BODY_MAX), truncated: (local.body || '').length > HIST_BODY_MAX };
    const echo = await api('/api/send', { method: 'POST', signal: tab.abort.signal, body: JSON.stringify({ ...sent, draft: tab.cur, clientResult }, stripFile) });
    res = local || echo;
  } catch (e) {
    res = e.name === 'AbortError' ? { error: 'Request cancelled', time: Date.now() - tab.sentAt } : null;
  }
  clearInterval(tab.timer);
  tab.sending = false;
  if (!res) {
    applyRole();
    if (state.tab === tab) renderRes();
    return renderTabs();
  }
  tab.histId = null;
  // keep file contents out of memory once sent
  // show the headers that actually went out after a cors retry
  const sentHeaders = res.droppedHeaders ? splitCustomHeaders(sent.headers).kept : sent.headers;
  tab.res = { ...res, req: { ...sent, headers: sentHeaders, multipart: sent.multipart?.map(({ file, ...f }) => (file ? { ...f, value: '@' + file.name } : f)) } };
  applyRole();
  // the response belongs to the tab that sent it, it may not be the active one anymore
  if (state.tab === tab) renderRes();
  renderTabs();
  if (state.histPage) renderHistoryPage();
}

// human readable size
const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B');

// the request as it was sent, shown in the response panel
function reqText(q) {
  let t = `${q.method} ${q.url}\n\n` + Object.entries(q.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  if (q.multipart) t += '\n\n[multipart/form-data]\n' + q.multipart.map((f) => `${f.key} = ${f.file ? '@' + f.file.name : f.fileName ? '@' + f.fileName : f.value}`).join('\n');
  else if (q.body) { let b = q.body; try { b = JSON.stringify(JSON.parse(b), null, '\t'); } catch { /* keep raw */ } t += '\n\n' + b; }
  return t;
}

// render response panel
const elapsed = (t) => ((Date.now() - t.sentAt) / 1000).toFixed(1) + ' s';

// pretty json text and highlighted html, cached per response object
const prettyCache = new WeakMap();
function pretty(res) {
  let pv = prettyCache.get(res);
  if (!pv) {
    pv = { text: res.body, isJson: false, html: null };
    try { pv.text = JSON.stringify(JSON.parse(res.body), null, 2); pv.isJson = true; } catch { /* keep raw text */ }
    prettyCache.set(res, pv);
  }
  return pv;
}

function renderRes() {
  const res = state.res;
  const tabs = res?.req ? ['body', 'headers', 'request'] : ['body', 'headers'];
  if (!tabs.includes(state.resTab)) state.resTab = 'body';
  $('#res-tabs').replaceChildren(...tabs.map((t) =>
    h('button', { class: t === state.resTab ? 'on' : '', onclick: () => { state.resTab = t; renderRes(); } }, t[0].toUpperCase() + t.slice(1))));
  const meta = $('#res-meta');
  const body = $('#res-body');
  meta.replaceChildren();
  body.replaceChildren();
  body.classList.remove('has-frame');
  // request in flight: spinner, live timer and a cancel button
  const tab = state.tab;
  if (tab.sending) {
    meta.append(h('span', { class: 'pill s0 sending' }, 'Sending'), h('span', { class: 'stat' }, 'Time ', h('b', { id: 'el-time' }, elapsed(tab))));
    return body.append(h('div', { class: 'res-loading' }, h('div', { class: 'spin big' }),
      h('div', { class: 'rl-t' }, 'Sending request…'),
      h('div', { class: 'rl-s' }, tab.cur.method + ' ' + sub(tab.cur.url || '')),
      h('button', { class: 'ghost', onclick: () => tab.abort?.abort() }, 'Cancel')));
  }
  if (!res) return body.append(emptyState('send', 'No response yet', 'Enter a URL and press Send, or use Cmd/Ctrl + Enter'));
  if (res.error) meta.append(h('span', { class: 'pill s0' }, 'Error'), h('span', {}, res.time + ' ms'));
  else {
    meta.append(h('span', { class: 'pill s' + String(res.status)[0] }, `${res.status} ${res.statusText}`),
      h('span', { class: 'stat' }, 'Time ', h('b', {}, res.time + ' ms')), h('span', { class: 'stat' }, 'Size ', h('b', {}, fmtSize(res.size))),
      h('span', { class: 'grow' }),
      h('button', { class: 'ghost', onclick: () => navigator.clipboard.writeText(res.body).then(() => toast('Body copied')) }, icon('copy', 14), 'Copy body'));
  }
  if (res.at) meta.append(h('span', { class: 'chip', title: new Date(res.at).toLocaleString() }, 'From history · ' + ago(res.at)));
  // headers dropped by the localhost cors retry
  if (res.droppedHeaders) meta.append(h('span', { class: 'chip', title: res.note }, 'Without ' + res.droppedHeaders.join(', ')));
  // certificate skipped by the server's ssl retry
  if (res.insecure) meta.append(h('span', { class: 'chip', title: res.note }, 'SSL not verified'));
  if (state.resTab === 'request') return body.append(h('pre', {}, reqText(res.req)));
  if (res.error) return body.append(h('pre', {}, res.error));
  if (state.resTab === 'headers') {
    return body.append(h('table', {}, res.headers.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))));
  }
  // pretty print json when possible, worked out once per response
  const pv = pretty(res);
  let text = pv.text;
  let isJson = pv.isJson;
  // pretty/raw switch, only for json
  if (isJson) {
    meta.querySelector('.grow')?.after(h('button', { class: 'ghost', onclick: () => { state.resRaw = !state.resRaw; renderRes(); } }, state.resRaw ? 'Pretty' : 'Raw'));
    if (state.resRaw) { text = res.body; isJson = false; }
  }
  // html responses (django pages, error screens) render in a sandboxed frame, scripts stay off
  const ct = (res.headers.find(([k]) => k.toLowerCase() === 'content-type') || [])[1] || '';
  if (!isJson && (/html/i.test(ct) || /^\s*(<!doctype html|<html)/i.test(res.body))) {
    meta.querySelector('.grow')?.after(h('button', { class: 'ghost', onclick: () => { state.htmlRaw = !state.htmlRaw; renderRes(); } }, state.htmlRaw ? 'Preview' : 'Raw'));
    if (!state.htmlRaw) {
      body.classList.add('has-frame');
      return body.append(h('iframe', { class: 'res-frame', sandbox: '', srcdoc: res.body, title: 'HTML response' }));
    }
  }
  const pre = h('pre', {});
  // color json tokens, text is escaped first so nothing from the response runs as html
  if (isJson && text.length < 400000) {
    pv.html ??= text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
        (m, s, colon, kw, num) => (s ? `<span class="${colon ? 'jk' : 'js'}">${s}</span>${colon || ''}` : kw ? `<span class="jb">${m}</span>` : `<span class="jn">${m}</span>`));
    pre.innerHTML = pv.html;
  } else pre.textContent = text;
  if (res.truncated) pre.append('\n\n… truncated');
  body.append(pre);
}

// copy current request as curl command
function copyCurl() {
  const o = build();
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
  let cmd = `curl -X ${o.method} ${q(o.url)}`;
  for (const [k, v] of Object.entries(o.headers)) {
    if (o.multipart && k.toLowerCase() === 'content-type') continue;
    cmd += ` \\\n  -H ${q(k + ': ' + v)}`;
  }
  if (o.body) cmd += ` \\\n  --data-raw ${q(o.body)}`;
  (o.multipart || []).forEach((f) => (cmd += ` \\\n  -F ${q(f.key + '=' + (f.file ? '@' + f.file.name : f.fileName ? '@' + f.fileName : f.value))}`));
  navigator.clipboard.writeText(cmd).then(() => toast('cURL copied'));
}

// ---------- stress test ----------

// last used settings, remembered
const stressCfg = (() => { try { return JSON.parse(localStorage.getItem('lp.stress')) || {}; } catch { return {}; } })();
const ms = (v) => (v == null ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + ' s' : (v < 10 ? v.toFixed(1) : Math.round(v)) + ' ms');

// plain explanations for common status codes, others fall back to their class
const CODE_TIPS = {
  200: 'OK: the request succeeded.',
  201: 'Created: the request succeeded and made something new.',
  204: 'No Content: the request succeeded, with an empty response.',
  400: 'Bad Request: the server did not accept the data that was sent.',
  401: 'Unauthorized: the login or token is missing, wrong or expired.',
  403: 'Forbidden: the server refused access to this.',
  404: 'Not Found: nothing exists at this URL.',
  405: 'Method Not Allowed: this URL does not accept this method.',
  408: 'Request Timeout: the server gave up waiting for the request.',
  413: 'Content Too Large: the request body is bigger than the server allows.',
  422: 'Unprocessable Content: the data was understood but is not valid.',
  429: 'Too Many Requests: a rate limit was hit.',
  500: 'Internal Server Error: the app hit an error while handling the request.',
  502: 'Bad Gateway: the server in front got no valid answer from the app behind it.',
  503: 'Service Unavailable: the server is overloaded or down for the moment.',
  504: 'Gateway Timeout: the app behind the front server took too long to answer.',
};
const CODE_CLASS = { 2: 'Success: the request was accepted.', 3: 'Redirect: the server pointed to another URL.', 4: 'Client error: the server rejected the request.', 5: 'Server error: the server failed to handle the request.' };
const codeTip = (c) => CODE_TIPS[c] || CODE_CLASS[c[0]] || '';

// small single-series line chart with a hover readout, one per measure (never two scales on one chart)
function sparkline(title, fmt) {
  const W = 300, H = 64;
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  const dot = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  // vertical crosshair, a circle would stretch with the non-uniform scale
  dot.setAttribute('y1', 0);
  dot.setAttribute('y2', H);
  dot.style.display = 'none';
  svg.append(line, dot);
  const read = h('span', { class: 'sp-read' });
  const box = h('div', { class: 'sp' }, h('div', { class: 'sp-head' }, h('span', {}, title), read), svg);
  let pts = [];
  // y scale starts at zero, x spans the samples
  const xy = (i, v, top) => [pts.length > 1 ? (i / (pts.length - 1)) * W : W / 2, H - 4 - (v / (top || 1)) * (H - 10)];
  const draw = () => {
    const top = Math.max(...pts.map((p) => p.v), 0);
    line.setAttribute('points', pts.map((p, i) => xy(i, p.v, top).join(',')).join(' '));
    const last = pts[pts.length - 1];
    read.textContent = last ? fmt(last.v) : '';
  };
  // hover shows the value at the nearest sample
  svg.addEventListener('mousemove', (e) => {
    if (!pts.length) return;
    const r = svg.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1));
    const p = pts[Math.max(0, Math.min(pts.length - 1, i))];
    const [x] = xy(pts.indexOf(p), p.v, 1);
    dot.setAttribute('x1', x);
    dot.setAttribute('x2', x);
    dot.style.display = '';
    read.textContent = `${fmt(p.v)} at ${(p.t / 1000).toFixed(1)} s`;
  });
  svg.addEventListener('mouseleave', () => { dot.style.display = 'none'; draw(); });
  box.push = (t, v) => { if (v != null) { pts.push({ t, v }); draw(); } };
  box.reset = () => { pts = []; draw(); };
  return box;
}

// dialog: settings, start/stop, live numbers and charts
async function stressDialog() {
  const out = build();
  if (!out.url) return toast('Enter a URL first');
  if (out.missing.length) return tell(`Unresolved variables: ${out.missing.join(', ')}. Pick an environment or define them first.`, 'Stress test');
  if (out.lostFiles.length) return tell(`Choose the file again for: ${out.lostFiles.join(', ')}.`, 'Stress test');
  // the litepost server fires the requests, a hosted one cannot reach this machine
  if (isLocalUrl(out.url) && !isLocalUrl(location.href)) {
    return tell('This URL points at your own machine, which this hosted Litepost cannot reach. Run Litepost locally (npm start) to stress test a local server.', 'Stress test');
  }
  const { missing, lostFiles, ...req } = out;
  const cfg = { mode: 'count', total: 100, duration: 10, concurrency: 10, timeout: 10, ...stressCfg };

  // the server caps every setting, remembered values may come from before a limit changed
  const lim = state.stress;
  for (const k of ['total', 'duration', 'concurrency', 'timeout']) cfg[k] = Math.min(cfg[k], lim[k]);
  const why = lim.hosted ? ' The limit is lower on this hosted Litepost, use Open in local for a higher one.' : '';

  // settings, each label shows its limit and explains itself on hover
  const num = (key, label, tip, unit) => h('div', { class: 'st-f' },
    h('span', {}, h('span', { class: 'st-tip', title: tip + why }, label), h('small', {}, `max ${lim[key].toLocaleString('en')}${unit ? ' ' + unit : ''}`)),
    numInput({ value: cfg[key], max: lim[key], unit, onchange: (v) => (cfg[key] = v) }));
  const fTotal = num('total', 'Requests', 'How many requests to send in total.');
  const fDur = num('duration', 'Duration', 'How long to keep sending new requests.', 's');
  const paintMode = () => { fTotal.hidden = cfg.mode !== 'count'; fDur.hidden = cfg.mode === 'count'; };
  const mode = dropdown({ cls: 'st-mode', options: [{ value: 'count', label: 'Fixed number of requests' }, { value: 'duration', label: 'Keep going for a duration' }], value: cfg.mode, onchange: (v) => { cfg.mode = v; paintMode(); } });
  paintMode();
  const form = h('div', { class: 'st-form' },
    h('label', { class: 'st-f st-wide' }, h('span', {}, 'Run'), mode), fTotal, fDur,
    num('concurrency', 'Parallel', 'How many requests run at the same time. When one finishes, the next is sent right away. This is not requests per second.'),
    num('timeout', 'Timeout', 'How long to wait for each response before it counts as failed.', 's'));

  // live results
  const tiles = {};
  // each tile explains its number on hover
  const tile = (k, label, tip) => h('div', { class: 'st-tile', title: tip }, h('span', {}, label), (tiles[k] = h('b', {}, '–')));
  const bar = h('div', { class: 'st-bar' }, h('i'));
  const status = h('div', { class: 'st-status' }, 'Ready');
  // clock time of start and stop, to match the run with server logs
  const times = h('div', { class: 'st-times' });
  const clock = (label, at) => h('span', { title: at.toString() }, label + ' ', h('b', {}, at.toLocaleTimeString(undefined, { hourCycle: 'h23' })));
  const codes = h('div', { class: 'st-codes' });
  const pills = {};
  const errs = h('div', { class: 'st-errs' });
  const rpsChart = sparkline('Requests per second', (v) => v.toFixed(0) + ' req/s');
  const latChart = sparkline('Average latency', ms);
  const results = h('div', { class: 'st-res' },
    h('div', { class: 'st-tiles' }, 
      tile('done', 'Sent', 'Requests finished so far, OK and failed together.'),
      tile('ok', 'OK', 'Requests answered with a status below 400.'),
      tile('fail', 'Failed', 'Requests answered with status 400 or above, timed out, or not answered at all.'),
      tile('rps', 'Req/s', 'Requests finished per second. Live while running, the average of the whole run when done.')),
    h('div', { class: 'st-tiles' }, 
      tile('p50', 'p50', 'Half of the responses were this fast or faster. This is the typical response time.'),
      tile('p95', 'p95', '95 of 100 responses were this fast or faster, the other 5 were slower.'),
      tile('p99', 'p99', '99 of 100 responses were this fast or faster, only the slowest 1 took longer.'),
      tile('max', 'Max', 'The slowest single response of the run.')),
    h('div', { class: 'st-charts' }, rpsChart, latChart), codes, errs);

  const paint = (d) => {
    tiles.done.textContent = d.done;
    tiles.ok.textContent = d.ok;
    tiles.fail.textContent = d.fail;
    tiles.fail.classList.toggle('bad', d.fail > 0);
    tiles.rps.textContent = d.rps.toFixed(0);
    for (const k of ['p50', 'p95', 'p99', 'max']) tiles[k].textContent = ms(d.lat?.[k]);
    // status pills are reused, so an open tooltip stays put between updates
    const list = Object.entries(d.codes).map(([c, n]) => {
      pills[c] ||= h('span', { class: 'pill s' + c[0], title: codeTip(c) });
      pills[c].textContent = `${c} × ${n}`;
      return pills[c];
    });
    if (list.length !== codes.children.length || list.some((x, i) => x !== codes.children[i])) codes.replaceChildren(...list);
    errs.replaceChildren(...Object.entries(d.errors).map(([m, n]) => h('div', {}, `${m} × ${n}`)));
    // progress against the planned size of the run
    const frac = cfg.mode === 'count' ? d.done / cfg.total : d.elapsed / (cfg.duration * 1000);
    bar.firstChild.style.width = Math.min(100, frac * 100) + '%';
  };

  // start and stop
  let ctl = null;
  const startBtn = h('button', { class: 'primary', onclick: () => (ctl ? ctl.abort() : run()) }, 'Start');
  const setRunning = (on) => {
    startBtn.textContent = on ? 'Stop' : 'Start';
    startBtn.className = on ? 'danger-btn' : 'primary';
    form.querySelectorAll('input, button').forEach((x) => (x.disabled = on));
  };
  async function run() {
    try { localStorage.setItem('lp.stress', JSON.stringify(cfg)); } catch { /* storage blocked */ }
    Object.assign(stressCfg, cfg);
    ctl = new AbortController();
    setRunning(true);
    rpsChart.reset();
    latChart.reset();
    status.textContent = 'Running…';
    status.className = 'st-status';
    times.replaceChildren(clock('Started', new Date()));
    let last = null;
    try {
      const r = await fetch('/api/stress', {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'X-Workspace': state.ws },
        body: JSON.stringify({ ...req, ...cfg }, stripFile),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'stress test failed (' + r.status + ')');
      // ndjson stream: one progress object per line
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (!line) continue;
          last = JSON.parse(line);
          paint(last);
          if (!last.final) { rpsChart.push(last.elapsed, last.rps); latChart.push(last.elapsed, last.winAvg); }
        }
      }
      status.textContent = !last ? 'No result' : last.reason === 'time limit'
        ? `Stopped at the host time limit after ${(last.elapsed / 1000).toFixed(1)} s`
        : `Done: ${last.done} requests in ${(last.elapsed / 1000).toFixed(1)} s, avg ${ms(last.lat?.avg)}`;
    } catch (e) {
      if (e.name === 'AbortError') status.textContent = last ? `Stopped after ${last.done} requests` : 'Stopped';
      else { status.textContent = e.message; status.className = 'st-status bad'; }
    } finally {
      times.append(clock('Stopped', new Date()));
      ctl = null;
      setRunning(false);
    }
  }

  // dialog shell
  const dlg = h('dialog', { class: 'modal stress' });
  const close = () => { ctl?.abort(); dlg.close(); dlg.remove(); };
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.append(
    h('div', { class: 'modal-title' }, 'Stress test'),
    h('div', { class: 'st-target' }, h('span', { class: 'm ' + req.method }, req.method), h('span', {}, req.url)),
    form,
    h('p', { class: 'modal-hint' }, 'Requests are fired by the Litepost server and are not saved to history. Only test servers you own or are allowed to load test.'),
    bar, h('div', { class: 'st-line' }, status, times), results,
    h('div', { class: 'row-end' }, h('button', { onclick: close }, 'Close'), startBtn));
  document.body.append(dlg);
  dlg.showModal();
  startBtn.focus();
}

// ---------- open in local ----------
// a web page cannot start a program, so this hands the request to a litepost that already runs on this machine

const LOCAL = 'http://localhost:4321';
// hosts a local litepost trusts, any other one has to be confirmed
const HOSTED = ['https://litepost.vercel.app'];

// copy of the open request that works without this workspace: variables filled in, folder auth and headers included
function standalone() {
  const inh = inherited();
  const c = structuredClone(state.cur);
  if (c.auth.type === 'inherit') c.auth = { ...c.auth, ...(inh.auth || { type: 'none' }) };
  const own = new Set(c.headers.filter((x) => x.on).map((x) => x.key.toLowerCase()));
  c.headers = [...inh.headers.filter((x) => !own.has(x.key.toLowerCase())), ...c.headers];
  // fill every text except file contents
  const fill = (v, k) => (k === 'fileData' ? v : typeof v === 'string' ? sub(v)
    : Array.isArray(v) ? v.map((x) => fill(x)) : v?.constructor === Object ? Object.fromEntries(Object.entries(v).map(([n, x]) => [n, fill(x, n)])) : v);
  return fill(c);
}

// hosted side: open the local app in a new tab and pass the request once it says it is ready
let stopHandoff;
function openLocal() {
  stopHandoff?.();
  const id = Math.random().toString(36).slice(2);
  const msg = { lp: 'request', id, ws: state.ws, wsName: state.wsList.find((w) => w.id === state.ws)?.name, path: state.curPath, draft: structuredClone(state.cur), filled: standalone() };
  const help = setTimeout(localHelp, 5000);
  const onMsg = (e) => {
    if (e.origin !== LOCAL || e.data?.id !== id) return;
    clearTimeout(help);
    if (e.data.lp !== 'ready') return;
    e.source.postMessage(msg, LOCAL);
    stopHandoff();
    toast('Opened in local Litepost');
  };
  stopHandoff = () => { clearTimeout(help); removeEventListener('message', onMsg); };
  addEventListener('message', onMsg);
  // the request travels by message, never in the url, so tokens stay out of the browser history
  h('a', { href: `${LOCAL}/#handoff=${id}`, target: '_blank', rel: 'opener' }).click();
}

// shown when no local litepost answered
async function localHelp() {
  const cmd = 'cd litepost && npm start';
  const r = await modal({
    title: 'Local Litepost is not running',
    content: h('div', {},
      h('p', { class: 'modal-msg' }, 'Start it in a terminal, then reload the new tab. This request will be passed along.'),
      h('pre', { class: 'local-cmd' }, cmd),
      h('p', { class: 'modal-hint' }, 'Not installed yet? Run this first: git clone https://github.com/willydocksha/litepost.git && cd litepost && npm install')),
    buttons: [{ label: 'Close', value: null, cancel: true }, { label: 'Copy command', value: 'copy', cls: 'primary' }],
  });
  if (r === 'copy') navigator.clipboard.writeText(cmd).then(() => toast('Command copied'));
}

// local side: the id of the hosted tab that opened this one
const handoffId = () => (window.opener && location.hash.match(/^#handoff=(\w+)$/)?.[1]) || '';
function receiveHandoff() {
  const id = handoffId();
  if (!id) return;
  const from = window.opener;
  const onMsg = async (e) => {
    if (e.source !== from || e.data?.lp !== 'request' || e.data.id !== id) return;
    removeEventListener('message', onMsg);
    history.replaceState(null, '', location.pathname);
    if (!HOSTED.includes(e.origin) && !(await ask(`${e.origin} wants to open a request here. Only continue if you clicked "Open in local" there.`, { title: 'Open request', ok: 'Open' }))) return;
    const { ws, wsName, path, draft, filled } = e.data;
    // counts as unsaved, so it is not replaced or closed by accident
    const openDraft = (data) => { open(null, newReq()); state.tab.cur = normReq(data); activate(state.tab); };
    // another database: open the standalone copy
    if (!state.teams || !state.wsList.some((w) => w.id === ws && w.name === wsName)) return openDraft(filled);
    // same database: open the same saved request with the unsaved edits on top
    if (state.ws !== ws) await switchWs(ws);
    const item = path && state.items.find((i) => i.path === path);
    const tab = item && state.tabs.find((t) => t.curPath === path);
    if (!item || (tab && isDirty(tab))) return openDraft(draft);
    open(path, item.data);
    state.tab.cur = normReq(draft);
    activate(state.tab);
  };
  addEventListener('message', onMsg);
  from.postMessage({ lp: 'ready', id }, '*');
}

// ---------- guided tour ----------

// keyboard key chip used in tour texts
const kbd = (t) => h('kbd', {}, t);
const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl';

// tour steps: what to highlight and what to say, steps whose target is missing are skipped
const TOUR = [
  { title: 'Welcome to Litepost', body: ['A quick tour of the app. Use ', kbd('→'), ' / ', kbd('←'), ' or the buttons to move, ', kbd('Esc'), ' to leave. You can start it again any time from the ? button.'] },
  { sel: '#ws-btn', title: 'Workspaces', body: 'One workspace per project, each with its own collections, environments and history. Switch, create, rename or manage members from here.' },
  { sel: '.side-tabs', title: 'Collections and history', body: 'Collections hold your saved requests. History lists the latest 100 requests you sent, with their responses.' },
  { sel: '#q', title: 'Search', body: 'Find a saved request by name, url or folder.' },
  { sel: '#side .toolbar', title: 'Toolbar', body: 'New request, new folder, collapse all folders, and import or export (Postman, Insomnia, Hoppscotch or Litepost files).' },
  { sel: '#side-body', title: 'Your requests', body: ['Click to open. Use the ⋮ menu to rename, delete or export. Drag rows onto a folder to move them, ', kbd(MOD), '-click or ', kbd('Shift'), '-click to select several. Folders can carry auth and headers that their requests inherit.'] },
  { sel: '#tabbar', title: 'Open tabs', body: 'Every open request is a tab. A dot means unsaved changes. Middle-click a tab to close it.' },
  { sel: '.env-group', title: 'Environments', body: ['Pick the active environment here, edit values with Manage. Write ', kbd('{{name}}'), ' or ', kbd('<<name>>'), ' in the url, headers or body to use a variable.'] },
  { sel: '#method', title: 'Method', body: 'GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS.' },
  { sel: '.urlwrap', title: 'URL', body: 'Variables turn green when the active environment has them, red when not. Hover one to see its value. Paste a cURL, fetch or PowerShell command here to fill the whole request.' },
  { sel: '#send', title: 'Send', body: ['Sends the request and records it in history. Shortcut: ', kbd(MOD + '+Enter'), '.'] },
  { sel: '#save', title: 'Save', body: ['Saves the request into a folder. Shortcut: ', kbd(MOD + '+S'), '.'] },
  { sel: '.tools', title: 'Tools', body: 'Copy the request as a cURL command (variables filled in), or stress test it: fire it many times in parallel and watch requests per second, latency percentiles and errors live. Only stress test servers you own.' },
  { sel: '#req-panel', title: 'Request details', body: ['Params, headers, body and auth. Click the active tab to fold the panel, drag the line below it to resize. In a JSON body, ', kbd(MOD + '+Shift+F'), ' formats it.'] },
  { sel: '.panel.resp', title: 'Response', body: 'Status, time and size, the body (pretty JSON or raw, HTML as a preview), headers and the request that was actually sent.' },
  { sel: '#acct', when: () => state.teams, title: 'Your account', body: 'Change your password or sign out.' },
  { sel: '#side-close', title: 'More room', body: ['Hide the sidebar with ', kbd(MOD + '+B'), ', move it to the other side with the arrows next to it, or drag its edge to resize.'] },
  { sel: '#tour', title: 'That is it', body: 'Click ? whenever you want this tour again.' },
];

// visible element for a step, null when it is not on screen
const tourTarget = (s) => {
  const el = s.sel ? document.querySelector(s.sel) : null;
  return el && el.getClientRects().length ? el : null;
};

// run the tour: dim the page, cut a hole around the target, explain it in a card next to it
function tour() {
  if (document.querySelector('dialog[open], .tour-pop')) return;
  closePopup();
  if (state.histPage) activate(state.tab);
  // the sidebar steps need it on screen, it goes back to how it was afterwards
  const sideWasOff = document.body.classList.contains('side-off');
  document.body.classList.remove('side-off');
  const steps = TOUR.filter((s) => (!s.when || s.when()) && (!s.sel || tourTarget(s)));
  let i = 0;
  const block = h('div', { class: 'tour-block' });
  const spot = h('div', { class: 'tour-spot' });
  const pop = h('div', { class: 'tour-pop', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Tutorial' });
  document.body.append(block, spot, pop);

  // place the hole and the card, card below, above, beside or inside the target, whichever fits
  const place = () => {
    const el = tourTarget(steps[i]);
    const pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 12, pad = 6;
    const clampX = (x) => Math.min(Math.max(12, x), innerWidth - pw - 12);
    const clampY = (y) => Math.min(Math.max(12, y), innerHeight - ph - 12);
    if (!el) {
      spot.classList.add('none');
      pop.style.left = (innerWidth - pw) / 2 + 'px';
      pop.style.top = (innerHeight - ph) / 2 + 'px';
      return;
    }
    const r = el.getBoundingClientRect();
    spot.classList.remove('none');
    Object.assign(spot.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
    let x, y;
    if (r.bottom + pad + gap + ph <= innerHeight) [x, y] = [clampX(r.left), r.bottom + pad + gap];
    else if (r.top - pad - gap - ph >= 0) [x, y] = [clampX(r.left), r.top - pad - gap - ph];
    else if (r.right + pad + gap + pw <= innerWidth) [x, y] = [r.right + pad + gap, clampY(r.top)];
    else if (r.left - pad - gap - pw >= 0) [x, y] = [r.left - pad - gap - pw, clampY(r.top)];
    else [x, y] = [clampX(r.left + (r.width - pw) / 2), clampY(r.bottom - ph - 16)];
    pop.style.left = x + 'px';
    pop.style.top = y + 'px';
  };

  // draw one step
  const show = (n) => {
    i = n;
    const s = steps[i];
    const last = i === steps.length - 1;
    tourTarget(s)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    pop.replaceChildren(
      h('div', { class: 'tour-step' }, `${i + 1} of ${steps.length}`),
      h('div', { class: 'tour-title' }, s.title),
      h('p', { class: 'tour-body' }, ...[s.body].flat()),
      h('div', { class: 'tour-foot' },
        h('div', { class: 'tour-dots' }, steps.map((_, j) => h('i', { class: j === i ? 'on' : '' }))),
        last ? null : h('button', { class: 'ghost', onclick: end }, 'Skip'),
        h('button', { disabled: i === 0, onclick: () => show(i - 1) }, 'Back'),
        h('button', { class: 'primary', onclick: () => (last ? end() : show(i + 1)) }, last ? 'Finish' : 'Next')));
    place();
    pop.querySelector('.primary').focus({ preventScroll: true });
  };

  // keyboard: arrows and enter move, escape leaves
  const onKey = (e) => {
    if (e.key === 'Escape') end();
    else if (e.key === 'ArrowRight' || (e.key === 'Enter' && e.target === document.body)) i < steps.length - 1 ? show(i + 1) : end();
    else if (e.key === 'ArrowLeft' && i > 0) show(i - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  function end() {
    block.remove();
    spot.remove();
    pop.remove();
    document.removeEventListener('keydown', onKey, true);
    removeEventListener('resize', place);
    if (sideWasOff) document.body.classList.add('side-off');
    // the ? button stops pointing at itself once the tour was seen
    $('#tour').classList.remove('tour-new');
    try { localStorage.setItem('lp.tour', '1'); } catch { /* storage blocked */ }
  }
  // clicking the dimmed page also moves on
  block.onclick = () => (i < steps.length - 1 ? show(i + 1) : end());
  document.addEventListener('keydown', onKey, true);
  addEventListener('resize', place);
  show(0);
}

// ---------- open, save, delete ----------

// load a request into the editor, filling any missing fields from defaults
function open(path, data, histId = null, prefix = '') {
  state.savePrefix = prefix;
  // already open: just switch to it
  const same = path ? state.tabs.find((t) => t.curPath === path) : histId ? state.tabs.find((t) => t.histId === histId) : null;
  if (same) return activate(same);
  // an untouched blank tab is reused instead of piling up
  const cur = state.tab;
  const blank = !cur.curPath && !cur.histId && !cur.res && !cur.sending && !isDirty(cur);
  const nt = mkTab(data, path, histId);
  if (blank) state.tabs[state.tabs.indexOf(cur)] = nt;
  else state.tabs.push(nt);
  activate(nt);
}

// switch the editor to a tab
function activate(t) {
  hideHistory();
  state.tab = t;
  // expand all parent folders so the request is visible in the tree
  const parts = (t.curPath || '').split('/');
  parts.pop();
  parts.forEach((_, i) => state.openDirs.add(parts.slice(0, i + 1).join('/')));
  renderReq();
  renderRes();
  renderSide();
  applyRole();
  renderTabs(true);
}

async function closeTab(t) {
  if (isDirty(t) && !(await ask(`Close "${tabName(t)}" without saving?`, { title: 'Unsaved changes', ok: 'Close', danger: true }))) return;
  const i = state.tabs.indexOf(t);
  if (i < 0) return;
  state.tabs.splice(i, 1);
  if (!state.tabs.length) state.tabs.push(mkTab());
  if (state.tab === t) activate(state.tabs[Math.min(i, state.tabs.length - 1)]);
  else renderTabs();
}

// close tabs whose request was deleted
function dropTabs(pred) {
  const keep = state.tabs.filter((t) => !pred(t));
  if (keep.length === state.tabs.length) return;
  const was = state.tab;
  state.tabs = keep.length ? keep : [mkTab()];
  if (!state.tabs.includes(was)) activate(state.tabs[0]);
  else renderTabs();
}

const tabName = (t) => (t.curPath ? t.curPath.split('/').pop() : t.cur.name !== 'New request' ? t.cur.name : t.cur.url || 'New request');

// the tab strip above the request bar
function renderTabs(scroll) {
  const bar = $('#tabbar');
  bar.replaceChildren(...state.tabs.map((t) =>
    h('div', {
      class: 'rtab' + (t === state.tab && !state.histPage ? ' on' : ''), title: t.cur.method + ' ' + (t.curPath || t.cur.url || tabName(t)),
      onclick: () => { if (t !== state.tab || state.histPage) activate(t); },
      onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t); } },
    },
    h('span', { class: 'm ' + t.cur.method }, t.cur.method),
    h('span', { class: 'rt-name' }, tabName(t)),
    t.sending ? h('span', { class: 'rt-spin' }) : isDirty(t) ? h('span', { class: 'rt-dot', title: 'Unsaved changes' }) : null,
    h('button', { class: 'rt-x', title: 'Close tab', onclick: (e) => { e.stopPropagation(); closeTab(t); } }, icon('close', 12)))),
  ...(state.histPage ? [h('div', { class: 'rtab on', title: 'History' }, icon('clock', 14), h('span', { class: 'rt-name' }, 'History'),
    h('button', { class: 'rt-x', title: 'Close History', onclick: (e) => { e.stopPropagation(); activate(state.tab); } }, icon('close', 12)))] : []),
  h('button', { class: 'rt-new', title: 'New tab', onclick: () => { state.savePrefix = ''; state.tabs.push(mkTab()); activate(state.tabs[state.tabs.length - 1]); } }, icon('plus', 15)));
  if (scroll) bar.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  saveTabs();
}
// typing refreshes the strip, debounced to stay light
const refreshTabs = (() => { let tm; return () => { clearTimeout(tm); tm = setTimeout(() => renderTabs(), 150); }; })();

// remember open requests per workspace
let lastTabs = '';
function saveTabs() {
  if (!tabsReady) return;
  const v = JSON.stringify({ p: state.tabs.map((t) => t.curPath).filter(Boolean), a: state.tab.curPath });
  if (v === lastTabs) return;
  lastTabs = v;
  try { localStorage.setItem('lp.tabs.' + state.ws, v); } catch { /* storage blocked */ }
}
function restoreTabs() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem('lp.tabs.' + state.ws) || 'null'); } catch { /* ignore */ }
  const by = new Map(state.items.map((i) => [i.path, i]));
  const tabs = ((s && s.p) || []).filter((p) => by.has(p)).map((p) => mkTab(by.get(p).data, p));
  tabsReady = true;
  if (tabs.length) {
    state.tabs = tabs;
    state.tab = tabs.find((t) => t.curPath === s.a) || tabs[0];
    activate(state.tab);
  } else renderTabs();
}


// save dialog: a tree picker for the folder and a separate field for the request name
async function askSave({ folder, name }) {
  const root = buildTree(state.items);
  // make sure the default folder shows up even when it does not exist yet
  let cur = folder.split('/').filter(Boolean);
  let n = root;
  for (const p of cur) n = n.dirs[p] ||= { dirs: {}, reqs: [] };
  // folders that are expanded in the picker, the chosen folder's parents start open
  const open = new Set(cur.map((_, i) => cur.slice(0, i + 1).join('/')));
  let panelOpen = false;

  const crumb = h('div', { class: 'fp-crumb' });
  const caret = icon('chevron', 15);
  const field = h('button', { type: 'button', class: 'fp-field', onclick: () => { panelOpen = !panelOpen; paint(); } }, crumb, caret);
  const panel = h('div', { class: 'fp-panel', hidden: true });
  const nameIn = h('input', { class: 'modal-input', value: name, placeholder: 'request name', spellcheck: false });
  const err = h('p', { class: 'modal-hint fp-err' });

  // selected folder as "[icon] Parent / [icon] Child"
  const paintCrumb = () => {
    crumb.replaceChildren();
    if (!cur.length) return crumb.append(h('span', { class: 'fp-ph' }, 'Choose a folder'));
    cur.forEach((p, i) => {
      if (i) crumb.append(h('span', { class: 'fp-sep' }, '/'));
      crumb.append(h('span', { class: 'fp-seg' }, icon('folder', 15), h('span', {}, p)));
    });
  };

  // one tree row per folder, children indented under the parent
  const rows = (node, prefix, depth) => Object.keys(node.dirs).sort(cmp).flatMap((d) => {
    const path = prefix ? prefix + '/' + d : d;
    const kids = Object.keys(node.dirs[d].dirs).length > 0;
    const isOpen = open.has(path);
    const sel = cur.join('/') === path;
    const row = h('div', {
      class: 'fp-row' + (sel ? ' sel' : ''), role: 'option', style: 'padding-left:' + (8 + depth * 18) + 'px',
      onclick: () => { cur = path.split('/'); paintCrumb(); paintPanel(); },
      ondblclick: () => { panelOpen = false; paint(); },
    },
    // chevron toggles children without picking the folder
    h('span', { class: 'fp-tog' + (kids ? '' : ' none') + (isOpen ? ' open' : ''), onclick: (e) => { e.stopPropagation(); isOpen ? open.delete(path) : open.add(path); paintPanel(); } }, kids ? icon('chevron', 13) : null),
    icon(isOpen && kids ? 'folderOpen' : 'folder', 16), h('span', { class: 'fp-name' }, d),
    sel ? h('span', { class: 'fp-ok' }, icon('check', 15)) : null);
    return [row, ...(isOpen ? rows(node.dirs[d], path, depth + 1) : [])];
  });

  // inline "new folder" under the chosen folder
  const addFolder = () => {
    const inp = h('input', { class: 'modal-input', placeholder: cur.length ? 'new folder in ' + cur.join('/') : 'new folder name', spellcheck: false });
    const row = h('div', { class: 'fp-new' }, icon('folder', 16), inp);
    panel.append(row);
    inp.focus();
    const commit = () => {
      const v = inp.value.trim().replace(/\//g, '-');
      if (v) { cur = [...cur, v]; open.add(cur.slice(0, -1).join('/')); }
      let t = root;
      for (const p of cur) t = t.dirs[p] ||= { dirs: {}, reqs: [] };
      paintCrumb(); paintPanel();
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); paintPanel(); }
    });
    inp.addEventListener('blur', () => setTimeout(() => row.isConnected && paintPanel(), 120));
  };
  const paintPanel = () => {
    panel.replaceChildren(...rows(root, '', 0));
    if (!panel.children.length) panel.append(h('div', { class: 'fp-empty' }, 'No folders yet'));
    panel.append(h('button', { type: 'button', class: 'fp-add', onclick: addFolder }, icon('plus', 14), cur.length ? 'New folder in ' + cur[cur.length - 1] : 'New folder'));
  };
  const paint = () => { panel.hidden = !panelOpen; field.classList.toggle('open', panelOpen); if (panelOpen) paintPanel(); };
  paintCrumb();

  const content = h('div', { class: 'fp' },
    h('label', { class: 'fp-lbl' }, 'Folder'), field, panel,
    h('label', { class: 'fp-lbl' }, 'Request name'), nameIn, err);
  const r = await modal({
    title: 'Save request', content, cls: 'fp-modal',
    buttons: [{ label: 'Cancel', value: null, cancel: true }, { label: 'Save', value: '\0ok', cls: 'primary' }],
    onOpen: (d, done) => {
      nameIn.focus();
      nameIn.select();
      // enter in the name field saves, as long as a folder and a name are set
      nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done('\0ok'); } });
    },
  });
  if (r !== '\0ok') return null;
  const nm = nameIn.value.trim().replace(/\//g, '-');
  return nm ? [...cur, nm].join('/') : null;
}

// save current request to the workspace folder
async function save() {
  let p = state.curPath;
  if (!p) {
    // folder comes from where "New request here" was clicked, name is guessed from the url
    const folder = state.savePrefix || 'general/';
    const guess = state.cur.name !== 'New request' ? state.cur.name : (sub(state.cur.url).split('?')[0].split('/').filter(Boolean).pop() || '');
    p = await askSave({ folder, name: guess });
    if (!p) return;
  }
  state.cur.name = p.split('/').pop();
  const r = await put('/api/request', { path: p, data: state.cur });
  state.curPath = r.path;
  state.tab.saved = snap(state.cur);
  setItem(r.path, state.cur);
  renderTabs();
  toast('Saved ' + r.path);
}

// create a request straight inside a folder: ask the name, save it, then open it
async function newReqIn(folder) {
  const name = await askText('New request in ' + (folder.split('/').pop() || folder), {
    placeholder: 'request name', ok: 'Create', hint: 'Saved in ' + folder + '/',
  });
  const n = (name || '').trim().replace(/\//g, '-');
  if (!n) return;
  const path = folder + '/' + n;
  // avoid silently overwriting an existing request
  if (state.items.some((i) => i.path === path)) return toast('"' + n + '" already exists here');
  const data = { ...newReq(), name: n };
  const r = await put('/api/request', { path, data });
  state.openDirs.add(folder);
  setItem(r.path, data);
  open(r.path, data);
  $('#url').focus();
}

// delete a saved request after confirmation
async function delReq(it) {
  if (!(await ask(`Delete "${it.path}"? This cannot be undone.`, { title: 'Delete request', ok: 'Delete', danger: true }))) return;
  await working([it.path], async () => {
    const r = await api('/api/request?rel=' + encodeURIComponent(it.path), { method: 'DELETE' });
    // the server found nothing at that path: say so instead of failing silently
    if (r.deleted === 0) {
      await tell('Nothing was deleted, the server has no request at this path:\n' + JSON.stringify(it.path), 'Could not delete');
      return loadTree();
    }
    dropTabs((t) => t.curPath === it.path);
    state.items = state.items.filter((x) => x.path !== it.path);
    renderSide();
  });
}

// folder and request management
async function folderCall(body) {
  const r = await api('/api/folder', { method: 'POST', body: JSON.stringify(body) });
  if (r.error) { await tell(r.error, 'Could not do that'); return false; }
  await loadTree();
  return true;
}
async function newFolder(parent = '') {
  const n = await askText(parent ? `New folder in ${parent}` : 'New folder', { placeholder: 'folder name', ok: 'Create' });
  if (!n || !n.trim()) return;
  const p = (parent ? parent + '/' : '') + n.trim();
  if (await folderCall({ action: 'create', path: p })) {
    if (parent) state.openDirs.add(parent);
    state.openDirs.add(p.split('/').map((x) => x.trim()).filter(Boolean).join('/'));
    renderSide();
  }
}
async function renameFolder(p) {
  const n = await askText('Rename folder', { value: p.split('/').pop(), ok: 'Rename' });
  if (!n || !n.trim() || n.trim() === p.split('/').pop()) return;
  const parent = p.split('/').slice(0, -1);
  const to = [...parent, n.trim()].join('/');
  if (!(await working([p], () => folderCall({ action: 'rename', path: p, to })))) return;
  // keep open state and current request path in sync
  state.openDirs = new Set([...state.openDirs].map((d) => (d === p || d.startsWith(p + '/') ? to + d.slice(p.length) : d)));
  state.tabs.forEach((t) => { if (t.curPath && t.curPath.startsWith(p + '/')) t.curPath = to + t.curPath.slice(p.length); });
  renderTabs();
  renderSide();
  renderReq();
}
async function delFolder(p) {
  const cnt = state.items.filter((i) => i.path.startsWith(p + '/')).length;
  const msg = cnt ? `Delete folder "${p}" and its ${cnt} request${cnt > 1 ? 's' : ''}? This cannot be undone.` : `Delete empty folder "${p}"?`;
  if (!(await ask(msg, { title: 'Delete folder', ok: 'Delete', danger: true }))) return;
  const ok = await working([p], () => folderCall({ action: 'delete', path: p }));
  if (ok) dropTabs((t) => t.curPath && t.curPath.startsWith(p + '/'));
  renderSide();
}
async function renameReq(it) {
  const old = it.path.split('/').pop();
  const n = await askText('Rename request', { value: it.data.name || old, ok: 'Rename' });
  if (!n || !n.trim() || n.trim() === old) return;
  const np = [...it.path.split('/').slice(0, -1), n.trim()].join('/');
  const data = { ...it.data, name: n.trim() };
  const r = await put('/api/request', { path: np, data });
  if (r.error) return tell(r.error, 'Could not rename');
  await api('/api/request?rel=' + encodeURIComponent(it.path), { method: 'DELETE' });
  state.tabs.forEach((t) => {
    if (t.curPath !== it.path) return;
    const clean = !isDirty(t);
    t.curPath = r.path;
    t.cur.name = n.trim();
    if (clean) t.saved = snap(t.cur);
  });
  await loadTree();
}

// load collections tree and folder settings
async function loadTree(withEnv = false) {
  // tree, folders (and env when asked) come back in one request
  const d = await api('/api/load' + (withEnv ? '?env=1' : ''));
  state.items = d.tree;
  state.folders = d.folders;
  if (withEnv) {
    state.env = d.env;
    renderEnv();
  }
  renderSide();
  renderReq();
}

// keep the sidebar list in sync without fetching the whole collection again
function setItem(path, data) {
  const it = { path, data: JSON.parse(JSON.stringify(data, stripFile)) };
  const i = state.items.findIndex((x) => x.path === path);
  if (i < 0) state.items.push(it);
  else state.items[i] = it;
  renderSide();
}

// ---------- sidebar ----------

// rows being deleted or moved show a spinner and ignore clicks
state.working = new Set();
const isBusy = (p) => [...state.working].some((w) => p === w || p.startsWith(w + '/'));
async function working(paths, fn) {
  paths.forEach((p) => state.working.add(p));
  renderSide();
  // let the spinner paint before the request starts
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try { return await fn(); } finally { paths.forEach((p) => state.working.delete(p)); renderSide(); }
}

// ---------- multi select and drag to move ----------
// keys look like "r:path" for requests and "d:path" for folders
state.sel = new Set();
let selAnchor = null;
const isSel = (k) => state.sel.has(k);

// ctrl/cmd click toggles one row, shift click selects a range of visible rows
function pick(e, k) {
  const rows = [...document.querySelectorAll('#side-body [data-k]')].map((r) => r.dataset.k);
  if (e.shiftKey && selAnchor && rows.includes(selAnchor)) {
    const [a, b] = [rows.indexOf(selAnchor), rows.indexOf(k)].sort((x, y) => x - y);
    rows.slice(a, b + 1).forEach((r) => state.sel.add(r));
  } else {
    isSel(k) ? state.sel.delete(k) : state.sel.add(k);
    selAnchor = k;
  }
  renderSide();
}
const clearSel = () => { state.sel.clear(); selAnchor = null; renderSide(); };

// what a drag carries: the whole selection when the row is part of it
let dragKeys = [];
function rowDrag(k) {
  return {
    draggable: 'true', 'data-k': k,
    ondragstart: (e) => {
      dragKeys = isSel(k) ? [...state.sel] : [k];
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragKeys.length + ' item' + (dragKeys.length > 1 ? 's' : ''));
      document.body.classList.add('dragging');
    },
    ondragend: () => { dragKeys = []; document.body.classList.remove('dragging'); document.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); },
  };
}

// move requests and folders into a folder ('' is the top level)
async function moveTo(keys, target) {
  const dirs = keys.filter((k) => k[0] === 'd').map((k) => k.slice(2));
  // a folder inside another moved folder travels with it
  const top = dirs.filter((d) => !dirs.some((o) => o !== d && d.startsWith(o + '/')));
  const reqs = keys.filter((k) => k[0] === 'r').map((k) => k.slice(2)).filter((r) => !top.some((d) => r.startsWith(d + '/')));
  const base = (x) => x.split('/').pop();
  const join = (n) => (target ? target + '/' : '') + n;
  // skip no-ops and moves of a folder into itself
  const dd = top.filter((d) => join(base(d)) !== d && target !== d && !target.startsWith(d + '/'));
  const rr = reqs.filter((r) => join(base(r)) !== r);
  if (!dd.length && !rr.length) return;
  const bz = busy(`Moving ${dd.length + rr.length} item${dd.length + rr.length > 1 ? 's' : ''}…`);
  await bz.painted;
  const fails = [];
  try {
    for (const d of dd) {
      const to = join(base(d));
      const r = await api('/api/folder', { method: 'POST', body: JSON.stringify({ action: 'rename', path: d, to }) });
      if (r.error) { fails.push(base(d) + ': ' + r.error); continue; }
      state.openDirs = new Set([...state.openDirs].map((o) => (o === d || o.startsWith(d + '/') ? to + o.slice(d.length) : o)));
      state.tabs.forEach((t) => { if (t.curPath && t.curPath.startsWith(d + '/')) t.curPath = to + t.curPath.slice(d.length); });
    }
    const taken = new Set(state.items.map((i) => i.path));
    for (const rp of rr) {
      const it = state.items.find((i) => i.path === rp);
      const np = join(base(rp));
      if (!it) continue;
      if (taken.has(np)) { fails.push(base(rp) + ': a request with the same name already exists there'); continue; }
      const r = await put('/api/request', { path: np, data: it.data });
      if (r.error) { fails.push(base(rp) + ': ' + r.error); continue; }
      await api('/api/request?rel=' + encodeURIComponent(rp), { method: 'DELETE' });
      state.tabs.forEach((t) => { if (t.curPath === rp) t.curPath = r.path; });
    }
  } finally { bz.done(); }
  if (target) state.openDirs.add(target);
  state.sel.clear();
  await loadTree();
  renderTabs();
  if (fails.length) tell(fails.join('\n'), 'Some items were not moved');
}

// drop target behaviour for a folder row or the empty area (target '')
function dropTarget(el, target) {
  let t = 0;
  el.addEventListener('dragover', (e) => {
    if (!dragKeys.length) return;
    // a folder cannot go into itself
    if (dragKeys.some((k) => k[0] === 'd' && (target === k.slice(2) || target.startsWith(k.slice(2) + '/')))) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.drop').forEach((x) => x !== el && x.classList.remove('drop'));
    el.classList.add('drop');
    // hovering a closed folder opens it so deeper targets can be reached
    if (target && !t && !state.openDirs.has(target)) t = setTimeout(() => { state.openDirs.add(target); renderSide(); }, 700);
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) { el.classList.remove('drop'); clearTimeout(t); t = 0; } });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearTimeout(t);
    el.classList.remove('drop');
    const keys = dragKeys;
    dragKeys = [];
    document.body.classList.remove('dragging');
    moveTo(keys, target);
  });
}

// scroll the list while dragging near its top or bottom edge
(function dragScroll() {
  const box = $('#side-body');
  let speed = 0;
  let raf = 0;
  let last = 0;
  // keeps going only while dragover events keep arriving
  const tick = () => {
    if (!speed || performance.now() - last > 120) { speed = 0; raf = 0; return; }
    box.scrollTop += speed;
    raf = requestAnimationFrame(tick);
  };
  box.addEventListener('dragover', (e) => {
    const r = box.getBoundingClientRect();
    const edge = 48;
    last = performance.now();
    speed = e.clientY < r.top + edge ? -Math.ceil((r.top + edge - e.clientY) / 4) : e.clientY > r.bottom - edge ? Math.ceil((e.clientY - (r.bottom - edge)) / 4) : 0;
    if (speed && !raf) raf = requestAnimationFrame(tick);
  });
  // any drop or end of drag stops it, folder rows swallow the drop so listen in capture
  const stop = () => { speed = 0; };
  document.addEventListener('drop', stop, true);
  document.addEventListener('dragend', stop, true);
  // the empty area is the top level
  dropTarget(box, '');
})();

// bar above the list while rows are selected
const selBar = () => (state.sel.size
  ? h('div', { class: 'selbar' }, h('b', {}, state.sel.size + ' selected'), h('span', { class: 'grow' }, 'Drag to a folder to move'),
    h('button', { class: 'ghost', onclick: clearSel }, 'Clear'))
  : null);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.sel.size && !document.querySelector('dialog[open]')) clearSel(); });

// one clickable request row in the sidebar
const reqRow = (it, showPath) => {
  const k = 'r:' + it.path;
  return h('div', {
    class: 'item' + (it.path === state.curPath ? ' on' : '') + (isSel(k) ? ' sel' : '') + (isBusy(it.path) ? ' working' : ''), title: it.data.url,
    ...(showPath ? {} : rowDrag(k)),
    onclick: (e) => (e.metaKey || e.ctrlKey || e.shiftKey ? pick(e, k) : open(it.path, it.data)),
  },
    h('span', { class: 'm ' + it.data.method }, it.data.method),
    h('span', { class: 'name' }, it.data.name || it.path.split('/').pop(),
      showPath ? h('div', { class: 'path' }, it.path.split('/').slice(0, -1).join(' / ')) : null),
    h('button', {
      class: 'kebab', title: 'More actions',
      onclick: (e) => { e.stopPropagation(); menu(e.currentTarget, [['Rename…', () => renameReq(it)], ['Delete', () => delReq(it), true]]); },
    }, icon('kebab')));
};

// group flat paths into a nested tree
function buildTree(items) {
  const root = { dirs: {}, reqs: [] };
  // folders without requests still show up
  for (const f of Object.keys(state.folders)) {
    let n = root;
    for (const p of f.split('/')) n = n.dirs[p] ||= { dirs: {}, reqs: [] };
  }
  for (const it of items) {
    const parts = it.path.split('/');
    parts.pop();
    let n = root;
    for (const p of parts) n = n.dirs[p] ||= { dirs: {}, reqs: [] };
    n.reqs.push(it);
  }
  return root;
}

// render a tree node recursively, folders first
const cmp = (a, b) => a.localeCompare(b, undefined, { numeric: true });
function renderNode(n, prefix) {
  const dirs = Object.keys(n.dirs).sort(cmp).map((name) => {
    const p = prefix ? prefix + '/' + name : name;
    const isOpen = state.openDirs.has(p);
    // folder row with open/closed icon, children render only when open
    const frow = h('div', {
        class: 'frow' + (isSel('d:' + p) ? ' sel' : '') + (isBusy(p) ? ' working' : ''), ...rowDrag('d:' + p),
        onclick: (e) => (e.metaKey || e.ctrlKey || e.shiftKey ? pick(e, 'd:' + p) : (isOpen ? state.openDirs.delete(p) : state.openDirs.add(p), renderSide())),
      },
        icon(isOpen ? 'folderOpen' : 'folder'), h('span', { class: 'name' }, name),
        h('button', {
          class: 'kebab', title: 'Folder actions',
          onclick: (e) => { e.stopPropagation(); menu(e.currentTarget, [
            ['New request here', () => newReqIn(p)],
            ['New subfolder…', () => newFolder(p)],
            ['Rename…', () => renameFolder(p)],
            ['Export…', () => exportMenu(p)],
            ['Delete folder', () => delFolder(p), true],
          ]); },
        }, icon('kebab')));
    // folders accept drops
    dropTarget(frow, p);
    return h('div', {}, frow, isOpen ? h('div', { class: 'indent' }, renderNode(n.dirs[name], p)) : null);
  });
  const reqs = n.reqs.sort((a, b) => cmp(a.path, b.path)).map((it) => reqRow(it, false));
  return [...dirs, ...reqs];
}

// relative time like "5m ago"
function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}

// day heading for history groups
function dayLabel(ts) {
  const d = new Date(ts).toDateString();
  if (d === new Date().toDateString()) return 'Today';
  if (d === new Date(Date.now() - 864e5).toDateString()) return 'Yesterday';
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// open a history entry: request in the editor, saved response in the panel
async function openHistory(id) {
  const e = await api('/api/history/' + encodeURIComponent(id));
  if (e.error) return toast('History entry not found');
  open(null, e.draft || { ...newReq(), method: e.req.method, url: e.req.url }, id);
  state.res = { ...e.res, req: e.req, at: e.at };
  renderRes();
}

// ---------- history page ----------
// its own page in the main area, opened from one tab in the strip
const hist = { list: [], sel: null, q: '', built: false };

function showHistory() {
  state.histPage = true;
  document.body.classList.add('hist-on');
  renderSide();
  renderTabs(true);
  renderHistoryPage();
}
function hideHistory() {
  state.histPage = false;
  document.body.classList.remove('hist-on');
}

// headers as a small table
const hdTable = (pairs) => (pairs.length
  ? h('table', { class: 'hd-tbl' }, pairs.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, String(v)))))
  : h('div', { class: 'hd-none' }, 'No headers'));

// body block, json is pretty printed and colored
function bodyBlock(raw, note) {
  const pre = h('pre', { class: 'hd-body' });
  if (!raw) return h('div', { class: 'hd-none' }, 'No body');
  let text = raw;
  let json = false;
  try { text = JSON.stringify(JSON.parse(raw), null, 2); json = true; } catch { /* keep raw */ }
  if (json && text.length < 200000) pre.innerHTML = hlJson(text, {});
  else pre.textContent = text.length > 200000 ? text.slice(0, 200000) + '\n\n… cut for display' : text;
  if (note) pre.append('\n\n' + note);
  return pre;
}

const hdCard = (title, ...kids) => h('section', { class: 'hd-card' }, h('h3', {}, title), ...kids);
const hdSub = (t) => h('div', { class: 'hd-sub' }, t);

// one entry in full: request and response side by side
function paintHistDetail(e) {
  const box = $('#hp-detail');
  const r = e.req || {};
  const s = e.res || {};
  const mp = r.multipart ? '[multipart/form-data]\n' + r.multipart.map((f) => `${f.key} = ${f.value}`).join('\n') : null;
  box.replaceChildren(
    h('div', { class: 'hd-top' },
      h('span', { class: 'm ' + r.method }, r.method),
      h('span', { class: 'grow' }),
      h('button', { class: 'primary', onclick: () => { hideHistory(); openHistory(e.id); } }, 'Open in editor'),
      h('button', { onclick: async () => { await api('/api/history?id=' + e.id, { method: 'DELETE' }); hist.sel = null; renderHistoryPage(); } }, 'Delete'),
      h('span', { class: 'hd-url' }, r.url)),
    h('div', { class: 'hd-meta' },
      s.error ? h('span', { class: 'pill s0' }, 'Error') : h('span', { class: 'pill s' + String(s.status)[0] }, `${s.status} ${s.statusText || ''}`),
      h('span', { class: 'stat' }, 'Time ', h('b', {}, s.time + ' ms')),
      s.error ? null : h('span', { class: 'stat' }, 'Size ', h('b', {}, fmtSize(s.size))),
      h('span', { class: 'stat' }, new Date(e.at).toLocaleString())),
    h('div', { class: 'hd-grid' },
      hdCard('Request', hdSub('Headers'), hdTable(Object.entries(r.headers || {})), hdSub('Body'), mp ? h('pre', { class: 'hd-body' }, mp) : bodyBlock(r.body)),
      hdCard('Response', s.error ? h('pre', { class: 'hd-body' }, s.error)
        : [hdSub('Headers'), hdTable(s.headers || []), hdSub('Body'), bodyBlock(s.body, s.truncated ? '… truncated' : '')])));
}

async function selectHist(id) {
  hist.sel = id;
  paintHistList();
  const e = await api('/api/history/' + encodeURIComponent(id));
  if (hist.sel !== id) return;
  if (e.error) return toast('History entry not found');
  paintHistDetail({ ...e, id });
}

// list grouped by day, newest first
function paintHistList() {
  const rows = $('#hp-rows');
  const q = hist.q.trim().toLowerCase();
  const list = q ? hist.list.filter((x) => `${x.method} ${x.url} ${x.error ? 'err' : x.status}`.toLowerCase().includes(q)) : hist.list;
  $('#hp-count').textContent = `${hist.list.length} requests`;
  rows.replaceChildren();
  if (!list.length) return rows.append(emptyState('clock', hist.list.length ? 'No match' : 'No history yet', hist.list.length ? 'Try a different filter' : 'Requests you send show up here'));
  let lastDay = '';
  for (const x of list.slice(0, 500)) {
    const day = dayLabel(x.at);
    if (day !== lastDay) { rows.append(h('div', { class: 'hday' }, day)); lastDay = day; }
    rows.append(h('div', { class: 'hrow' + (hist.sel === x.id ? ' on' : ''), title: x.url, onclick: () => selectHist(x.id) },
      h('div', { class: 'hl1' }, h('span', { class: 'm ' + x.method }, x.method), h('span', { class: 'name' }, x.url.replace(/^https?:\/\//, ''))),
      h('div', { class: 'hl2' },
        h('span', { class: 'sc s' + (x.error ? 0 : String(x.status)[0]) }, x.error ? 'ERR' : x.status),
        h('span', {}, x.time + ' ms'),
        x.error ? null : h('span', {}, fmtSize(x.size)),
        h('span', { class: 'grow' }),
        h('span', { title: new Date(x.at).toLocaleString() }, ago(x.at)))));
  }
}

async function renderHistoryPage() {
  const page = $('#hist-page');
  if (!hist.built) {
    hist.built = true;
    page.append(
      h('div', { class: 'hp-list' },
        h('div', { class: 'hp-top' },
          h('input', { id: 'hq', placeholder: 'Filter by method, url or status…', spellcheck: false, oninput: (e) => { hist.q = e.target.value; paintHistList(); } }),
          h('div', { class: 'hbar' }, h('span', { class: 'grow', id: 'hp-count' }),
            h('button', {
              onclick: async () => {
                if (!(await ask('Delete all history? This cannot be undone.', { title: 'Clear history', ok: 'Clear all', danger: true }))) return;
                await api('/api/history', { method: 'DELETE' });
                hist.sel = null;
                renderHistoryPage();
              },
            }, 'Clear all'))),
        h('div', { id: 'hp-rows' })),
      h('div', { class: 'hp-detail', id: 'hp-detail' }));
  }
  hist.list = await api('/api/history');
  if (!state.histPage) return;
  if (!hist.list.some((x) => x.id === hist.sel)) hist.sel = hist.list[0]?.id || null;
  paintHistList();
  if (hist.sel) selectHist(hist.sel);
  else $('#hp-detail').replaceChildren(emptyState('clock', 'Nothing selected', 'Pick a request on the left to see it in full'));
}

// render sidebar (collections, search results or history)
async function renderSide() {
  document.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', (b.dataset.side === 'hist') === !!state.histPage));
  const box = $('#side-body');
  box.replaceChildren();
  if (!state.items.length && !Object.keys(state.folders).length) return box.append(emptyState('box', 'No saved requests', 'Press Save on a request, or import from Postman, Insomnia or Hoppscotch'));
  // search mode shows a flat filtered list
  const q = state.q.trim().toLowerCase();
  if (q) {
    const hits = state.items.filter((it) => (it.path + ' ' + (it.data.name || '') + ' ' + (it.data.url || '')).toLowerCase().includes(q));
    if (!hits.length) return box.append(emptyState('box', 'No match', 'Try a different search'));
    return box.append(...hits.slice(0, 200).map((it) => reqRow(it, true)),
      hits.length > 200 ? h('div', { class: 'empty' }, `${hits.length - 200} more, refine your search`) : null);
  }
  box.append(...(state.sel.size ? [selBar()] : []), ...renderNode(buildTree(state.items), ''));
}

// drag the line under the request panel to resize it, height is remembered
(function reqResize() {
  const grip = $('#req-grip');
  const set = (px) => document.querySelector('main').style.setProperty('--req-h', px ? Math.round(px) + 'px' : '');
  try { set(parseInt(localStorage.getItem('lp.reqh')) || 0); } catch { /* storage blocked */ }
  grip.onpointerdown = (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const panel = $('#req-panel');
    const y0 = e.clientY, h0 = panel.offsetHeight;
    document.body.classList.add('resizing-y');
    grip.onpointermove = (m) => set(Math.min(Math.max(h0 + m.clientY - y0, 120), Math.max(160, document.querySelector('main').clientHeight - 260)));
    grip.onpointerup = () => {
      grip.onpointermove = grip.onpointerup = null;
      document.body.classList.remove('resizing-y');
      try { localStorage.setItem('lp.reqh', parseInt(document.querySelector('main').style.getPropertyValue('--req-h')) || ''); } catch { /* ignore */ }
    };
  };
  grip.ondblclick = () => { set(0); try { localStorage.removeItem('lp.reqh'); } catch { /* ignore */ } };
})();

// drag the edge of the sidebar to resize it, width is remembered
(function sideResize() {
  const grip = $('#side-grip');
  const set = (w) => document.body.style.setProperty('--side-w', w ? Math.round(w) + 'px' : '');
  try { set(+localStorage.getItem('lp.sidew') || 0); } catch { /* storage blocked */ }
  grip.onpointerdown = (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing');
    grip.onpointermove = (m) => set(Math.min(Math.max(document.body.classList.contains('side-right') ? innerWidth - m.clientX : m.clientX, 220), Math.min(640, innerWidth - 360)));
    grip.onpointerup = () => {
      grip.onpointermove = grip.onpointerup = null;
      document.body.classList.remove('resizing');
      try { localStorage.setItem('lp.sidew', parseInt(document.body.style.getPropertyValue('--side-w')) || ''); } catch { /* ignore */ }
    };
  };
  // dock the sidebar on the left or right, remembered
  try { document.body.classList.toggle('side-right', localStorage.getItem('lp.sideright') === '1'); } catch { /* storage blocked */ }
  $('#side-flip').onclick = () => {
    const right = document.body.classList.toggle('side-right');
    try { localStorage.setItem('lp.sideright', right ? '1' : '0'); } catch { /* ignore */ }
  };
  grip.ondblclick = () => { set(0); try { localStorage.removeItem('lp.sidew'); } catch { /* ignore */ } };
})();

// ---------- environments ----------

// refresh the env dropdown in the header
function renderEnv() {
  if (state.env.active && !(state.env.active in state.env.envs)) state.env.active = '';
  paintUrl();
  $('#env').setOptions([{ value: '', label: 'No environment' }, ...Object.keys(state.env.envs).map((k) => ({ value: k, label: k }))]);
  $('#env').set(state.env.active);
}

// env table editor: variables are rows, environments are columns
const SECRET_RE = /auth|token|secret|pass|key|sign|middleware/i;
const VAR_RE = /^[\w.-]+$/;
const envDraft = { cols: [], rows: [], active: -1 };
const colName = (i) => envDraft.cols[i] || 'unnamed';

// build the draft from saved envs and open the dialog
function loadEnvDraft() {
  const names = Object.keys(state.env.envs);
  const keys = [];
  names.forEach((n) => Object.keys(state.env.envs[n]).forEach((k) => keys.includes(k) || keys.push(k)));
  envDraft.cols = names;
  envDraft.active = names.indexOf(state.env.active);
  envDraft.rows = keys.map((k) => ({ key: k, vals: names.map((n) => state.env.envs[n][k] ?? '') }));
}

// open the env dialog with a fresh draft
function openEnvEditor() {
  loadEnvDraft();
  $('#env-show').checked = false;
  drawEnv();
  $('#env-dialog').showModal();
}

// copy values between two columns of the draft
function copyCol(from, to, overwrite) {
  envDraft.rows.forEach((r) => { if (overwrite || r.vals[to] === '') r.vals[to] = r.vals[from]; });
  drawEnv();
  toast(`${overwrite ? 'Overwrote' : 'Filled empty values in'} ${colName(to)} from ${colName(from)}`);
}

// copy menu for one environment column
function copyMenu(anchor, ci) {
  const others = envDraft.cols.map((_, j) => j).filter((j) => j !== ci);
  if (!others.length) return popup(anchor, [{ label: 'No other environments', disabled: true }], { align: 'right' });
  popup(anchor, [
    { header: 'Fill empty values from' }, ...others.map((j) => ({ label: colName(j), onpick: () => copyCol(j, ci, false) })),
    { header: 'Overwrite all values from' }, ...others.map((j) => ({ label: colName(j), onpick: () => copyCol(j, ci, true) })),
  ], { align: 'right' });
}

// delete an environment column, ask only when it holds values
async function delEnvCol(ci) {
  const hasValues = envDraft.rows.some((r) => r.vals[ci] !== '');
  if (hasValues && !(await ask(`Delete environment "${colName(ci)}" and all its values? Nothing is lost until you press Save.`, { title: 'Delete environment', ok: 'Delete', danger: true }))) return;
  envDraft.cols.splice(ci, 1);
  envDraft.rows.forEach((r) => r.vals.splice(ci, 1));
  if (envDraft.active === ci) envDraft.active = -1;
  else if (envDraft.active > ci) envDraft.active--;
  drawEnv();
}

// add an environment column, blank or copied from an existing one
function addEnvCol(from) {
  let name = '';
  if (from >= 0) {
    name = colName(from) + ' copy';
    while (envDraft.cols.includes(name)) name += ' 2';
  }
  envDraft.cols.push(name);
  envDraft.rows.forEach((r) => r.vals.push(from >= 0 ? r.vals[from] : ''));
  drawEnv();
  const last = [...document.querySelectorAll('#env-table .envhead input')].pop();
  last.focus();
  last.select();
  last.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

// render the table from the draft
function drawEnv() {
  const show = $('#env-show').checked;
  const multi = envDraft.cols.length > 1;
  const head = h('tr', {},
    h('th', { class: 'sticky' }, 'Variable'),
    ...envDraft.cols.map((name, ci) => h('th', {},
      h('div', { class: 'envhead' },
        h('input', { value: name, placeholder: 'ENV NAME', spellcheck: false, oninput: (e) => (envDraft.cols[ci] = e.target.value) }),
        h('button', { class: 'x', title: 'Copy values from another environment', onclick: (e) => copyMenu(e.currentTarget, ci) }, icon('copy', 15)),
        h('button', { class: 'x del', title: 'Delete environment', onclick: () => delEnvCol(ci) }, '×')))),
    h('th'));
  const body = envDraft.rows.map((r, ri) => h('tr', {},
    h('td', { class: 'sticky' },
      h('input', {
        class: 'varname' + (r.key && !VAR_RE.test(r.key) ? ' bad' : ''), value: r.key, placeholder: 'VARIABLE', spellcheck: false,
        oninput: (e) => { r.key = e.target.value; e.target.classList.toggle('bad', !!r.key && !VAR_RE.test(r.key)); },
      })),
    ...r.vals.map((v, ci) => h('td', {},
      h('div', { class: 'cell' },
        h('input', {
          type: !show && SECRET_RE.test(r.key) ? 'password' : 'text', value: v, spellcheck: false, autocomplete: 'off',
          oninput: (e) => (r.vals[ci] = e.target.value),
        }),
        multi ? h('button', {
          class: 'fill', title: 'Use this value in all environments',
          onclick: () => { r.vals.fill(r.vals[ci]); drawEnv(); toast(`${r.key || 'Variable'} set in all environments`); },
        }, icon('fill', 15)) : null))),
    h('td', {}, h('button', { class: 'x', title: 'Delete variable', onclick: () => { envDraft.rows.splice(ri, 1); drawEnv(); } }, '×'))));
  $('#env-table').replaceChildren(h('thead', {}, head), h('tbody', {}, body));
}

// validate the draft and save it
async function saveEnv() {
  const names = envDraft.cols.map((n) => n.trim());
  if (names.some((n) => !n)) return tell('Every environment needs a name.', 'Cannot save');
  if (new Set(names).size !== names.length) return tell('Environment names must be unique.', 'Cannot save');
  const rows = envDraft.rows.filter((r) => r.key.trim());
  const keys = rows.map((r) => r.key.trim());
  const bad = keys.filter((k) => !VAR_RE.test(k));
  if (bad.length) return tell('Variable names may only use letters, digits, _ . and -\n\n' + bad.join(', '), 'Cannot save');
  if (new Set(keys).size !== keys.length) return tell('Duplicate variable names.', 'Cannot save');
  const envs = {};
  names.forEach((n, ci) => {
    envs[n] = {};
    rows.forEach((r) => (envs[n][r.key.trim()] = r.vals[ci]));
  });
  state.env = { active: names[envDraft.active] || '', envs };
  await put('/api/env', state.env);
  renderEnv();
  $('#env-dialog').close();
  toast('Environments saved');
}

// ---------- import ----------

// import hoppscotch, postman or insomnia export files chosen by the user
// full screen loading overlay, returns a function to update text and one to close
function busy(text) {
  const label = h('div', { class: 'busy-t' }, text);
  // a modal dialog so it sits above other open dialogs (top layer)
  const el = h('dialog', { class: 'busy' }, h('div', { class: 'busy-box' }, h('div', { class: 'spin' }), label));
  el.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(el);
  el.showModal();
  // let the browser paint before heavy work starts
  const painted = new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));
  return { painted, set: (t) => { label.textContent = t; }, done: () => el.remove() };
}

async function importFiles(files) {
  const msgs = [];
  const bz = busy('Reading files…');
  await bz.painted;
  let n = 0;
  for (const f of files) {
    n++;
    bz.set(files.length > 1 ? `Importing ${f.name} (${n}/${files.length})…` : `Importing ${f.name}…`);
    try {
      const text = await f.text();
      // only json exports are supported, tell the user what to export instead
      try {
        JSON.parse(text);
      } catch {
        msgs.push(`${f.name}: not a JSON file. Insomnia: export as "Insomnia v4 (JSON)", Postman: export as JSON`);
        continue;
      }
      const r = await api('/api/import', { method: 'POST', body: text });
      if (r.error) msgs.push(`${f.name}: ${r.error}`);
      else if (r.kind === 'environments') msgs.push(`${f.name}: ${r.envs} environments, ${r.vars} variables`);
      else {
        let m = `${f.name}: ${r.requests} requests in ${r.folders} folders`;
        if (r.envs) m += `\n+ ${r.envs} environments, ${r.vars} variables`;
        if (r.unsupportedAuth) m += `\n⚠ ${r.unsupportedAuth} requests use an auth type not supported yet (set to none)`;
        if (r.fileFields) m += `\n⚠ ${r.fileFields} file fields were imported without their file. Choose the file again in the Body tab`;
        msgs.push(m);
      }
    } catch (e) {
      msgs.push(`${f.name}: failed (${e.message})`);
    }
  }
  bz.set('Refreshing…');
  try {
    await loadTree(true);
    // refresh the open env table so imported values show up
    if ($('#env-dialog').open) {
      loadEnvDraft();
      drawEnv();
    }
  } finally {
    bz.done();
  }
  await tell(msgs.join('\n'), 'Import done');
}

// ---------- paste a cURL command ----------

// split a shell command into words, handles quotes, $'..' and line continuations
function shellSplit(s) {
  const src = s.replace(/\\\r?\n/g, ' ');
  const out = [];
  let cur = '';
  let has = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || (c === '$' && src[i + 1] === "'")) {
      // single quotes are literal, $'..' understands a few escapes
      const ansi = c === '$';
      i += ansi ? 2 : 1;
      has = true;
      while (i < src.length && src[i] !== "'") {
        if (ansi && src[i] === '\\') {
          const n = src[++i];
          cur += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
        } else cur += src[i];
        i++;
      }
    } else if (c === '"') {
      i++;
      has = true;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && '"\\$`'.includes(src[i + 1])) i++;
        cur += src[i++];
      }
    } else if (c === '\\') cur += src[++i] ?? '';
    else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}

// turn a curl command into a litepost request, throws when it is not curl
function parseCurl(text) {
  const t = shellSplit(text.trim());
  if (t[0] !== 'curl') throw new Error('not a curl command');
  const o = { method: '', url: '', headers: [], data: [], form: [], user: '', get: false, head: false, json: false };
  const SHORT_ARG = 'XHdFubAeoxm';
  const LONG_ARG = new Set(['connect-timeout', 'max-time', 'proxy', 'output', 'cacert', 'cert', 'key', 'retry', 'resolve', 'limit-rate', 'write-out', 'cookie-jar', 'interface', 'proxy-user', 'dns-servers', 'retry-delay', 'max-redirs']);
  // apply one option with its value
  const apply = (name, val) => {
    if (name === 'X' || name === 'request') o.method = val.toUpperCase();
    else if (name === 'H' || name === 'header') o.headers.push(val);
    else if (['d', 'data', 'data-raw', 'data-binary', 'data-ascii', 'data-urlencode'].includes(name)) o.data.push(name === 'data-urlencode' && !val.includes('=') ? encodeURIComponent(val) : val);
    else if (name === 'json') { o.data.push(val); o.json = true; }
    else if (name === 'F' || name === 'form') o.form.push(val);
    else if (name === 'u' || name === 'user') o.user = val;
    else if (name === 'b' || name === 'cookie') o.headers.push('Cookie: ' + val);
    else if (name === 'A' || name === 'user-agent') o.headers.push('User-Agent: ' + val);
    else if (name === 'e' || name === 'referer') o.headers.push('Referer: ' + val);
    else if (name === 'url') o.url = val;
  };
  for (let i = 1; i < t.length; i++) {
    const w = t[i];
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const name = (eq > 0 ? w.slice(2, eq) : w.slice(2));
      const inline = eq > 0 ? w.slice(eq + 1) : null;
      if (name === 'get') o.get = true;
      else if (name === 'head') o.head = true;
      else if (['request', 'header', 'data', 'data-raw', 'data-binary', 'data-ascii', 'data-urlencode', 'json', 'form', 'user', 'cookie', 'user-agent', 'referer', 'url'].includes(name)) apply(name, inline ?? t[++i] ?? '');
      else if (LONG_ARG.has(name) && inline == null) i++;
    } else if (w.startsWith('-') && w.length > 1) {
      // short flags can be grouped, an option with a value takes the rest or the next word
      for (let k = 1; k < w.length; k++) {
        const f = w[k];
        if (SHORT_ARG.includes(f)) {
          apply(f, w.slice(k + 1) || t[++i] || '');
          break;
        }
        if (f === 'G') o.get = true;
        if (f === 'I') o.head = true;
      }
    } else if (!o.url) o.url = w;
  }
  return buildReq(o);
}

// split a raw multipart/form-data body into form rows, null when it does not parse
function parseMultipart(raw, ct) {
  const b = /boundary=("?)([^;"\s]+)\1/i.exec(ct)?.[2];
  if (!b) return null;
  const rows = [];
  for (const part of raw.split('--' + b)) {
    // skip the empty preamble and the closing marker
    if (!part.trim() || part.startsWith('--')) continue;
    const body = part.replace(/^\r?\n/, '');
    const cut = /\r?\n\r?\n/.exec(body);
    if (!cut) continue;
    const head = body.slice(0, cut.index);
    const name = /name="([^"]*)"/i.exec(head)?.[1];
    if (name == null) continue;
    const file = /filename="([^"]*)"/i.exec(head)?.[1];
    const value = body.slice(cut.index + cut[0].length).replace(/\r?\n$/, '');
    rows.push(file != null ? { on: true, key: name, value: '', kind: 'file', fileName: file } : { on: true, key: name, value, kind: 'text' });
  }
  return rows.length ? rows : null;
}

// turn collected request options into a litepost request, shared by curl, powershell and fetch
function buildReq(o) {
  if (!o.url) throw new Error('no url found');

  // url and query params
  let url = o.url;
  const q = url.indexOf('?');
  let params = [];
  const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
  const toRows = (str) => str.split('&').filter(Boolean).map((p) => { const e = p.indexOf('='); return { on: true, key: dec(e < 0 ? p : p.slice(0, e)), value: e < 0 ? '' : dec(p.slice(e + 1)) }; });
  if (q >= 0) { params = toRows(url.slice(q + 1)); url = url.slice(0, q); }

  // headers, with bearer and basic moved into the auth tab
  const headers = [];
  const auth = { type: 'inherit', token: '', user: '', pass: '', keyName: '', keyValue: '', addTo: 'HEADERS' };
  let ct = '';
  for (const line of o.headers) {
    const c = line.indexOf(':');
    if (c < 1) continue;
    const key = line.slice(0, c).trim();
    const value = line.slice(c + 1).trim();
    if (/^authorization$/i.test(key) && /^bearer\s+/i.test(value)) { auth.type = 'bearer'; auth.token = value.replace(/^bearer\s+/i, ''); continue; }
    if (/^authorization$/i.test(key) && /^basic\s+/i.test(value)) {
      try {
        const [u, ...p] = atob(value.replace(/^basic\s+/i, '')).split(':');
        Object.assign(auth, { type: 'basic', user: u, pass: p.join(':') });
        continue;
      } catch { /* keep as a plain header */ }
    }
    if (/^content-type$/i.test(key)) ct = value;
    headers.push({ on: true, key, value });
  }
  if (o.user) {
    const [u, ...p] = o.user.split(':');
    Object.assign(auth, { type: 'basic', user: u, pass: p.join(':') });
  }

  // body: -G moves data into the query string
  const body = { type: 'none', content: '', form: [], contentType: '' };
  const raw = o.data.join('&');
  if (o.get && raw) params.push(...toRows(raw));
  else if (o.form.length) {
    body.type = 'multipart';
    body.form = o.form.map((f) => { const e = f.indexOf('='); return { on: true, key: e < 0 ? f : f.slice(0, e), value: e < 0 || f[e + 1] === '@' ? '' : f.slice(e + 1) }; });
    // the multipart boundary is set when sending
    const i = headers.findIndex((h) => /^content-type$/i.test(h.key));
    if (i >= 0) headers.splice(i, 1);
  } else if (/multipart\/form-data/i.test(ct) && raw && parseMultipart(raw, ct)) {
    // a pasted multipart body becomes editable form rows
    body.type = 'multipart';
    body.form = parseMultipart(raw, ct);
    const i = headers.findIndex((h) => /^content-type$/i.test(h.key));
    if (i >= 0) headers.splice(i, 1);
  } else if (raw) {
    const looksJson = /^\s*[\[{]/.test(raw);
    if (o.json || /json/i.test(ct) || (!ct && looksJson)) {
      body.type = 'json';
      body.content = raw;
      const i = headers.findIndex((h) => /^content-type$/i.test(h.key) && /application\/json/i.test(h.value));
      if (i >= 0) headers.splice(i, 1);
    } else if (/x-www-form-urlencoded/i.test(ct) || !ct) {
      body.type = 'form';
      body.form = toRows(raw);
      const i = headers.findIndex((h) => /^content-type$/i.test(h.key));
      if (i >= 0) headers.splice(i, 1);
    } else {
      body.type = 'text';
      body.content = raw;
      body.contentType = ct;
    }
  }
  const method = o.head ? 'HEAD' : o.method || ((raw || o.form.length) && !o.get ? 'POST' : 'GET');
  return { method, url, params, headers, body, auth };
}

// turn a powershell Invoke-WebRequest / Invoke-RestMethod command into a litepost request
function parsePowerShell(text) {
  // a backtick at the end of a line continues the command
  const src = text.replace(/`\r?\n/g, ' ');
  const o = { method: '', url: '', headers: [], data: [], form: [], user: '', get: false, head: false, json: false };
  // backtick escapes and doubled quotes inside double quoted strings
  const unDq = (v) => v.replace(/`([\s\S])|""|\$\(\[char\](\d+)\)/g, (m, c, n) => (n ? String.fromCharCode(+n) : m === '""' ? '"' : c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c === '0' ? '\0' : c));
  const unSq = (v) => v.replace(/''/g, "'");
  // session user agent and cookies
  const strRe = String.raw`"(?:` + '`[\\s\\S]|""|[^"`])*"' + String.raw`|'(?:''|[^'])*'`;
  const val = (q) => (q[0] === '"' ? unDq(q.slice(1, -1)) : unSq(q.slice(1, -1)));
  const ua = new RegExp(String.raw`\.UserAgent\s*=\s*(` + strRe + ')').exec(src);
  if (ua) o.headers.push('User-Agent: ' + val(ua[1]));
  const ck = [...src.matchAll(new RegExp(String.raw`System\.Net\.Cookie\(\s*(` + strRe + String.raw`)\s*,\s*(` + strRe + ')', 'g'))];
  if (ck.length) o.headers.push('Cookie: ' + ck.map((m) => val(m[1]) + '=' + val(m[2])).join('; '));
  // tokens: strings, @{ } blocks, = ; and bare words
  const re = new RegExp('(' + strRe + String.raw`)|(@\{)|(\})|(=)|(;)|([^\s"'=;{}]+)`, 'g');
  const tok = [...src.matchAll(re)].map((m) => (m[1] ? { s: val(m[1]) } : { w: m[0] }));
  let i = tok.findIndex((x) => x.w && /^(Invoke-(WebRequest|RestMethod)|iwr|irm)$/i.test(x.w));
  if (i < 0) throw new Error('no Invoke-WebRequest found');
  // value after a parameter: a string, a word, or a @{ } block of "key"="value" pairs
  const hdrs = () => {
    const out = [];
    for (i++; i < tok.length && tok[i].w !== '}'; i++) {
      if (tok[i].s != null && tok[i + 1]?.w === '=' && tok[i + 2]) {
        out.push([tok[i].s, tok[i + 2].s ?? tok[i + 2].w]);
        i += 2;
      }
    }
    return out;
  };
  for (i++; i < tok.length; i++) {
    const t = tok[i];
    if (t.s != null) { if (!o.url) o.url = t.s; continue; }
    if (!/^-/.test(t.w)) continue;
    const name = t.w.slice(1).toLowerCase();
    const next = tok[i + 1];
    if (name === 'headers' && next?.w === '@{') { i++; for (const [k, v] of hdrs()) if (!/^(authority|method|path|scheme)$/i.test(k)) o.headers.push(k + ': ' + v); continue; }
    // a body wrapped in a call like ([System.Text.Encoding]::UTF8.GetBytes("...")) takes the first string inside
    if (name === 'body' && next && next.s == null) {
      let j = i + 1;
      while (j < tok.length && j < i + 8 && tok[j].s == null) j++;
      if (tok[j]?.s != null) { o.data.push(tok[j].s); i = j; continue; }
    }
    const v = next ? next.s ?? next.w : '';
    if (name === 'uri') o.url = v;
    else if (name === 'method') o.method = v.toUpperCase();
    else if (name === 'body') o.data.push(v);
    else if (name === 'contenttype') o.headers.push('Content-Type: ' + v);
    else if (name === 'useragent') o.headers.push('User-Agent: ' + v);
    else if (name === 'usebasicparsing' || name === 'skipcertificatecheck' || name === 'allowunencryptedauthentication') continue;
    else if (next && !/^-/.test(next.w || '')) { /* unknown parameter with a value, skip the value */ }
    else continue;
    i++;
  }
  return buildReq(o);
}

// turn a fetch("url", { ... }) call (browser devtools "copy as fetch") into a litepost request
function parseFetch(text) {
  const src = text.trim();
  const m = /^(?:await\s+)?fetch\s*\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`)/.exec(src);
  if (!m) throw new Error('no fetch call found');
  const o = { method: '', url: m[1][0] === '"' ? JSON.parse(m[1]) : m[1].slice(1, -1), headers: [], data: [], form: [], user: '', get: false, head: false, json: false };
  // the options object, found by matching braces outside of strings
  const from = src.indexOf('{', m[0].length);
  let opts = {};
  if (from >= 0) {
    let depth = 0, q = '', end = -1;
    for (let i = from; i < src.length && end < 0; i++) {
      const c = src[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; }
      else if (c === '"' || c === "'" || c === '`') q = c;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) end = i;
    }
    if (end < 0) throw new Error('fetch options are not closed');
    try { opts = JSON.parse(src.slice(from, end + 1).replace(/,(\s*[}\]])/g, '$1')); } catch { throw new Error('fetch options are not valid JSON'); }
  }
  const hs = opts.headers && typeof opts.headers === 'object' ? opts.headers : {};
  for (const [k, v] of Object.entries(hs)) o.headers.push(k + ': ' + v);
  // referrer option becomes a Referer header unless one is already set
  if (opts.referrer && !Object.keys(hs).some((k) => /^referer$/i.test(k))) o.headers.push('Referer: ' + opts.referrer);
  if (opts.method) o.method = String(opts.method).toUpperCase();
  if (typeof opts.body === 'string') o.data.push(opts.body);
  return buildReq(o);
}

// read a pasted command, curl, powershell or fetch
function parseRequest(text) {
  const t = text.trim();
  if (/^curl\b/i.test(t)) return parseCurl(t);
  if (isFetch(t)) return parseFetch(t);
  if (isPowerShell(t)) return parsePowerShell(t);
  throw new Error('not a cURL, PowerShell or fetch command');
}
const isPowerShell = (t) => /^(\$\w+\s*=\s*New-Object|\$\w+\.\w+\s*=|Invoke-(WebRequest|RestMethod)\b|iwr\s|irm\s)/i.test(t.trim());
const isFetch = (t) => /^(await\s+)?fetch\s*\(/.test(t.trim());
const isRequestText = (t) => /^curl\s/i.test(t) || isFetch(t) || isPowerShell(t);
const kindOf = (t) => (/^\s*curl\b/i.test(t) ? 'cURL' : isFetch(t) ? 'fetch' : 'PowerShell');

// fill the editor from a parsed curl request
function applyCurl(r) {
  // json bodies come in already formatted
  if (r.body.type === 'json' && r.body.content.trim()) r.body.content = jsonFormat(r.body.content);
  Object.assign(state.cur, r);
  state.reqTab = r.body.type !== 'none' && !r.params.length && !r.headers.length ? 'body' : state.reqTab;
  renderReq();
  toast('Request filled from cURL');
}

// color a curl command, one html string per line so line numbers can sit beside them
function hlCurl(src) {
  const lines = [''];
  // add text with a class, split at line breaks so spans never cross lines
  const emit = (cls, t) => t.split('\n').forEach((part, i) => {
    if (i) lines.push('');
    if (part) lines[lines.length - 1] += cls ? `<span class="${cls}">${escHtml(part)}</span>` : escHtml(part);
  });
  const re = /('[^']*'?|"(?:[\\`][\s\S]|[^"\\`])*"?)|(^|\s)(curl|fetch|Invoke-\w+|iwr|irm)(?=[\s(]|$)|(\s)(--?[A-Za-z][\w-]*)|([\\`]$)/gm;
  let last = 0, m;
  while ((m = re.exec(src))) {
    emit('', src.slice(last, m.index));
    if (m[1]) emit('js', m[1]);
    else if (m[3]) { emit('', m[2]); emit('jb', m[3]); }
    else if (m[5]) { emit('', m[4]); emit('jk', m[5]); }
    else emit('jn', m[6]);
    last = m.index + m[0].length;
  }
  emit('', src.slice(last));
  return lines;
}

// popup to check a pasted curl command before importing it
async function importCurl(text) {
  const area = h('textarea', { class: 'curl-in wrap', spellcheck: false, value: text });
  // colored layer with line numbers under the transparent textarea
  const hl = h('div', { class: 'curl-hl wrap', 'aria-hidden': 'true' });
  const box = h('div', { class: 'curl-box' }, hl, area);
  const paint = () => {
    hl.innerHTML = hlCurl(area.value).map((l, i) => `<div class="cl"><i>${i + 1}</i><span>${l || ' '}</span></div>`).join('');
    // keep text width equal to the textarea when its scrollbar shows
    hl.style.setProperty('--sb', area.offsetWidth - area.clientWidth + 'px');
    hl.scrollTop = area.scrollTop;
    hl.scrollLeft = area.scrollLeft;
  };
  area.addEventListener('scroll', () => { hl.scrollTop = area.scrollTop; hl.scrollLeft = area.scrollLeft; });
  const st = h('p', { class: 'curl-st' });
  let parsed = null;
  // toolbar: clear, wrap long lines, copy
  const tool = (name, title, fn) => h('button', { type: 'button', class: 'ib', title, 'data-ic': '1', onclick: fn }, icon(name, 15));
  const bar = h('div', { class: 'curl-bar' }, h('span', { class: 'grow' }, 'cURL / PowerShell / fetch'),
    tool('trash', 'Clear', () => { area.value = ''; area.dispatchEvent(new Event('input')); area.focus(); }),
    tool('wrap', 'Wrap lines', (e) => {
      const on = area.classList.toggle('wrap');
      hl.classList.toggle('wrap', on);
      area.wrap = on ? 'soft' : 'off';
      e.currentTarget.classList.toggle('on', on);
      paint();
    }),
    tool('copy', 'Copy', () => navigator.clipboard.writeText(area.value).then(() => toast('cURL copied'))));
  bar.querySelector('[title="Wrap lines"]').classList.add('on');
  // parse on every edit, the import button only works for a valid command
  const check = (dlg) => {
    try { parsed = parseRequest(area.value); } catch (e) { parsed = null; st.textContent = '✗ ' + e.message; }
    if (parsed) st.textContent = `✓ Valid ${kindOf(area.value)}: ${parsed.method} ${parsed.url}`;
    st.className = 'curl-st ' + (parsed ? 'ok' : 'bad');
    const btn = dlg?.querySelector('.row-end button:last-child');
    if (btn) btn.disabled = !parsed;
  };
  const ok = await modal({
    title: 'Import request', cls: 'curl', content: h('div', {}, bar, box, st),
    buttons: [{ label: 'Cancel', value: false, cancel: true }, { label: 'Import', value: true, cls: 'primary' }],
    onOpen: (d) => {
      area.addEventListener('input', () => { paint(); check(d); });
      new ResizeObserver(paint).observe(area);
      paint(); check(d);
      d.querySelector('.row-end button:last-child').focus();
    },
  });
  if (ok && parsed) applyCurl(parsed);
}

// ---------- export ----------

// save text as a file in the browser
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// litepost uses <<VAR>> too, other tools only know {{VAR}}
const toBraces = (s) => String(s ?? '').replace(/<<\s*([\w.-]+)\s*>>/g, '{{$1}}');

// request to postman collection v2.1 item
function pmItem(r) {
  const d = r.data;
  const rows = (arr) => (arr || []).filter((x) => x.key);
  const query = rows(d.params).map((x) => ({ key: x.key, value: toBraces(x.value), ...(x.on ? {} : { disabled: true }) }));
  const on = query.filter((q) => !q.disabled).map((q) => encodeURIComponent(q.key).replace(/%7B/g, '{').replace(/%7D/g, '}') + '=' + q.value);
  const url = toBraces(d.url);
  const item = {
    name: d.name || r.path.split('/').pop(),
    request: {
      method: d.method || 'GET',
      header: rows(d.headers).map((x) => ({ key: x.key, value: toBraces(x.value), ...(x.on ? {} : { disabled: true }) })),
      url: { raw: url + (on.length ? '?' + on.join('&') : ''), ...(query.length ? { query } : {}) },
    },
  };
  // body by type
  const b = d.body || {};
  if (b.type === 'json') item.request.body = { mode: 'raw', raw: toBraces(b.content), options: { raw: { language: 'json' } } };
  else if (b.type === 'text') item.request.body = { mode: 'raw', raw: toBraces(b.content) };
  else if (b.type === 'form') item.request.body = { mode: 'urlencoded', urlencoded: rows(b.form).map((x) => ({ key: x.key, value: toBraces(x.value), ...(x.on ? {} : { disabled: true }) })) };
  else if (b.type === 'multipart') item.request.body = { mode: 'formdata', formdata: rows(b.form).map((x) => ({ key: x.key, type: x.kind === 'file' ? 'file' : 'text', ...(x.kind === 'file' ? { src: x.fileName || '' } : { value: toBraces(x.value) }), ...(x.on ? {} : { disabled: true }) })) };
  // auth, inherit means nothing is written
  const au = d.auth || {};
  const kv = (o) => Object.entries(o).map(([key, value]) => ({ key, value: toBraces(value), type: 'string' }));
  if (au.type === 'none') item.request.auth = { type: 'noauth' };
  if (au.type === 'bearer') item.request.auth = { type: 'bearer', bearer: kv({ token: au.token }) };
  if (au.type === 'basic') item.request.auth = { type: 'basic', basic: kv({ username: au.user, password: au.pass }) };
  if (au.type === 'apikey') item.request.auth = { type: 'apikey', apikey: kv({ key: au.keyName, value: au.keyValue, in: au.addTo === 'QUERY_PARAMS' ? 'query' : 'header' }) };
  if (d.description) item.request.description = d.description;
  return item;
}

// all requests to a nested postman collection
function postmanCollection(name, items, folders) {
  const root = { info: { name, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] };
  const dirs = { '': root };
  // get or create the folder node for a path
  const dirFor = (parts) => {
    let key = '';
    let node = root;
    for (const p of parts) {
      key = key ? key + '/' + p : p;
      if (!dirs[key]) {
        const n = { name: p, item: [] };
        const fm = folders[key];
        // folder auth carries over, folder headers have no place in postman
        if (fm?.auth?.type === 'bearer') n.auth = { type: 'bearer', bearer: [{ key: 'token', value: toBraces(fm.auth.token), type: 'string' }] };
        if (fm?.auth?.type === 'basic') n.auth = { type: 'basic', basic: [{ key: 'username', value: toBraces(fm.auth.user), type: 'string' }, { key: 'password', value: toBraces(fm.auth.pass), type: 'string' }] };
        node.item.push(n);
        dirs[key] = n;
      }
      node = dirs[key];
    }
    return node;
  };
  for (const r of items) {
    const parts = r.path.split('/');
    dirFor(parts.slice(0, -1)).item.push(pmItem(r));
  }
  return root;
}

// litepost data to an insomnia v4 export, variables become {{ _.name }}
function insomniaExport(ws, items, folders, envs) {
  const iv = (s) => toBraces(s).replace(/\{\{\s*([\w.-]+)\s*\}\}/g, '{{ _.$1 }}');
  const res = [{ _id: 'wrk_1', _type: 'workspace', parentId: null, name: ws, scope: 'collection' }];
  const dirs = {};
  let n = 0;
  // folder id for a path, creating parents first
  const dirId = (parts) => {
    let key = '';
    let parent = 'wrk_1';
    for (const p of parts) {
      key = key ? key + '/' + p : p;
      if (!dirs[key]) {
        dirs[key] = 'fld_' + ++n;
        res.push({ _id: dirs[key], _type: 'request_group', parentId: parent, name: p });
      }
      parent = dirs[key];
    }
    return parent;
  };
  const pairs = (arr) => (arr || []).filter((x) => x.key).map((x) => ({ name: x.key, value: iv(x.value), ...(x.on ? {} : { disabled: true }) }));
  for (const r of items) {
    const d = r.data;
    const b = d.body || {};
    const au = d.auth || {};
    const q = { _id: 'req_' + ++n, _type: 'request', parentId: dirId(r.path.split('/').slice(0, -1)), name: d.name || r.path.split('/').pop(), method: d.method || 'GET', url: iv(d.url), headers: pairs(d.headers), parameters: pairs(d.params) };
    if (d.description) q.description = d.description;
    if (b.type === 'json') q.body = { mimeType: 'application/json', text: iv(b.content) };
    else if (b.type === 'text') q.body = { mimeType: 'text/plain', text: iv(b.content) };
    else if (b.type === 'form') q.body = { mimeType: 'application/x-www-form-urlencoded', params: pairs(b.form) };
    else if (b.type === 'multipart') q.body = { mimeType: 'multipart/form-data', params: (b.form || []).filter((x) => x.key).map((x) => ({ name: x.key, ...(x.kind === 'file' ? { type: 'file', fileName: x.fileName || '' } : { value: iv(x.value) }), ...(x.on ? {} : { disabled: true }) })) };
    if (au.type === 'bearer') q.authentication = { type: 'bearer', token: iv(au.token) };
    if (au.type === 'basic') q.authentication = { type: 'basic', username: iv(au.user), password: iv(au.pass) };
    if (au.type === 'apikey') q.authentication = { type: 'apikey', key: iv(au.keyName), value: iv(au.keyValue), addTo: au.addTo === 'QUERY_PARAMS' ? 'queryParams' : 'header' };
    res.push(q);
  }
  // environments hang under a base environment
  if (envs && Object.keys(envs).length) {
    res.push({ _id: 'env_base', _type: 'environment', parentId: 'wrk_1', name: 'Base Environment', data: {} });
    Object.entries(envs).forEach(([name, vars], i) => res.push({ _id: 'env_' + (i + 1), _type: 'environment', parentId: 'env_base', name, data: vars }));
  }
  return { _type: 'export', __export_format: 4, __export_date: new Date().toISOString(), __export_source: 'litepost', resources: res };
}

// export dialog: pick what to download for the current workspace
function exportMenu(folder = '') {
  const wsName = state.wsList.find((w) => w.id === state.ws)?.name || 'workspace';
  // a folder export carries only that folder, named after it
  const ws = folder ? folder.split('/').pop() : wsName;
  const stamp = new Date().toISOString().slice(0, 10);
  const slug = ws.replace(/[^\w.-]+/g, '-');
  // run each picked export one after another under one loading overlay
  const runAll = async (list) => {
    const bz = busy('Preparing export…');
    await bz.painted;
    try {
      for (const [i, what] of list.entries()) {
        if (i) await new Promise((r) => setTimeout(r, 350));
        await doExport(what);
      }
    } finally { bz.done(); }
  };
  const doExport = async (what) => {
    // always export fresh data
    let { tree: items, folders, env } = await api('/api/load?env=1');
    if (folder) {
      // keep the folder and everything under it, paths start at the folder itself
      const inside = (p) => p === folder || p.startsWith(folder + '/');
      const cut = folder.includes('/') ? folder.lastIndexOf('/') + 1 : 0;
      items = items.filter((r) => inside(r.path)).map((r) => ({ ...r, path: r.path.slice(cut) }));
      folders = Object.fromEntries(Object.entries(folders).filter(([p]) => inside(p)).map(([p, m]) => [p.slice(cut), m]));
    }
    if (what === 'postman') {
      if (!items.length) return toast('No saved requests to export');
      download(`${slug}-postman-${stamp}.json`, JSON.stringify(postmanCollection(ws, items, folders), null, 2));
      return toast('Postman collection exported. It may contain tokens, keep it private');
    }
    if (what === 'insomnia') {
      if (!items.length && !Object.keys(env.envs).length) return toast('Nothing to export yet');
      download(`${slug}-insomnia-${stamp}.json`, JSON.stringify(insomniaExport(ws, items, folders, env.envs), null, 2));
      return toast('Insomnia export done. It may contain tokens, keep it private');
    }
    const out = { litepost: 1, workspace: ws, exportedAt: new Date().toISOString() };
    if (what !== 'env') Object.assign(out, { collections: items, folders });
    if (what !== 'col') out.environments = env.envs;
    const empty = (what === 'col' && !items.length) || (what === 'env' && !Object.keys(env.envs).length) || (what === 'all' && !items.length && !Object.keys(env.envs).length);
    if (empty) return toast('Nothing to export yet');
    download(`${slug}-${what === 'all' ? 'backup' : what === 'col' ? 'collections' : 'environments'}-${stamp}.json`, JSON.stringify(out, null, 2));
    toast('Exported. The file may contain tokens, keep it private');
  };
  // one modal for every export entry point, pick a format then confirm
  // step 1: format in one row, step 2 (litepost only): what to include
  const formats = [
    ['litepost', 'Litepost', 'Import it back here or share it with other Litepost users'],
    ['postman', 'Postman', 'Collection v2.1, environments not included'],
    ['insomnia', 'Insomnia', 'Export v4 with environments'],
  ];
  const parts = [
    ['all', 'Everything', folder ? 'This folder and all environments' : 'Requests, folders and environments'],
    ['col', 'Collections only', folder ? 'This folder, no environments' : 'Requests and folders, no environments'],
    ['env', 'Environments only', 'Variables of every environment'],
  ];
  let fmt = 'litepost';
  let pick = 'all';
  const radio = (name, [key, label, desc], on, set) => h('label', { class: 'xopt' },
    h('input', { type: 'radio', name, checked: on, onchange: () => set(key) }),
    h('span', { class: 'xtxt' }, h('b', {}, label), h('small', {}, desc)));
  const incl = h('div', {}, h('div', { class: 'menu-h' }, 'Include'),
    h('div', { class: 'xrow' }, parts.map((o) => radio('xpart', o, o[0] === pick, (k) => { pick = k; }))));
  const fmtBox = h('div', {}, h('div', { class: 'menu-h' }, 'Format'),
    h('div', { class: 'xrow' }, formats.map((o) => radio('xfmt', o, o[0] === fmt, (k) => {
      fmt = k;
      // include only applies to the litepost format, others have a fixed content
      incl.classList.toggle('off', k !== 'litepost');
      incl.querySelectorAll('input').forEach((i) => { i.disabled = k !== 'litepost'; });
      hint.textContent = k === 'postman' ? 'Postman files hold collections only, environments are not included.' : k === 'insomnia' ? 'Insomnia files hold collections and environments.' : '';
    }))));
  const hint = h('p', { class: 'note' }, '');
  const body = h('div', { class: 'xp' }, incl, fmtBox, hint,
    h('p', { class: 'note' }, 'The file may contain tokens and secrets. Check it before you share it.'));
  modal({
    title: folder ? `Export folder “${ws}”` : 'Export', content: body, cls: 'wide xport',
    buttons: [{ label: 'Cancel', value: null, cancel: true }, { label: 'Export', value: 'go', cls: 'primary' }],
  }).then((v) => { if (v === 'go') runAll([fmt === 'litepost' ? pick : fmt]); });
}

// ---------- accounts ----------

// sign in or create an account, resolves with the user
let authP = null;
// message from a failed social login, read once from the url
let authError = '';
function authScreen() {
  return (authP ||= new Promise(async (resolve) => {
    const info = await fetch('/api/session').then((r) => r.json());
    let signup = info.firstUser;
    const dlg = h('dialog', { class: 'modal auth' });
    dlg.addEventListener('cancel', (e) => e.preventDefault());
    const draw = () => {
      // form fields and the error line
      const name = h('input', { class: 'modal-input', placeholder: 'Your name', autocomplete: 'name' });
      const email = h('input', { class: 'modal-input', type: 'email', placeholder: 'you@example.com', autocomplete: 'username' });
      const pass = h('input', { class: 'modal-input', type: 'password', placeholder: signup ? 'At least 8 characters' : 'Your password', autocomplete: signup ? 'new-password' : 'current-password' });
      const err = h('p', { class: 'form-err' }, authError);
      authError = '';
      const go = h('button', { class: 'primary auth-go' }, signup ? 'Create account' : 'Sign in');
      // social login buttons with provider icons, only for providers configured on the server
      const LOGOS = {
        github: '<svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.5 7.5 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>',
        google: '<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"/><path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.9 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>',
      };
      const social = (info.providers || []).length
        ? h('div', {},
          h('div', { class: 'auth-social' }, ...info.providers.map((p) => {
            const a = h('a', { class: 'oauth-btn', href: '/api/auth/oauth/' + p });
            a.innerHTML = LOGOS[p] + '<span>' + (p === 'github' ? 'GitHub' : 'Google') + '</span>';
            return a;
          })),
          h('div', { class: 'or' }, 'or continue with email'))
        : null;
      // submit to the login or signup route
      const submit = async () => {
        err.textContent = '';
        go.disabled = true;
        try {
          const r = await fetch(signup ? '/api/signup' : '/api/login', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: name.value, email: email.value, password: pass.value }),
          });
          const d = await r.json();
          if (!r.ok) return (err.textContent = d.error || 'Something went wrong');
          state.user = d.user;
          dlg.close();
          dlg.remove();
          authP = null;
          resolve(d.user);
        } finally {
          go.disabled = false;
        }
      };
      go.onclick = submit;
      // small helpers for inline svg icons
      const icon = (cls, svg) => {
        const s = h('span', { class: cls });
        s.innerHTML = svg;
        return s;
      };
      const I = {
        mail: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
        lock: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
        user: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
        eye: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
        eyeOff: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 6.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 4.2-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
      };
      const eye = h('button', { type: 'button', class: 'eye', title: 'Show or hide password' });
      eye.innerHTML = I.eye;
      eye.onclick = () => {
        pass.type = pass.type === 'password' ? 'text' : 'password';
        eye.innerHTML = pass.type === 'password' ? I.eye : I.eyeOff;
      };
      // brand panel: headline, a mini preview of the app and feature chips
      const side = h('div', { class: 'auth-side' },
        h('div', { class: 'auth-brand' }, h('img', { src: 'icon.png', alt: '' }), h('span', {}, 'lite', h('b', {}, 'post'))),
        h('div', { class: 'auth-hero' },
          h('h1', {}, 'Send requests,', h('br'), h('span', {}, 'share with your team.')),
          h('p', {}, 'A lightweight API client with workspaces, environments and history. Free, fast, and yours to host.')),
        h('div', { class: 'auth-mock' },
          h('div', { class: 'mock-dots' }, h('i'), h('i'), h('i')),
          h('div', { class: 'mock-bar' }, h('span', { class: 'm' }, 'GET'), h('span', { class: 'u' }, '{{baseUrl}}/users/42'), h('span', { class: 'go' }, 'Send')),
          h('div', { class: 'mock-res' },
            h('div', { class: 'mock-meta' }, h('span', { class: 'st' }, '200 OK'), '  ·  184 ms  ·  312 B'),
            h('div', {}, '{ ', h('span', { class: 'k' }, '"id"'), ': 42, ', h('span', { class: 'k' }, '"name"'), ': ', h('span', { class: 's' }, '"Ada"'), ' }'))),
        h('div', { class: 'auth-chips' }, ...['Free and lightweight', 'Teams and workspaces', 'Postman, Insomnia, Hoppscotch import', 'MCP for AI assistants'].map((t) => h('span', {}, t))));
      // form panel
      const title = info.firstUser ? 'Set up Litepost' : signup ? 'Create your account' : 'Welcome back';
      const sub = info.firstUser ? 'Create the owner account to get started.' : signup ? 'Use the email address you were invited with.' : 'Sign in to continue to your workspaces.';
      const main = h('div', { class: 'auth-main' },
        h('div', { class: 'auth-box' },
          h('div', { class: 'auth-mbrand' }, h('img', { src: 'icon.png', alt: '' }), h('span', {}, 'lite', h('b', {}, 'post'))),
          h('h2', {}, title),
          h('p', { class: 'auth-sub' }, sub),
          social,
          h('div', { class: 'auth-form' },
            signup ? h('label', {}, 'Name', h('div', { class: 'afield' }, icon('lead', I.user), name)) : null,
            h('label', {}, 'Email', h('div', { class: 'afield' }, icon('lead', I.mail), email)),
            h('label', {}, 'Password', h('div', { class: 'afield' }, icon('lead', I.lock), pass, eye)),
            err, go),
          info.firstUser ? null : h('p', { class: 'auth-switch' }, signup ? 'Already have an account?' : 'No account yet?',
            h('button', { type: 'button', onclick: () => { signup = !signup; draw(); } }, signup ? 'Sign in' : 'Create account')),
          h('p', { class: 'auth-foot' }, info.firstUser ? 'This account becomes the owner. Later accounts can only join by invitation.' : 'Access is by invitation only.'),
          // how to run your own copy instead of using this one
          h('details', { class: 'auth-own' },
            h('summary', {}, 'Want your own workspace? Run it on your own server'),
            h('p', {}, 'This instance is private and its storage is not open to new users. Litepost is free and self-hostable, so you can run your own copy with your own database:'),
            h('ol', {},
              h('li', {}, 'Get the code: clone the Litepost repository.'),
              h('li', {}, 'Locally: run ', h('code', {}, 'npm start'), ' and open ', h('code', {}, 'localhost:4321'), '. No database or login needed, data stays in files.'),
              h('li', {}, 'On a server or Vercel: create a free Postgres database (for example Supabase), then set ', h('code', {}, 'DATABASE_URL'), ' and ', h('code', {}, 'OWNER_EMAIL'), '.'),
              h('li', {}, 'Open your own URL and sign up with that email. You become the owner and can invite your team.')),
            h('p', {}, 'The README has the full steps under "Deploy your own".'))));
      dlg.replaceChildren(side, main);
      dlg.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));
      setTimeout(() => (signup ? name : email).focus(), 0);
    };
    draw();
    document.body.append(dlg);
    dlg.showModal();
  }));
}

// change password from the account menu
async function changePassword() {
  const cur = await askText('Current password', { type: 'password', ok: 'Next' });
  if (!cur) return;
  const next = await askText('New password (at least 8 characters)', { type: 'password', ok: 'Change' });
  if (!next) return;
  try {
    await post('/api/password', { current: cur, next });
    toast('Password changed');
  } catch { /* error already shown */ }
}

// ---------- workspaces ----------

const myRole = () => state.wsList.find((w) => w.id === state.ws)?.role || 'owner';

// viewers can read but not send or save
function applyRole() {
  const ro = myRole() === 'viewer';
  const sending = state.tab.sending;
  $('#send').disabled = ro || sending;
  // only touch the label text so the icon stays
  const lbl = $('#send').lastChild;
  if (lbl && lbl.nodeType === 3) lbl.textContent = sending ? 'Sending…' : 'Send';
  $('#save').disabled = ro;
  $('#stress').disabled = ro;
  $('#send').title = $('#save').title = ro ? 'Viewers cannot change or send' : '';
}

// show the current workspace name on the switcher button
function paintWs() {
  const w = state.wsList.find((x) => x.id === state.ws);
  $('#ws-btn .dd-label').textContent = w ? w.name : 'Workspace';
}

// load the workspace list and pick a valid current one
async function refreshWs(known) {
  let list = known || (await api('/api/workspaces'));
  if (!list.length) list = [await post('/api/workspaces', { name: 'My workspace' })];
  state.wsList = list;
  if (!list.some((w) => w.id === state.ws)) state.ws = list[0].id;
  try { localStorage.setItem('lp.ws', state.ws); } catch { /* storage blocked */ }
  paintWs();
}

// switch workspace: reset the editor and reload everything for it
async function switchWs(id) {
  state.ws = id;
  try { localStorage.setItem('lp.ws', id); } catch { /* storage blocked */ }
  tabsReady = false;
  state.tabs = [mkTab()];
  state.tab = state.tabs[0];
  Object.assign(state, { q: '', items: [], folders: {} });
  state.openDirs.clear();
  $('#q').value = '';
  paintWs();
  applyRole();
  renderRes();
  renderSide();
  const name = state.wsList.find((w) => w.id === id)?.name;
  const bz = busy(name ? `Loading ${name}…` : 'Loading workspace…');
  await bz.painted;
  try {
    await loadTree(true);
    restoreTabs();
  } finally {
    bz.done();
  }
}

// create, rename and delete workspaces
async function newWorkspace() {
  const name = await askText('New workspace', { placeholder: 'Project name', ok: 'Create' });
  if (!name?.trim()) return;
  try {
    const w = await post('/api/workspaces', { name });
    await refreshWs();
    await switchWs(w.id);
  } catch { /* error already shown */ }
}
async function renameWorkspace() {
  const cur = state.wsList.find((w) => w.id === state.ws);
  const name = await askText('Rename workspace', { value: cur.name, ok: 'Rename' });
  if (!name?.trim() || name === cur.name) return;
  try {
    const r = await put('/api/workspaces', { name });
    state.ws = r.id;
    await refreshWs();
  } catch { /* error already shown */ }
}
async function deleteWorkspace() {
  const cur = state.wsList.find((w) => w.id === state.ws);
  if (!(await ask(`Delete workspace "${cur.name}" with all its requests, environments and history? This cannot be undone.`, { title: 'Delete workspace', ok: 'Delete', danger: true }))) return;
  try {
    await api('/api/workspaces', { method: 'DELETE' });
    state.ws = '';
    await refreshWs();
    await switchWs(state.ws);
  } catch { /* error already shown */ }
}

// members dialog: list, change role, remove, invite by email
async function membersDialog() {
  const owner = myRole() === 'owner';
  const list = h('div', { class: 'members' });
  const draw = async () => {
    const { members } = await api('/api/members');
    list.replaceChildren(...members.map((m) =>
      h('div', { class: 'mrow' },
        h('div', { class: 'minfo' }, h('div', { class: 'mname' }, m.name || m.email),
          h('div', { class: 'note' }, m.email + (m.joined ? '' : ' · invited, no account yet'))),
        owner
          ? dropdown({ options: ['owner', 'editor', 'viewer'], value: m.role, onchange: async (v) => { try { await put('/api/members', { email: m.email, role: v }); } catch { /* shown */ } draw(); } })
          : h('span', { class: 'chip' }, m.role),
        owner ? h('button', {
          class: 'x', title: 'Remove', onclick: async () => {
            if (!(await ask(`Remove ${m.email} from this workspace?`, { title: 'Remove member', ok: 'Remove', danger: true }))) return;
            try { await api('/api/members?email=' + encodeURIComponent(m.email), { method: 'DELETE' }); } catch { /* shown */ }
            draw();
          },
        }, '×') : null)));
  };
  // invite form, only owners can add people
  let inviteRole = 'editor';
  const email = h('input', { class: 'modal-input', type: 'email', placeholder: 'person@email.com', spellcheck: false });
  const add = async () => {
    if (!email.value.trim()) return;
    try {
      await put('/api/members', { email: email.value, role: inviteRole });
      email.value = '';
      toast('Member added');
    } catch { /* shown */ }
    draw();
  };
  email.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  const form = owner
    ? h('div', { class: 'invite' }, email, dropdown({ options: ['editor', 'viewer', 'owner'], value: 'editor', onchange: (v) => (inviteRole = v) }), h('button', { class: 'primary', onclick: add }, 'Add'))
    : null;
  await modal({
    title: 'Members · ' + state.wsList.find((w) => w.id === state.ws).name, cls: 'wide',
    content: h('div', {}, list, form, h('p', { class: 'note' },
      'Owners manage members, editors change and send requests, viewers only read. Someone without an account signs up with the invited email. Everyone here sees the same environment values, including secrets.')),
    buttons: [{ label: 'Close', value: true, cls: 'primary', cancel: true }],
    onOpen: draw,
  });
}

// workspace switcher menu
function wsMenu(anchor) {
  const owner = myRole() === 'owner';
  popup(anchor, [
    { header: 'Workspaces' },
    ...state.wsList.map((w) => ({ label: w.name + (w.role === 'owner' ? '' : ` (${w.role})`), selected: w.id === state.ws, onpick: () => w.id !== state.ws && switchWs(w.id) })),
    { header: 'Manage' },
    { label: 'New workspace…', onpick: newWorkspace },
    myRole() !== 'viewer' ? { label: 'Convert <<var>> to {{var}}', onpick: convertVars } : null,
    state.teams ? { label: 'Members…', onpick: membersDialog } : null,
    owner ? { label: 'Rename…', onpick: renameWorkspace } : null,
    owner ? { label: 'Delete…', danger: true, onpick: deleteWorkspace } : null,
  ], { matchWidth: true });
}

// rewrite saved requests from <<var>> to {{var}}, the server converts while importing
async function convertVars() {
  const re = /<<\s*[\w.-]+\s*>>/;
  const items = state.items.filter((i) => re.test(JSON.stringify(i.data)));
  const folders = Object.fromEntries(Object.entries(state.folders).filter(([, m]) => re.test(JSON.stringify(m))));
  if (!items.length && !Object.keys(folders).length) return toast('Nothing to convert');
  if (!(await ask(`Change <<var>> to {{var}} in ${items.length} request${items.length === 1 ? '' : 's'}${Object.keys(folders).length ? ' and some folders' : ''}? Both work when sending, {{var}} is what Postman uses.`, { title: 'Convert variables', ok: 'Convert' }))) return;
  const bz = busy('Converting…');
  await bz.painted;
  try {
    const r = await api('/api/import', { method: 'POST', body: JSON.stringify({ litepost: 1, collections: items, folders }) });
    if (r.error) return tell(r.error, 'Could not convert');
    // open tabs follow the new content unless they have edits
    state.tabs.forEach((t) => {
      const it = items.find((i) => i.path === t.curPath);
      if (it && !isDirty(t)) { t.cur = normReq(JSON.parse(JSON.stringify(it.data).replace(/<<\s*([\w.-]+)\s*>>/g, '{{$1}}'))); t.saved = snap(t.cur); }
    });
    await loadTree();
    activate(state.tab);
  } finally {
    bz.done();
  }
  toast('Converted');
}

// account button at the bottom of the sidebar, shows who is signed in
function renderAccount() {
  const slot = $('#acct');
  if (!slot) return;
  slot.replaceChildren();
  slot.style.display = state.teams && state.user ? '' : 'none';
  if (!state.teams || !state.user) return;
  const nm = state.user.name || state.user.email;
  const btn = h('button', { type: 'button', class: 'acct-btn', title: state.user.email, onclick: () => acctMenu(btn) },
    h('span', { class: 'avatar' }, (nm[0] || '?').toUpperCase()),
    h('span', { class: 'acct-t' }, h('b', {}, nm), h('small', {}, state.user.email)),
    icon('chevron', 15));
  slot.append(btn);
}
async function signOut() {
  await post('/api/logout', {});
  location.reload();
}
function acctMenu(anchor) {
  popup(anchor, [
    { header: state.user?.email || 'Account' },
    { label: 'Change password…', onpick: changePassword },
    { label: 'Sign out', danger: true, onpick: signOut },
  ], { matchWidth: true });
}

// ---------- wiring ----------

// wire up static controls
function init() {
  // custom dropdowns replace the placeholders in the markup
  $('#method-slot').replaceWith(dropdown({
    id: 'method', options: METHODS.map((m) => ({ value: m, label: m, cls: 'mt-' + m })), value: 'GET',
    onchange: (v) => { state.cur.method = v; renderTabs(); },
  }));
  $('#env-slot').replaceWith(dropdown({
    id: 'env', cls: 'env-dd', options: [{ value: '', label: 'No environment' }], value: '',
    onchange: async (v) => { state.env.active = v; paintUrl(); await put('/api/env', state.env); },
  }));
  $('#env').prepend(icon('env', 15));
  // workspace switcher button
  const wsBtn = h('button', { type: 'button', class: 'dd ws-dd', id: 'ws-btn', onclick: () => wsMenu(wsBtn) }, h('span', { class: 'dd-label' }, 'Workspace'), icon('chevron', 15));
  $('#ws-slot').replaceWith(wsBtn);
  $('#url').oninput = (e) => { state.cur.url = e.target.value; paintUrl(); };
  // keep the colored layer scrolled with the input
  for (const ev of ['keyup', 'click', 'focus', 'mouseup', 'scroll']) $('#url').addEventListener(ev, () => requestAnimationFrame(syncUrl));
  // pasting a curl command fills the whole request
  $('#url').addEventListener('paste', (e) => {
    const t = (e.clipboardData?.getData('text') || '').trim();
    if (isRequestText(t)) { e.preventDefault(); importCurl(t); }
  });
  // hide or show the sidebar, remembered
  const setSide = (off) => {
    document.body.classList.toggle('side-off', off);
    try { localStorage.setItem('lp.sideoff', off ? '1' : ''); } catch { /* storage blocked */ }
  };
  try { setSide(!!localStorage.getItem('lp.sideoff')); } catch { /* storage blocked */ }
  // hide button lives in the sidebar, show button appears in the top bar once it is hidden
  $('#side-close').onclick = () => setSide(true);
  $('#side-toggle').onclick = () => setSide(false);
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setSide(!document.body.classList.contains('side-off')); }
  });
  $('#send').onclick = send;
  // typing anywhere updates dirty marks on the tabs
  document.addEventListener('input', refreshTabs);
  $('#save').onclick = save;
  $('#curl').onclick = copyCurl;
  $('#stress').onclick = stressDialog;
  // only useful on a hosted litepost
  $('#local').hidden = isLocalUrl(location.href);
  $('#local').onclick = openLocal;
  // tutorial button, marked until the tour was seen once
  $('#tour').onclick = tour;
  try { $('#tour').classList.toggle('tour-new', !localStorage.getItem('lp.tour')); } catch { /* storage blocked */ }
  $('#new').onclick = () => open(null, newReq());
  $('#newfolder').onclick = () => newFolder();
  document.querySelectorAll('[data-side]').forEach((b) => (b.onclick = () => { if (b.dataset.side === 'hist') return showHistory(); if (state.histPage) { hideHistory(); activate(state.tab); } }));
  // search waits for a short pause in typing before redrawing the sidebar
  let qTimer;
  $('#q').oninput = (e) => { state.q = e.target.value; clearTimeout(qTimer); qTimer = setTimeout(renderSide, 120); };

  // toolbar icons and collapse all
  document.querySelectorAll('[data-i]').forEach((el) => (el.innerHTML = svg(el.dataset.i)));
  decorateAll(document);
  $('#collapse').onclick = () => { state.openDirs.clear(); renderSide(); };

  // import button and file picker
  $('#import').onclick = () => $('#file').click();
  $('#export').onclick = (e) => exportMenu();
  $('#file').onchange = async (e) => {
    await importFiles([...e.target.files]);
    e.target.value = '';
  };

  // env editor dialog
  $('#env-edit').onclick = openEnvEditor;
  // import button inside the env dialog reuses the same file input
  $('#env-import').onclick = () => $('#file').click();
  // same export popup as the sidebar
  $('#env-export').onclick = (e) => exportMenu();
  $('#env-cancel').onclick = $('#env-x').onclick = () => $('#env-dialog').close();
  $('#env-save').onclick = saveEnv;
  $('#env-show').onchange = drawEnv;
  $('#env-add-var').onclick = () => {
    envDraft.rows.push({ key: '', vals: envDraft.cols.map(() => '') });
    drawEnv();
    const last = [...document.querySelectorAll('#env-table .varname')].pop();
    last.focus();
    last.scrollIntoView({ block: 'nearest' });
  };
  $('#env-add-env').onclick = (e) => {
    if (!envDraft.cols.length) return addEnvCol(-1);
    popup(e.currentTarget, [
      { label: 'Blank environment', onpick: () => addEnvCol(-1) },
      { header: 'Copy from' }, ...envDraft.cols.map((_, i) => ({ label: colName(i), onpick: () => addEnvCol(i) })),
    ]);
  };

  // keyboard shortcuts
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); send(); }
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save(); }
  });
}

// splash screen that covers the page while the app loads
let bootBusy;
const hideBoot = () => {
  const el = document.getElementById('boot');
  if (!el) return;
  el.classList.add('out');
  setTimeout(() => el.remove(), 250);
};

// boot
(async () => {
  try {
    await boot();
  } finally {
    hideBoot();
    bootBusy?.done();
  }
})();

async function boot() {
  init();
  // tell the hosted tab that this app is running, signing in may still take a while
  if (handoffId()) window.opener.postMessage({ lp: 'hello', id: handoffId() }, '*');
  const info = await fetch('/api/session').then((r) => r.json());
  if (info.error) return tell(info.error, 'Cannot start');
  state.teams = info.teams;
  state.stress = info.stress;
  state.user = info.user;
  renderAccount();
  // a failed social login comes back as ?auth_error=
  const qs = new URLSearchParams(location.search);
  if (qs.get('auth_error')) {
    authError = qs.get('auth_error');
    history.replaceState(null, '', location.pathname);
  }
  if (info.teams && !info.user) {
    hideBoot();
    await authScreen();
    renderAccount();
    // keep a loading screen up while the workspace loads after signing in
    bootBusy = busy('Loading your workspace…');
  }
  try { state.ws = localStorage.getItem('lp.ws') || ''; } catch { /* storage blocked */ }
  // the session already listed the workspaces unless we just signed in
  await refreshWs(info.user ? info.workspaces : null);
  applyRole();
  renderRes();
  await loadTree(true);
  restoreTabs();
  receiveHandoff();
}
