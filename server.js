// tiny api client server, zero dependencies
const http = require('http');
const fs = require('fs');
const path = require('path');

// config and paths
const PORT = process.env.PORT || 4321;
const PUBLIC = path.join(__dirname, 'public');
const WS = path.resolve(process.env.WORKSPACE || path.join(__dirname, 'workspace'));
const COL = path.join(WS, 'collections');
const ENV_FILE = path.join(WS, 'environments.json');
const HIST_FILE = path.join(WS, '.history.json');
const MAX_BODY = 5 * 1024 * 1024;

// make sure workspace exists with a starter env file
fs.mkdirSync(COL, { recursive: true });
if (!fs.existsSync(ENV_FILE)) {
  fs.writeFileSync(ENV_FILE, JSON.stringify({ active: '', envs: {} }, null, 2));
}

const { clean, importData } = require('./importers');

// convert a client path like "folder/name" into a safe file path inside collections
function safeFile(rel) {
  const parts = String(rel || '').replace(/\.json$/i, '').split('/').map(clean).filter(Boolean);
  if (!parts.length || parts[parts.length - 1] === '_folder') throw new Error('invalid path');
  return path.join(COL, ...parts) + '.json';
}

// list every saved request recursively
function walk(dir, base = '') {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out = out.concat(walk(path.join(dir, e.name), rel));
    else if (e.name.endsWith('.json') && e.name !== '_folder.json') {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, e.name), 'utf8'));
        out.push({ path: rel.replace(/\.json$/, ''), data });
      } catch {
        // skip files that are not valid json
      }
    }
  }
  return out;
}

// collect folder level settings (auth and headers) keyed by folder path
function walkFolders(dir, base = '', out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const rel = base ? base + '/' + e.name : e.name;
    const meta = readJson(path.join(dir, e.name, '_folder.json'), null);
    if (meta) out[rel] = meta;
    walkFolders(path.join(dir, e.name), rel, out);
  }
  return out;
}

// read json helper with fallback
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

// perform the outgoing http request
async function doSend(r) {
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), (r.timeout || 30) * 1000);
  try {
    const init = { method: r.method, headers: r.headers || {}, signal: ctl.signal, redirect: 'follow' };
    if (!['GET', 'HEAD'].includes(r.method)) {
      if (r.multipart) {
        // multipart: let fetch set the boundary itself
        const fd = new FormData();
        r.multipart.forEach((f) => fd.append(f.key, f.value));
        init.body = fd;
        for (const k of Object.keys(init.headers)) if (k.toLowerCase() === 'content-type') delete init.headers[k];
      } else if (r.body) {
        init.body = r.body;
      }
    }
    const res = await fetch(r.url, init);
    const buf = Buffer.from(await res.arrayBuffer());
    const truncated = buf.length > MAX_BODY;
    return {
      status: res.status,
      statusText: res.statusText,
      time: Date.now() - started,
      size: buf.length,
      headers: [...res.headers.entries()],
      body: buf.subarray(0, MAX_BODY).toString('utf8'),
      truncated,
    };
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'request timed out' : e.cause?.message || e.message;
    return { error: msg, time: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

// keep the last requests with their full response in a local history file
const HIST_MAX = 100;
const HIST_BODY_MAX = 100 * 1024;
function pushHistory(r, res) {
  const hist = readJson(HIST_FILE, []);
  const body = res.body || '';
  hist.unshift({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    at: Date.now(),
    // what was actually sent (variables resolved)
    req: { method: r.method, url: r.url, headers: r.headers || {}, body: r.body, multipart: r.multipart },
    // editor state with <<variables>> so the request can be reopened
    draft: r.draft,
    // response, body capped so the file stays small
    res: { ...res, body: body.slice(0, HIST_BODY_MAX), truncated: !!res.truncated || body.length > HIST_BODY_MAX },
  });
  fs.writeFileSync(HIST_FILE, JSON.stringify(hist.slice(0, HIST_MAX)));
}

// short row used by the history list
const histSummary = (e) => ({
  id: e.id, at: e.at, method: e.req.method, url: e.req.url,
  status: e.res.status || 0, statusText: e.res.statusText || '', time: e.res.time, size: e.res.size || 0, error: e.res.error || '',
});

// read request body as parsed json
const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {});
      } catch (e) {
        reject(e);
      }
    });
  });

const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

// api routes
async function api(req, res, url) {
  const { pathname } = url;
  if (pathname === '/api/tree' && req.method === 'GET') return json(res, 200, walk(COL));
  if (pathname === '/api/request' && req.method === 'PUT') {
    const { path: p, data } = await readBody(req);
    const file = safeFile(p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
    return json(res, 200, { ok: true, path: path.relative(COL, file).replace(/\.json$/, '') });
  }
  if (pathname === '/api/request' && req.method === 'DELETE') {
    fs.rmSync(safeFile(url.searchParams.get('path')), { force: true });
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/folders' && req.method === 'GET') return json(res, 200, walkFolders(COL));
  if (pathname === '/api/import' && req.method === 'POST') {
    return json(res, 200, importData(await readBody(req), { COL, ENV_FILE }));
  }
  if (pathname === '/api/env' && req.method === 'GET') return json(res, 200, readJson(ENV_FILE, { active: '', envs: {} }));
  if (pathname === '/api/env' && req.method === 'PUT') {
    fs.writeFileSync(ENV_FILE, JSON.stringify(await readBody(req), null, 2));
    return json(res, 200, { ok: true });
  }
  // history: list, one entry, delete one or all (old format entries without id are ignored)
  if (pathname === '/api/history' && req.method === 'GET') {
    return json(res, 200, readJson(HIST_FILE, []).filter((e) => e.id && e.req && e.res).map(histSummary));
  }
  if (pathname.startsWith('/api/history/') && req.method === 'GET') {
    const entry = readJson(HIST_FILE, []).find((e) => e.id === decodeURIComponent(pathname.slice(13)));
    return entry ? json(res, 200, entry) : json(res, 404, { error: 'not found' });
  }
  if (pathname === '/api/history' && req.method === 'DELETE') {
    const id = url.searchParams.get('id');
    fs.writeFileSync(HIST_FILE, JSON.stringify(id ? readJson(HIST_FILE, []).filter((e) => e.id !== id) : []));
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/send' && req.method === 'POST') {
    const r = await readBody(req);
    const out = await doSend(r);
    pushHistory(r, out);
    return json(res, 200, out);
  }
  json(res, 404, { error: 'not found' });
}

// static file serving
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
function serveStatic(res, pathname) {
  const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
  // block path traversal
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': (TYPES[path.extname(file)] || 'text/plain') + '; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
}

// create server, bound to localhost only
http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else serveStatic(res, url.pathname);
    } catch (e) {
      json(res, 400, { error: e.message });
    }
  })
  .listen(PORT, '127.0.0.1', () => console.log(`litepost running at http://localhost:${PORT}\nworkspace: ${WS}`));
