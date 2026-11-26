// hoppscotch importer, converts exports into litepost files
const { clean } = require('./util');

// hoppscotch key/value rows to litepost rows
const kv = (arr) => (Array.isArray(arr) ? arr : []).map((x) => ({ on: x.active !== false, key: x.key || '', value: x.value || '' }));

// folder data can be a json string or an object
const parseData = (d) => {
  if (typeof d === 'string') {
    try {
      return JSON.parse(d) || {};
    } catch {
      return {};
    }
  }
  return d || {};
};

// map hoppscotch auth to litepost auth
function convertAuth(a, st) {
  a = a || {};
  const base = { type: 'none', token: '', user: '', pass: '', keyName: '', keyValue: '', addTo: 'HEADERS' };
  if (a.authActive === false) return base;
  switch (a.authType) {
    // missing auth means inherit in hoppscotch
    case undefined:
    case 'inherit': return { ...base, type: 'inherit' };
    case 'bearer': return { ...base, type: 'bearer', token: a.token || '' };
    case 'basic': return { ...base, type: 'basic', user: a.username || '', pass: a.password || '' };
    case 'api-key': return { ...base, type: 'apikey', keyName: a.key || '', keyValue: a.value || '', addTo: a.addTo || 'HEADERS' };
    case 'none': return base;
    default:
      // oauth2, digest, aws etc are not supported yet
      st.unsupportedAuth++;
      return base;
  }
}

// urlencoded bodies are stored as "key: value" lines, "#" prefix means disabled
function parseFormText(text) {
  return String(text || '')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      const off = l.startsWith('#');
      if (off) l = l.slice(1);
      const i = l.indexOf(':');
      return { on: !off, key: (i < 0 ? l : l.slice(0, i)).trim(), value: i < 0 ? '' : l.slice(i + 1).trim() };
    });
}

// map hoppscotch body to litepost body
function convertBody(b, st) {
  b = b || {};
  const out = { type: 'none', content: '', form: [], contentType: '' };
  const ct = b.contentType;
  if (!ct) return out;
  if (ct === 'multipart/form-data') {
    out.type = 'multipart';
    out.form = (Array.isArray(b.body) ? b.body : []).map((x) => {
      if (x.isFile) {
        st.fileFields++;
        return { on: x.active !== false, key: x.key || '', value: '', kind: 'file', fileName: '' };
      }
      return { on: x.active !== false, key: x.key || '', value: x.value || '' };
    });
    return out;
  }
  if (ct === 'application/x-www-form-urlencoded') {
    out.type = 'form';
    out.form = parseFormText(b.body);
    return out;
  }
  out.type = /json/i.test(ct) ? 'json' : 'text';
  out.content = typeof b.body === 'string' ? b.body : '';
  if (out.type === 'text') out.contentType = ct;
  return out;
}

// convert hoppscotch collections (nested folders) into request and folder records
function importCollections(list) {
  const summary = { kind: 'collections', folders: 0, requests: 0, unsupportedAuth: 0, fileFields: 0 };
  const requests = [];
  const folders = [];
  const used = new Set();

  // unique (case-insensitive) name inside a folder
  const uniq = (dir, kind, name) => {
    const base = clean(name) || 'untitled';
    let n = base;
    let i = 2;
    while (used.has(`${dir}|${kind}|${n.toLowerCase()}`)) n = `${base} (${i++})`;
    used.add(`${dir}|${kind}|${n.toLowerCase()}`);
    return n;
  };

  // one request record
  const addRequest = (r, dir) => {
    const name = uniq(dir, 'f', r.name);
    requests.push({
      path: dir ? dir + '/' + name : name,
      data: {
        name: r.name || name,
        method: String(r.method || 'GET').toUpperCase(),
        url: r.endpoint || '',
        params: kv(r.params),
        headers: kv(r.headers),
        body: convertBody(r.body, summary),
        auth: convertAuth(r.auth, summary),
        description: r.description || '',
      },
    });
    summary.requests++;
  };

  // walk a folder node recursively
  const visit = (node, dir) => {
    // folder level auth and headers, inherited by requests inside (null clears stale settings)
    const meta = parseData(node.data);
    const auth = convertAuth(meta.auth, summary);
    const headers = kv(meta.headers);
    folders.push({ path: dir, meta: auth.type !== 'inherit' || headers.length ? { auth, headers } : null });
    for (const r of node.requests || []) addRequest(r, dir);
    for (const f of node.folders || []) {
      summary.folders++;
      visit(f, dir + '/' + uniq(dir, 'd', f.name));
    }
  };

  for (const root of list) {
    summary.folders++;
    visit(root, uniq('', 'd', root.name));
  }
  return { summary, requests, folders };
}

// convert hoppscotch environments into name -> variables maps
function importEnvs(list) {
  const envs = {};
  let vars = 0;
  for (const env of list) {
    const map = {};
    for (const v of env.variables || []) {
      if (!v.key) continue;
      // local current value wins over the shared initial value
      map[v.key] = v.currentValue || v.initialValue || '';
      vars++;
    }
    envs[env.name || 'imported'] = map;
  }
  return { summary: { kind: 'environments', envs: list.length, vars }, envs };
}

// ---------- shared pieces for postman and insomnia ----------

const blankBody = () => ({ type: 'none', content: '', form: [], contentType: '' });
const blankAuth = (type = 'none') => ({ type, token: '', user: '', pass: '', keyName: '', keyValue: '', addTo: 'HEADERS' });

// collects folders and requests with unique names, same output shape as the hoppscotch importer
function collector() {
  const summary = { kind: 'collections', folders: 0, requests: 0, unsupportedAuth: 0, fileFields: 0 };
  const requests = [];
  const folders = [];
  const used = new Set();
  const uniq = (dir, kind, name) => {
    const base = clean(name) || 'untitled';
    let n = base;
    let i = 2;
    while (used.has(`${dir}|${kind}|${n.toLowerCase()}`)) n = `${base} (${i++})`;
    used.add(`${dir}|${kind}|${n.toLowerCase()}`);
    return n;
  };
  const addReq = (dir, r) => {
    const name = uniq(dir, 'f', r.name);
    requests.push({
      path: dir ? dir + '/' + name : name,
      data: {
        name: r.name || name, method: String(r.method || 'GET').toUpperCase(), url: r.url || '',
        params: r.params || [], headers: r.headers || [], body: r.body || blankBody(), auth: r.auth || blankAuth('inherit'), description: r.description || '',
      },
    });
    summary.requests++;
  };
  // meta null clears stale folder settings from an earlier import
  const addFolder = (dir, meta) => folders.push({ path: dir, meta });
  return { summary, requests, folders, uniq, addReq, addFolder };
}

// key/value text from a url query string, decoded because litepost encodes values when sending
const dec = (s) => {
  try {
    return decodeURIComponent(String(s).replace(/\+/g, ' '));
  } catch {
    return String(s);
  }
};
function splitQuery(raw) {
  const s = String(raw || '');
  const q = s.indexOf('?');
  if (q < 0) return { url: s, params: [] };
  const params = s.slice(q + 1).split('&').filter(Boolean).map((p) => {
    const e = p.indexOf('=');
    return { on: true, key: dec(e < 0 ? p : p.slice(0, e)), value: e < 0 ? '' : dec(p.slice(e + 1)) };
  });
  return { url: s.slice(0, q), params };
}

// merge variables of environments into the envs map, returns the variable count
function putEnv(envs, name, map) {
  let n = name || 'imported';
  let i = 2;
  while (n in envs) n = `${name} (${i++})`;
  envs[n] = map;
  return Object.keys(map).length;
}

// ---------- postman ----------

// postman auth is a list of {key,value} (v2.1) or a plain object (v2.0)
function pmAuth(a, st) {
  if (!a || !a.type) return blankAuth('inherit');
  const val = (k) => {
    const src = a[a.type];
    const v = Array.isArray(src) ? src.find((x) => x.key === k)?.value : src?.[k];
    return v == null ? '' : String(v);
  };
  switch (a.type) {
    case 'noauth': return blankAuth('none');
    case 'bearer': return { ...blankAuth('bearer'), token: val('token') };
    case 'basic': return { ...blankAuth('basic'), user: val('username'), pass: val('password') };
    case 'apikey': return { ...blankAuth('apikey'), keyName: val('key'), keyValue: val('value'), addTo: val('in') === 'query' ? 'QUERY_PARAMS' : 'HEADERS' };
    default:
      // oauth2, digest, hawk, aws and others are not supported yet
      st.unsupportedAuth++;
      return blankAuth('none');
  }
}

// postman body to litepost body
function pmBody(b, headers, st) {
  if (!b || !b.mode) return blankBody();
  const rowsOf = (arr, file) =>
    (Array.isArray(arr) ? arr : []).map((x) => {
      if (x.type === 'file') {
        st.fileFields++;
        const src = Array.isArray(x.src) ? x.src[0] : x.src;
        return { on: x.disabled !== true, key: x.key || '', value: '', kind: 'file', fileName: String(src || '').split(/[\\/]/).pop() };
      }
      return { on: x.disabled !== true, key: x.key || '', value: x.value == null ? '' : String(x.value) };
    });
  const out = blankBody();
  if (b.mode === 'urlencoded') return { ...out, type: 'form', form: rowsOf(b.urlencoded) };
  if (b.mode === 'formdata') return { ...out, type: 'multipart', form: rowsOf(b.formdata) };
  if (b.mode === 'graphql') {
    let vars = {};
    try {
      vars = JSON.parse(b.graphql?.variables || '{}');
    } catch {
      // keep empty variables when the text is not valid json
    }
    return { ...out, type: 'json', content: JSON.stringify({ query: b.graphql?.query || '', variables: vars }, null, 2) };
  }
  if (b.mode === 'raw') {
    const lang = b.options?.raw?.language;
    const ct = (headers.find((h) => /^content-type$/i.test(h.key)) || {}).value || '';
    if (lang === 'json' || /json/i.test(ct)) return { ...out, type: 'json', content: b.raw || '' };
    const types = { xml: 'application/xml', html: 'text/html', javascript: 'application/javascript' };
    return { ...out, type: 'text', content: b.raw || '', contentType: types[lang] || '' };
  }
  // binary file bodies cannot be exported
  st.fileFields++;
  return out;
}

// convert one postman collection (v2.0 / v2.1)
function importPostmanCollection(col) {
  const c = collector();
  const envs = {};
  let vars = 0;
  const walk = (items, dir) => {
    for (const it of items || []) {
      if (Array.isArray(it.item)) {
        c.summary.folders++;
        const d = dir + '/' + c.uniq(dir, 'd', it.name);
        const auth = it.auth ? pmAuth(it.auth, c.summary) : blankAuth('inherit');
        c.addFolder(d, auth.type !== 'inherit' ? { auth, headers: [] } : null);
        walk(it.item, d);
        continue;
      }
      // a request can also be just a url string
      const r = typeof it.request === 'string' ? { method: 'GET', url: it.request } : it.request || {};
      const rawUrl = typeof r.url === 'string' ? r.url : r.url?.raw || '';
      const split = splitQuery(rawUrl);
      // structured query rows keep disabled state, otherwise use what the raw url carried
      const params = Array.isArray(r.url?.query)
        ? r.url.query.filter((q) => q.key != null).map((q) => ({ on: q.disabled !== true, key: dec(q.key), value: dec(q.value ?? '') }))
        : split.params;
      const headers = (Array.isArray(r.header) ? r.header : []).map((h) => ({ on: h.disabled !== true, key: h.key || '', value: h.value == null ? '' : String(h.value) }));
      c.addReq(dir, {
        name: it.name, method: r.method, url: split.url, params, headers,
        body: pmBody(r.body, headers, c.summary), auth: pmAuth(r.auth, c.summary),
        description: typeof r.description === 'string' ? r.description : r.description?.content || '',
      });
    }
  };
  const root = c.uniq('', 'd', col.info?.name || 'Postman collection');
  c.summary.folders++;
  const ra = col.auth ? pmAuth(col.auth, c.summary) : blankAuth('inherit');
  c.addFolder(root, ra.type !== 'inherit' ? { auth: ra, headers: [] } : null);
  walk(col.item, root);

  // collection variables become an environment named after the collection
  const map = {};
  for (const v of col.variable || []) if (v.key && v.disabled !== true) map[v.key] = v.value == null ? '' : String(v.value);
  if (Object.keys(map).length) vars += putEnv(envs, root, map);
  const out = { summary: c.summary, requests: c.requests, folders: c.folders };
  if (vars) {
    out.envs = envs;
    out.summary.envs = Object.keys(envs).length;
    out.summary.vars = vars;
  }
  return out;
}

// postman environment or globals export
function importPostmanEnv(e) {
  const map = {};
  for (const v of e.values || []) if (v.key && v.enabled !== false) map[v.key] = v.value == null ? '' : String(v.value);
  const envs = {};
  const vars = putEnv(envs, e.name || (e._postman_variable_scope === 'globals' ? 'Globals' : 'imported'), map);
  return { summary: { kind: 'environments', envs: 1, vars }, envs };
}

// ---------- insomnia (v4 json export) ----------

// insomnia references variables as {{ _.name }}
const inso = (s) => String(s ?? '').replace(/\{\{\s*_\.([\w.-]+)\s*\}\}/g, '{{$1}}');

// nested environment data becomes dotted names, matching the {{a.b}} references
function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? prefix + '.' + k : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = inso(typeof v === 'string' ? v : JSON.stringify(v ?? ''));
  }
  return out;
}

function importInsomnia(data) {
  const res = data.resources || [];
  const byParent = {};
  for (const r of res) (byParent[r.parentId] ||= []).push(r);
  const sorted = (arr) => [...(arr || [])].sort((a, b) => (a.metaSortKey || 0) - (b.metaSortKey || 0));
  const c = collector();
  const envs = {};
  let vars = 0;

  // insomnia auth to litepost auth
  const auth = (a) => {
    if (!a || !a.type || a.type === 'none') return blankAuth('none');
    if (a.disabled) return blankAuth('none');
    if (a.type === 'bearer') return { ...blankAuth('bearer'), token: inso(a.token) };
    if (a.type === 'basic') return { ...blankAuth('basic'), user: inso(a.username), pass: inso(a.password) };
    if (a.type === 'apikey') return { ...blankAuth('apikey'), keyName: inso(a.key), keyValue: inso(a.value), addTo: a.addTo === 'queryParams' ? 'QUERY_PARAMS' : 'HEADERS' };
    c.summary.unsupportedAuth++;
    return blankAuth('none');
  };
  const rows = (arr) => (Array.isArray(arr) ? arr : []).map((x) => ({ on: x.disabled !== true, key: inso(x.name), value: inso(x.value) }));

  // insomnia body to litepost body
  const body = (b) => {
    if (!b || (!b.mimeType && !b.text && !b.params)) return blankBody();
    const mt = b.mimeType || '';
    if (mt === 'application/x-www-form-urlencoded') return { ...blankBody(), type: 'form', form: rows(b.params) };
    if (mt === 'multipart/form-data') {
      const f = (b.params || []).map((x) => {
        if (x.type === 'file') {
          c.summary.fileFields++;
          return { on: x.disabled !== true, key: inso(x.name), value: '', kind: 'file', fileName: String(x.fileName || '').split(/[\\/]/).pop() };
        }
        return { on: x.disabled !== true, key: inso(x.name), value: inso(x.value) };
      });
      return { ...blankBody(), type: 'multipart', form: f };
    }
    if (!b.text) return blankBody();
    if (/json|graphql/i.test(mt)) return { ...blankBody(), type: 'json', content: inso(b.text) };
    return { ...blankBody(), type: 'text', content: inso(b.text), contentType: mt };
  };

  // one request, query parameters are separate rows
  const addRequest = (r, dir) => {
    const split = splitQuery(inso(r.url));
    const params = rows(r.parameters);
    c.addReq(dir, {
      name: r.name, method: r.method, url: split.url, params: params.length ? params : split.params,
      headers: rows(r.headers), body: body(r.body), auth: auth(r.authentication), description: r.description || '',
    });
  };

  // walk children of a workspace or folder
  const walk = (parentId, dir) => {
    for (const r of sorted(byParent[parentId])) {
      if (r._type === 'request') addRequest(r, dir);
      if (r._type === 'request_group') {
        c.summary.folders++;
        const d = dir + '/' + c.uniq(dir, 'd', r.name);
        const a = r.authentication ? auth(r.authentication) : blankAuth('none');
        const headers = rows(r.headers);
        c.addFolder(d, a.type !== 'none' || headers.length ? { auth: a.type === 'none' ? blankAuth('inherit') : a, headers } : null);
        walk(r._id, d);
      }
    }
  };

  const spaces = res.filter((r) => r._type === 'workspace' || r._type === 'collection');
  for (const w of spaces) {
    c.summary.folders++;
    const root = c.uniq('', 'd', w.name || 'Insomnia');
    c.addFolder(root, null);
    walk(w._id, root);

    // base environment holds shared values, sub environments overlay it
    const base = sorted(byParent[w._id]).find((r) => r._type === 'environment');
    if (base) {
      const subs = sorted(byParent[base._id]).filter((r) => r._type === 'environment');
      const baseMap = flatten(base.data);
      if (!subs.length && Object.keys(baseMap).length) vars += putEnv(envs, base.name && base.name !== 'Base Environment' ? base.name : root, baseMap);
      for (const s of subs) vars += putEnv(envs, s.name || 'imported', { ...baseMap, ...flatten(s.data) });
    }
  }
  // requests whose workspace is missing from the export
  const known = new Set(res.filter((r) => ['workspace', 'collection', 'request_group'].includes(r._type)).map((r) => r._id));
  const orphans = res.filter((r) => r._type === 'request' && !known.has(r.parentId));
  if (orphans.length) {
    c.addFolder('Imported', null);
    for (const r of orphans) addRequest(r, 'Imported');
  }
  const out = { summary: c.summary, requests: c.requests, folders: c.folders };
  if (vars) {
    out.envs = envs;
    out.summary.envs = Object.keys(envs).length;
    out.summary.vars = vars;
  }
  return out;
}

// detect the export type and convert it, the caller stores the result
// litepost's own export (backup) format
function importLitepost(d) {
  const requests = (d.collections || []).filter((r) => r && r.path && r.data).map((r) => ({ path: r.path, data: r.data }));
  const folders = Object.entries(d.folders || {}).map(([path, meta]) => ({ path, meta }));
  const envs = {};
  let vars = 0;
  for (const [n, m] of Object.entries(d.environments || {})) {
    envs[n] = Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k, v == null ? '' : String(v)]));
    vars += Object.keys(envs[n]).length;
  }
  const names = Object.keys(envs).length;
  // environments only file
  if (!requests.length && !folders.length) return { summary: { kind: 'environments', envs: names, vars }, envs };
  const summary = { kind: 'collections', folders: folders.length, requests: requests.length, unsupportedAuth: 0, fileFields: 0 };
  const out = { summary, requests, folders };
  if (names) {
    out.envs = envs;
    summary.envs = names;
    summary.vars = vars;
  }
  return out;
}

function importRaw(data) {
  // single object formats first: insomnia, postman collection, postman environment
  if (data && !Array.isArray(data) && typeof data === 'object') {
    if (data.litepost === 1) return importLitepost(data);
    if (data._type === 'export' && Array.isArray(data.resources)) return importInsomnia(data);
    if (data.info && Array.isArray(data.item)) return importPostmanCollection(data);
    if (Array.isArray(data.values) && !Array.isArray(data.variables)) return importPostmanEnv(data);
  }
  const list = Array.isArray(data) ? data : [data];
  if (!list.length || list.some((x) => !x || typeof x !== 'object')) return { error: 'empty or unknown file' };
  if (list.every((x) => Array.isArray(x.variables))) return importEnvs(list);
  if (list.every((x) => Array.isArray(x.folders) || Array.isArray(x.requests))) return importCollections(list);
  return { error: 'unknown format. Supported: Hoppscotch, Postman (collection v2 and environment) and Insomnia v4 JSON exports' };
}

// Hoppscotch style <<var>> becomes {{var}} so requests match Postman and everything else
const VAR_RE = /<<\s*([\w.-]+)\s*>>/g;
const toBraces = (v) => JSON.parse(JSON.stringify(v).replace(VAR_RE, '{{$1}}'));
function importData(data) {
  const r = importRaw(data);
  if (r.requests) r.requests = toBraces(r.requests);
  if (r.folders) r.folders = toBraces(r.folders);
  return r;
}

module.exports = { clean, importData };
