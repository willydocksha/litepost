// shared helpers for storage backends and the server

// strip characters that are unsafe in file names
const clean = (s) =>
  String(s ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 100)
    .trim();

// history limits
const HIST_MAX = 100;
const HIST_BODY_MAX = 100 * 1024;

// short row used by the history list
const histSummary = (e) => ({
  id: e.id,
  at: e.at,
  by: e.by || '',
  method: e.req.method,
  url: e.req.url,
  status: e.res.status || 0,
  statusText: e.res.statusText || '',
  time: e.res.time,
  size: e.res.size || 0,
  error: e.res.error || '',
});

// build a history entry from a sent request and its response
function histEntry(r, res, by) {
  const body = res.body || '';
  return {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    at: Date.now(),
    by,
    // what was actually sent (variables resolved)
    req: { method: r.method, url: r.url, headers: r.headers || {}, body: r.body, multipart: r.multipart?.map(({ file, ...f }) => (file ? { ...f, value: '@' + file.name } : f)) },
    // editor state with <<variables>> so the request can be reopened
    draft: r.draft,
    // response, body capped so storage stays small
    res: { ...res, body: body.slice(0, HIST_BODY_MAX), truncated: !!res.truncated || body.length > HIST_BODY_MAX },
  };
}

// split a client path "folder/name" into clean parts, last part is the request name
function reqParts(rel) {
  const parts = String(rel || '').replace(/\.json$/i, '').split('/').map(clean).filter(Boolean);
  if (!parts.length || parts[parts.length - 1] === '_folder') throw new Error('invalid path');
  return parts;
}

// split a folder path into clean parts
const dirParts = (rel) => String(rel || '').split('/').map(clean).filter(Boolean);

// workspace display name
function wsName(n) {
  const c = clean(n);
  if (!c) throw new Error('invalid workspace name');
  return c;
}

// error carrying an http status
const httpError = (status, message) => Object.assign(new Error(message), { status });

const EMPTY_ENV = () => ({ active: '', envs: {} });

module.exports = { clean, HIST_MAX, histSummary, histEntry, reqParts, dirParts, wsName, httpError, EMPTY_ENV };
