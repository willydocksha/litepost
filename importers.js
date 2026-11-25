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
      if (x.isFile) st.fileFields++;
      return { on: x.active !== false, key: x.key || '', value: x.isFile ? '' : x.value || '' };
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

// detect the export type and convert it, the caller stores the result
function importData(data) {
  const list = Array.isArray(data) ? data : [data];
  if (!list.length || list.some((x) => !x || typeof x !== 'object')) return { error: 'empty or unknown file' };
  if (list.every((x) => Array.isArray(x.variables))) return importEnvs(list);
  if (list.every((x) => Array.isArray(x.folders) || Array.isArray(x.requests))) return importCollections(list);
  return { error: 'unknown format, expected a hoppscotch collections or environments export' };
}

module.exports = { clean, importData };
