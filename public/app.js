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
const api = async (url, opt) => (await fetch(url, opt)).json();
const put = (url, body) => api(url, { method: 'PUT', body: JSON.stringify(body) });

// app state
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const newReq = () => ({
  name: 'New request', method: 'GET', url: '', params: [], headers: [],
  body: { type: 'none', content: '', form: [], contentType: '' },
  auth: { type: 'inherit', token: '', user: '', pass: '', keyName: '', keyValue: '', addTo: 'HEADERS' },
});
const state = {
  items: [], folders: {}, env: { active: '', envs: {} }, cur: newReq(), curPath: null, histId: null,
  reqTab: 'params', resTab: 'body', res: null, side: 'col', q: '', openDirs: new Set(),
};

// ---------- icons ----------

// svg icon paths (static strings, never user input)
const ICONS = {
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderOpen: '<path d="M3 8V6a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1"/><path d="M3.5 19.5 6 10h15.5L19 18.5a1.5 1.5 0 0 1-1.4 1H4.6a1 1 0 0 1-1.1-1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  collapse: '<path d="m7 11 5-5 5 5M7 18l5-5 5 5"/>',
  import: '<path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  kebab: '<circle cx="12" cy="5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="19" r="1.3"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  fill: '<path d="M4 12h11m0 0-4-4m4 4-4 4M20 5v14"/>',
};
const svg = (n, size = 17) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`;
const icon = (n, size) => h('span', { class: 'ico', innerHTML: svg(n, size) });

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

// generic modal, resolves with the value of the clicked button
function modal({ title, content, buttons, onOpen }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'modal' });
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
async function askText(title, { value = '', placeholder = '', ok = 'OK' } = {}) {
  const input = h('input', { class: 'modal-input', value, placeholder, spellcheck: false });
  const r = await modal({
    title, content: input,
    buttons: [{ label: 'Cancel', value: null, cancel: true }, { label: ok, value: '\0ok', cls: 'primary' }],
    onOpen: (d, done) => {
      input.focus();
      input.select();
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
      h('button', { class: 'x', title: 'remove', onclick: () => { arr.splice(arr.indexOf(row), 1); draw(); } }, '×'));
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
const typeSelect = (obj, options) =>
  h('div', { class: 'field' }, h('label', { style: 'width:70px' }, 'Type'),
    dropdown({ options, value: obj.type, onchange: (v) => { obj.type = v; renderReq(); } }));

// render request editor tabs
function renderReq() {
  const r = state.cur;
  $('#method').set(r.method);
  $('#url').value = r.url;
  const tabs = ['params', 'headers', 'body', 'auth'];
  $('#req-tabs').replaceChildren(...tabs.map((t) =>
    h('button', { class: t === state.reqTab ? 'on' : '', onclick: () => { state.reqTab = t; renderReq(); } }, t[0].toUpperCase() + t.slice(1))));
  const body = $('#req-body');
  body.replaceChildren();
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
      body.append(h('textarea', { class: 'body', spellcheck: false, value: r.body.content, oninput: (e) => (r.body.content = e.target.value) }));
    }
    if (r.body.type === 'form' || r.body.type === 'multipart') body.append(kvEditor(r.body.form));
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
    if (!has('content-type')) setH('Content-Type', r.body.contentType || (r.body.type === 'json' ? 'application/json' : 'text/plain'));
  }
  if (r.body.type === 'form') {
    body = rows.map((x) => encodeURIComponent(x.key) + '=' + encodeURIComponent(x.value)).join('&');
    if (!has('content-type')) setH('Content-Type', 'application/x-www-form-urlencoded');
  }
  if (r.body.type === 'multipart') multipart = rows;

  // variables that no environment value could fill
  const missing = [...new Set(unresolved(url + JSON.stringify(headers)))];
  return { method: r.method, url, headers, body, multipart, missing };
}

// ---------- send and response ----------

// send request and show response
async function send() {
  const out = build();
  if (!out.url) return;
  if (out.missing.length) {
    state.res = { error: `Unresolved variables: ${out.missing.join(', ')}. Pick an environment (top right) or define them.`, time: 0 };
    return renderRes();
  }
  // an empty variable in the host part leaves a url without host
  if (/^https?:\/\/(\/|$)/i.test(out.url)) {
    state.res = { error: `URL has no host (${out.url}). A variable used in the url is probably empty in the active environment "${state.env.active || 'none'}". Open Manage envs and fill it in.`, time: 0 };
    return renderRes();
  }
  $('#send').disabled = true;
  $('#send').textContent = 'Sending…';
  // draft lets the server keep the editor state in history
  const { missing, ...sent } = out;
  const res = await api('/api/send', { method: 'POST', body: JSON.stringify({ ...sent, draft: state.cur }) });
  state.histId = null;
  state.res = { ...res, req: sent };
  $('#send').disabled = false;
  $('#send').textContent = 'Send';
  renderRes();
  if (state.side === 'hist') renderSide();
}

// human readable size
const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B');

// the request as it was sent, shown in the response panel
function reqText(q) {
  let t = `${q.method} ${q.url}\n\n` + Object.entries(q.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  if (q.multipart) t += '\n\n[multipart/form-data]\n' + q.multipart.map((f) => `${f.key} = ${f.value}`).join('\n');
  else if (q.body) t += '\n\n' + q.body;
  return t;
}

// render response panel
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
  if (!res) return body.append(h('div', { class: 'empty' }, 'Hit Send to get a response'));
  if (res.error) meta.append(h('span', { class: 'pill s0' }, 'Error'), h('span', {}, res.time + ' ms'));
  else {
    meta.append(h('span', { class: 'pill s' + String(res.status)[0] }, `${res.status} ${res.statusText}`),
      h('span', {}, res.time + ' ms'), h('span', {}, fmtSize(res.size)),
      h('button', { onclick: () => navigator.clipboard.writeText(res.body).then(() => toast('Body copied')) }, 'Copy body'));
  }
  if (res.at) meta.append(h('span', { class: 'chip', title: new Date(res.at).toLocaleString() }, 'From history · ' + ago(res.at)));
  if (state.resTab === 'request') return body.append(h('pre', {}, reqText(res.req)));
  if (res.error) return body.append(h('pre', {}, res.error));
  if (state.resTab === 'headers') {
    return body.append(h('table', {}, res.headers.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))));
  }
  // pretty print json when possible
  let text = res.body;
  try { text = JSON.stringify(JSON.parse(res.body), null, 2); } catch { /* keep raw text */ }
  body.append(h('pre', {}, text + (res.truncated ? '\n\n… truncated' : '')));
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
  (o.multipart || []).forEach((f) => (cmd += ` \\\n  -F ${q(f.key + '=' + f.value)}`));
  navigator.clipboard.writeText(cmd).then(() => toast('cURL copied'));
}

// ---------- open, save, delete ----------

// load a request into the editor, filling any missing fields from defaults
function open(path, data, histId = null) {
  const base = newReq();
  const cur = { ...base, ...structuredClone(data) };
  cur.body = { ...base.body, ...cur.body };
  cur.auth = { ...base.auth, ...cur.auth };
  state.cur = cur;
  state.curPath = path;
  state.histId = histId;
  state.res = null;
  // expand all parent folders so the request is visible in the tree
  const parts = (path || '').split('/');
  parts.pop();
  parts.forEach((_, i) => state.openDirs.add(parts.slice(0, i + 1).join('/')));
  renderReq();
  renderRes();
  renderSide();
}

// save current request to the workspace folder
async function save() {
  let p = state.curPath;
  if (!p) {
    p = await askText('Save request', { value: state.cur.name === 'New request' ? 'general/' : 'general/' + state.cur.name, placeholder: 'folder/name', ok: 'Save' });
    if (!p || !p.trim()) return;
  }
  state.cur.name = p.split('/').pop();
  const r = await put('/api/request', { path: p, data: state.cur });
  state.curPath = r.path;
  await loadTree();
  toast('Saved ' + r.path);
}

// delete a saved request after confirmation
async function delReq(it) {
  if (!(await ask(`Delete "${it.path}"? This cannot be undone.`, { title: 'Delete request', ok: 'Delete', danger: true }))) return;
  await api('/api/request?path=' + encodeURIComponent(it.path), { method: 'DELETE' });
  if (state.curPath === it.path) state.curPath = null;
  loadTree();
}

// load collections tree and folder settings
async function loadTree() {
  [state.items, state.folders] = await Promise.all([api('/api/tree'), api('/api/folders')]);
  renderSide();
  renderReq();
}

// ---------- sidebar ----------

// one clickable request row in the sidebar
const reqRow = (it, showPath) =>
  h('div', { class: 'item' + (it.path === state.curPath ? ' on' : ''), title: it.data.url, onclick: () => open(it.path, it.data) },
    h('span', { class: 'm ' + it.data.method }, it.data.method),
    h('span', { class: 'name' }, it.data.name || it.path.split('/').pop(),
      showPath ? h('div', { class: 'path' }, it.path.split('/').slice(0, -1).join(' / ')) : null),
    h('button', {
      class: 'kebab', title: 'more',
      onclick: (e) => { e.stopPropagation(); menu(e.currentTarget, [['Delete', () => delReq(it), true]]); },
    }, icon('kebab')));

// group flat paths into a nested tree
function buildTree(items) {
  const root = { dirs: {}, reqs: [] };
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
    return h('div', {},
      h('div', { class: 'frow', onclick: () => { isOpen ? state.openDirs.delete(p) : state.openDirs.add(p); renderSide(); } },
        icon(isOpen ? 'folderOpen' : 'folder'), h('span', { class: 'name' }, name)),
      isOpen ? h('div', { class: 'indent' }, renderNode(n.dirs[name], p)) : null);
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

// history tab: grouped by day, newest first
async function renderHistory(box) {
  const list = await api('/api/history');
  if (state.side !== 'hist') return;
  box.replaceChildren();
  if (!list.length) return box.append(h('div', { class: 'empty' }, 'No history yet.\nSend a request to see it here.'));
  box.append(h('div', { class: 'hbar' }, h('span', { class: 'grow' }, `${list.length} requests`),
    h('button', {
      onclick: async () => {
        if (!(await ask('Delete all history? This cannot be undone.', { title: 'Clear history', ok: 'Clear all', danger: true }))) return;
        await api('/api/history', { method: 'DELETE' });
        state.histId = null;
        renderSide();
      },
    }, 'Clear all')));
  let lastDay = '';
  for (const x of list) {
    const day = dayLabel(x.at);
    if (day !== lastDay) { box.append(h('div', { class: 'hday' }, day)); lastDay = day; }
    const sc = x.error ? 'ERR' : x.status;
    box.append(h('div', { class: 'hrow' + (state.histId === x.id ? ' on' : ''), title: x.url, onclick: () => openHistory(x.id) },
      h('div', { class: 'hl1' },
        h('span', { class: 'm ' + x.method }, x.method),
        h('span', { class: 'name' }, x.url.replace(/^https?:\/\//, '')),
        h('button', {
          class: 'kebab', title: 'more',
          onclick: (e) => {
            e.stopPropagation();
            menu(e.currentTarget, [['Delete', async () => { await api('/api/history?id=' + x.id, { method: 'DELETE' }); renderSide(); }, true]]);
          },
        }, icon('kebab'))),
      h('div', { class: 'hl2' },
        h('span', { class: 'sc s' + (x.error ? 0 : String(x.status)[0]) }, sc),
        h('span', {}, x.time + ' ms'),
        x.error ? null : h('span', {}, fmtSize(x.size)),
        h('span', { class: 'grow' }),
        h('span', { title: new Date(x.at).toLocaleString() }, ago(x.at)))));
  }
}

// render sidebar (collections, search results or history)
async function renderSide() {
  document.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === state.side));
  $('#q').style.display = state.side === 'col' ? '' : 'none';
  $('.toolbar').style.display = state.side === 'col' ? '' : 'none';
  const box = $('#side-body');
  if (state.side === 'hist') return renderHistory(box);
  box.replaceChildren();
  if (!state.items.length) return box.append(h('div', { class: 'empty' }, 'No saved requests.\nSave one or use Import.'));
  // search mode shows a flat filtered list
  const q = state.q.trim().toLowerCase();
  if (q) {
    const hits = state.items.filter((it) => (it.path + ' ' + (it.data.name || '') + ' ' + (it.data.url || '')).toLowerCase().includes(q));
    if (!hits.length) return box.append(h('div', { class: 'empty' }, 'No match'));
    return box.append(...hits.slice(0, 200).map((it) => reqRow(it, true)),
      hits.length > 200 ? h('div', { class: 'empty' }, `${hits.length - 200} more, refine your search`) : null);
  }
  box.append(...renderNode(buildTree(state.items), ''));
}

// ---------- environments ----------

// refresh the env dropdown in the header
function renderEnv() {
  if (state.env.active && !(state.env.active in state.env.envs)) state.env.active = '';
  $('#env').setOptions([{ value: '', label: 'No environment' }, ...Object.keys(state.env.envs).map((k) => ({ value: k, label: k }))]);
  $('#env').set(state.env.active);
}

// env table editor: variables are rows, environments are columns
const SECRET_RE = /auth|token|secret|pass|key|sign|middleware/i;
const VAR_RE = /^[\w.-]+$/;
const envDraft = { cols: [], rows: [], active: -1 };
const colName = (i) => envDraft.cols[i] || 'unnamed';

// build the draft from saved envs and open the dialog
function openEnvEditor() {
  const names = Object.keys(state.env.envs);
  const keys = [];
  names.forEach((n) => Object.keys(state.env.envs[n]).forEach((k) => keys.includes(k) || keys.push(k)));
  envDraft.cols = names;
  envDraft.active = names.indexOf(state.env.active);
  envDraft.rows = keys.map((k) => ({ key: k, vals: names.map((n) => state.env.envs[n][k] ?? '') }));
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

// import hoppscotch export files chosen by the user
async function importFiles(files) {
  const msgs = [];
  for (const f of files) {
    try {
      const r = await api('/api/import', { method: 'POST', body: await f.text() });
      if (r.error) msgs.push(`${f.name}: ${r.error}`);
      else if (r.kind === 'environments') msgs.push(`${f.name}: ${r.envs} environments, ${r.vars} variables`);
      else {
        let m = `${f.name}: ${r.requests} requests in ${r.folders} folders`;
        if (r.unsupportedAuth) m += `\n  ⚠ ${r.unsupportedAuth} requests use an auth type not supported yet (set to none)`;
        if (r.fileFields) m += `\n  ⚠ ${r.fileFields} multipart file fields were skipped`;
        msgs.push(m);
      }
    } catch (e) {
      msgs.push(`${f.name}: failed (${e.message})`);
    }
  }
  state.env = await api('/api/env');
  renderEnv();
  await loadTree();
  await tell(msgs.join('\n'), 'Import done');
}

// ---------- wiring ----------

// wire up static controls
function init() {
  // custom dropdowns replace the placeholders in the markup
  $('#method-slot').replaceWith(dropdown({
    id: 'method', options: METHODS.map((m) => ({ value: m, label: m, cls: 'mt-' + m })), value: 'GET',
    onchange: (v) => (state.cur.method = v),
  }));
  $('#env-slot').replaceWith(dropdown({
    id: 'env', cls: 'env-dd', options: [{ value: '', label: 'No environment' }], value: '',
    onchange: async (v) => { state.env.active = v; await put('/api/env', state.env); },
  }));
  $('#url').oninput = (e) => (state.cur.url = e.target.value);
  $('#send').onclick = send;
  $('#save').onclick = save;
  $('#curl').onclick = copyCurl;
  $('#new').onclick = () => open(null, newReq());
  document.querySelectorAll('[data-side]').forEach((b) => (b.onclick = () => { state.side = b.dataset.side; renderSide(); }));
  $('#q').oninput = (e) => { state.q = e.target.value; renderSide(); };

  // toolbar icons and collapse all
  document.querySelectorAll('[data-i]').forEach((el) => (el.innerHTML = svg(el.dataset.i)));
  $('#collapse').onclick = () => { state.openDirs.clear(); renderSide(); };

  // import button and file picker
  $('#import').onclick = () => $('#file').click();
  $('#file').onchange = async (e) => {
    await importFiles([...e.target.files]);
    e.target.value = '';
  };

  // env editor dialog
  $('#env-edit').onclick = openEnvEditor;
  $('#env-cancel').onclick = () => $('#env-dialog').close();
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

// boot
(async () => {
  init();
  state.env = await api('/api/env');
  renderEnv();
  renderReq();
  renderRes();
  loadTree();
})();
