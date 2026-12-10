// litepost server, zero http framework: api routes, accounts, static files
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { store, root } = require('./store');
const { importData } = require('./importers');
const { histEntry, httpError } = require('./util');

// config
const PORT = process.env.PORT || 4321;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');
// vercel caps function responses at 4.5 MB and json escaping grows the body, so stay well under it
const MAX_BODY = (process.env.VERCEL ? 3 : 5) * 1024 * 1024;
const MAX_JSON = 20 * 1024 * 1024;
const TEAMS = store.teams;
const LOCAL_USER = { email: 'local', name: 'Local' };

// ---------- sessions and passwords ----------

// signed cookie, stateless so it works on serverless hosts
const SECRET = process.env.SESSION_SECRET || crypto.createHash('sha256').update('litepost:' + (process.env.DATABASE_URL || '')).digest('hex');
const b64 = (b) => Buffer.from(b).toString('base64url');
const mac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const sign = (obj) => {
  const body = b64(JSON.stringify(obj));
  return body + '.' + mac(body);
};
function verify(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(mac(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const obj = JSON.parse(Buffer.from(body, 'base64url').toString());
    return obj.exp > Date.now() ? obj : null;
  } catch {
    return null;
  }
}

// scrypt password hashing
const scrypt = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? no(e) : ok(k))));
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return 's1$' + salt.toString('base64') + '$' + (await scrypt(pw, salt)).toString('base64');
}
async function checkPassword(pw, stored) {
  const [v, salt, hash] = String(stored).split('$');
  if (v !== 's1') return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

// cookie helpers
const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find((c) => c[0] === name)?.[1];
function setCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `lp_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`);
}

// session cookie value, carries email and name so requests need no user lookup
const session = (u) => sign({ uid: u.id, email: u.email, name: u.name, exp: Date.now() + 30 * 864e5 });

// current user from the session cookie (the local user when running without a database)
async function currentUser(req) {
  if (!TEAMS) return LOCAL_USER;
  const s = verify(cookie(req, 'lp_session'));
  if (!s) return null;
  // older cookies only hold the id, look the user up once more
  return s.email ? { id: s.uid, email: s.email, name: s.name || '' } : store.userById(s.uid);
}

// ---------- sending requests ----------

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
        r.multipart.forEach((f) => {
          // file rows carry base64 data from the browser
          if (f.file?.data) fd.append(f.key, new Blob([Buffer.from(f.file.data, 'base64')], { type: f.file.type || 'application/octet-stream' }), f.file.name || 'file');
          else fd.append(f.key, f.value ?? '');
        });
        init.body = fd;
        for (const k of Object.keys(init.headers)) if (k.toLowerCase() === 'content-type') delete init.headers[k];
      } else if (r.body) {
        init.body = r.body;
      }
    }
    const res = await fetch(r.url, init);
    // read the body in chunks and stop at the cap, a huge download never sits in memory whole
    const chunks = [];
    let n = 0;
    let truncated = false;
    const reader = res.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      n += value.length;
      if (n > MAX_BODY) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
    const buf = Buffer.concat(chunks);
    return {
      status: res.status,
      statusText: res.statusText,
      time: Date.now() - started,
      // full size from the header when the body was cut short
      size: truncated ? Number(res.headers.get('content-length')) || n : n,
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

// ---------- http plumbing ----------

// read request body as parsed json
const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > MAX_JSON) {
        reject(httpError(413, 'body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {});
      } catch (e) {
        reject(httpError(400, 'invalid json'));
      }
    });
    req.on('error', reject);
  });

const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

// roles: viewer reads, editor changes content and sends, owner manages the workspace
const RANK = { viewer: 0, editor: 1, owner: 2 };
const must = (role, min) => {
  if (RANK[role] < RANK[min]) throw httpError(403, `you need the ${min} role for this`);
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- oauth (google and github) ----------

const OAUTH = {
  github: { id: 'GITHUB_CLIENT_ID', secret: 'GITHUB_CLIENT_SECRET', auth: 'https://github.com/login/oauth/authorize', scope: 'read:user user:email' },
  google: { id: 'GOOGLE_CLIENT_ID', secret: 'GOOGLE_CLIENT_SECRET', auth: 'https://accounts.google.com/o/oauth2/v2/auth', scope: 'openid email profile' },
};
// providers that have both client id and secret configured
const providers = () => (TEAMS ? Object.keys(OAUTH).filter((p) => process.env[OAUTH[p].id] && process.env[OAUTH[p].secret]) : []);

// public origin used for the callback url
const origin = (req) =>
  (process.env.APP_URL || '').replace(/\/$/, '') || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const redirect = (res, loc) => {
  res.writeHead(302, { Location: loc, 'Cache-Control': 'no-store' });
  res.end();
};
const getJson = async (url, init) => (await fetch(url, init)).json();

// exchange the code and read a verified email and name from the provider
async function oauthProfile(p, code, redirectUri) {
  const cfg = OAUTH[p];
  const client_id = process.env[cfg.id];
  const client_secret = process.env[cfg.secret];
  if (p === 'github') {
    const tok = await getJson('https://github.com/login/oauth/access_token', {
      method: 'POST', headers: { Accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id, client_secret, code, redirect_uri: redirectUri }),
    });
    if (!tok.access_token) throw httpError(400, 'GitHub login failed, try again');
    const H = { Authorization: 'Bearer ' + tok.access_token, 'User-Agent': 'litepost', Accept: 'application/vnd.github+json' };
    const u = await getJson('https://api.github.com/user', { headers: H });
    const emails = await getJson('https://api.github.com/user/emails', { headers: H });
    const e = Array.isArray(emails) ? emails.find((x) => x.primary && x.verified) : null;
    if (!e) throw httpError(400, 'your GitHub account has no verified primary email');
    return { email: e.email.toLowerCase(), name: u.name || u.login || '' };
  }
  const tok = await getJson('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id, client_secret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
  });
  if (!tok.access_token) throw httpError(400, 'Google login failed, try again');
  const u = await getJson('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + tok.access_token } });
  if (!u.email || !u.email_verified) throw httpError(400, 'your Google email is not verified');
  return { email: u.email.toLowerCase(), name: u.name || '' };
}

// why signup is refused for this email, null when it is allowed
async function signupError(email) {
  const owner = (process.env.OWNER_EMAIL || '').trim().toLowerCase();
  if ((await store.userCount()) === 0) {
    // a public host must name its owner, otherwise the first visitor would take over the instance
    if (owner) return email === owner ? null : 'this instance is private';
    return process.env.VERCEL ? 'this instance is not set up yet: set OWNER_EMAIL in the environment first' : null;
  }
  // later accounts: invited emails, the owner email, or open signup when explicitly enabled
  const ok = email === owner || (await store.hasInvite(email)) || process.env.ALLOW_SIGNUP === 'true';
  return ok ? null : 'signup is invite only, ask a workspace owner to add your email';
}

// oauth start and callback routes, always answer with a redirect
async function oauthRoute(req, res, url, p, isCallback) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  const redirectUri = origin(req) + `/api/auth/oauth/${p}/callback`;
  try {
    if (!providers().includes(p)) throw httpError(404, 'this login method is not configured');
    if (!isCallback) {
      // state is signed and tied to a cookie so a forged callback is rejected
      const n = crypto.randomBytes(16).toString('hex');
      const q = new URLSearchParams({
        client_id: process.env[OAUTH[p].id], redirect_uri: redirectUri, response_type: 'code', scope: OAUTH[p].scope,
        state: sign({ n, p, exp: Date.now() + 10 * 60e3 }), ...(p === 'google' ? { prompt: 'select_account' } : {}),
      });
      res.setHeader('Set-Cookie', `lp_oauth=${n}; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=600${secure}`);
      return redirect(res, OAUTH[p].auth + '?' + q);
    }
    if (url.searchParams.get('error')) throw httpError(400, 'login was cancelled');
    const st = verify(url.searchParams.get('state'));
    if (!st || st.p !== p || st.n !== cookie(req, 'lp_oauth')) throw httpError(400, 'login expired, try again');
    const prof = await oauthProfile(p, url.searchParams.get('code'), redirectUri);
    // existing accounts sign in (the provider verified the email), new ones follow the signup rule
    let user = await store.userByEmail(prof.email);
    if (!user) {
      const why = await signupError(prof.email);
      if (why) throw httpError(403, why);
      // "!" marks an account without a password
      user = await store.createUser({ email: prof.email, name: (prof.name || prof.email.split('@')[0]).slice(0, 60), passHash: '!' });
      if (!(await store.listWorkspaces(user)).length) await store.createWorkspace(user, 'My workspace');
    }
    res.setHeader('Set-Cookie', [
      `lp_session=${session(user)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`,
      `lp_oauth=; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=0${secure}`,
    ]);
    redirect(res, '/');
  } catch (e) {
    redirect(res, '/?auth_error=' + encodeURIComponent(e.message));
  }
}

// ---------- api routes ----------

async function api(req, res, url) {
  const { pathname } = url;
  const m = req.method;

  // a public host without a database would expose everything, refuse
  if (process.env.VERCEL && !TEAMS) throw httpError(503, 'Set DATABASE_URL to run Litepost on a public host');

  // session info and account routes
  if (pathname === '/api/session') {
    const user = await currentUser(req);
    const [first, workspaces] = await Promise.all([
      TEAMS && !user ? store.userCount().then((n) => n === 0) : false,
      user ? store.listWorkspaces(user) : null,
    ]);
    return json(res, 200, { teams: TEAMS, user, firstUser: first, providers: providers(), workspaces });
  }
  const om = pathname.match(/^\/api\/auth\/oauth\/(github|google)(\/callback)?$/);
  if (TEAMS && om && m === 'GET') return oauthRoute(req, res, url, om[1], !!om[2]);
  if (TEAMS && pathname === '/api/signup' && m === 'POST') {
    const b = await readBody(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (!EMAIL.test(email)) throw httpError(400, 'enter a valid email');
    if (String(b.password || '').length < 8) throw httpError(400, 'password needs at least 8 characters');
    const why = await signupError(email);
    if (why) throw httpError(403, why);
    if (await store.userByEmail(email)) throw httpError(409, 'this email is already registered');
    const user = await store.createUser({ email, name: String(b.name || '').trim().slice(0, 60) || email.split('@')[0], passHash: await hashPassword(b.password) });
    // new accounts without any invite get a starter workspace
    if (!(await store.listWorkspaces(user)).length) await store.createWorkspace(user, 'My workspace');
    setCookie(req, res, session(user), 30 * 86400);
    return json(res, 200, { user });
  }
  if (TEAMS && pathname === '/api/login' && m === 'POST') {
    const b = await readBody(req);
    const u = await store.userByEmail(String(b.email || '').trim().toLowerCase());
    if (u?.locked_until && new Date(u.locked_until) > new Date()) throw httpError(429, 'too many attempts, try again in a few minutes');
    if (!u || !(await checkPassword(String(b.password || ''), u.pass_hash))) {
      if (u) await store.loginFailed(u.id);
      await sleep(400);
      throw httpError(400, 'invalid email or password');
    }
    await store.loginOk(u.id);
    setCookie(req, res, session(u), 30 * 86400);
    return json(res, 200, { user: { id: u.id, email: u.email, name: u.name } });
  }
  if (pathname === '/api/logout' && m === 'POST') {
    setCookie(req, res, '', 0);
    return json(res, 200, { ok: true });
  }

  // everything below needs a signed in user
  const user = await currentUser(req);
  if (!user) return json(res, 401, { error: 'auth' });
  if (TEAMS && pathname === '/api/password' && m === 'POST') {
    const b = await readBody(req);
    const u = await store.userByEmail(user.email);
    if (u.pass_hash !== '!' && !(await checkPassword(String(b.current || ''), u.pass_hash))) throw httpError(400, 'current password is wrong');
    if (String(b.next || '').length < 8) throw httpError(400, 'password needs at least 8 characters');
    await store.setPassword(user.id, await hashPassword(b.next));
    return json(res, 200, { ok: true });
  }

  // workspace list and creation do not need a selected workspace
  if (pathname === '/api/workspaces' && m === 'GET') return json(res, 200, await store.listWorkspaces(user));
  if (pathname === '/api/workspaces' && m === 'POST') {
    return json(res, 200, await store.createWorkspace(user, (await readBody(req)).name));
  }

  // selected workspace and the caller's role in it
  const ws = req.headers['x-workspace'] || (TEAMS ? '' : 'default');
  const role = TEAMS ? await store.roleOf(ws, user) : 'owner';
  if (!role) throw httpError(403, 'you have no access to this workspace');

  if (pathname === '/api/workspaces' && m === 'PUT') {
    must(role, 'owner');
    return json(res, 200, await store.renameWorkspace(ws, (await readBody(req)).name));
  }
  if (pathname === '/api/workspaces' && m === 'DELETE') {
    must(role, 'owner');
    await store.deleteWorkspace(ws);
    return json(res, 200, { ok: true });
  }

  // members
  if (pathname === '/api/members' && m === 'GET') return json(res, 200, { role, members: TEAMS ? await store.listMembers(ws) : [] });
  if (TEAMS && pathname === '/api/members' && m === 'PUT') {
    must(role, 'owner');
    const b = await readBody(req);
    const email = String(b.email || '').trim().toLowerCase();
    if (!EMAIL.test(email)) throw httpError(400, 'enter a valid email');
    await store.setMember(ws, email, b.role);
    return json(res, 200, { ok: true });
  }
  if (TEAMS && pathname === '/api/members' && m === 'DELETE') {
    must(role, 'owner');
    await store.removeMember(ws, String(url.searchParams.get('email') || '').toLowerCase());
    return json(res, 200, { ok: true });
  }

  // everything the sidebar needs in one call, env too with ?env=1
  if (pathname === '/api/load' && m === 'GET') {
    const withEnv = url.searchParams.get('env') === '1';
    const [tree, folders, env] = await Promise.all([store.tree(ws), store.folders(ws), withEnv ? store.getEnv(ws) : undefined]);
    return json(res, 200, { tree, folders, env });
  }

  // collections
  if (pathname === '/api/tree' && m === 'GET') return json(res, 200, await store.tree(ws));
  if (pathname === '/api/folders' && m === 'GET') return json(res, 200, await store.folders(ws));
  if (pathname === '/api/request' && m === 'PUT') {
    must(role, 'editor');
    const { path: p, data } = await readBody(req);
    return json(res, 200, { ok: true, path: await store.putRequest(ws, p, data) });
  }
  if (pathname === '/api/request' && m === 'DELETE') {
    must(role, 'editor');
    // "path" is taken: vercel rewrites add their own path param to the query, so use "rel"
    const deleted = await store.delRequest(ws, url.searchParams.get('rel') ?? url.searchParams.get('path'));
    return json(res, 200, { ok: true, deleted });
  }
  if (pathname === '/api/folder' && m === 'POST') {
    must(role, 'editor');
    await store.folderOp(ws, await readBody(req));
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/import' && m === 'POST') {
    must(role, 'editor');
    const r = importData(await readBody(req));
    if (r.error) return json(res, 200, r);
    await store.applyImport(ws, r);
    return json(res, 200, r.summary);
  }

  // environments
  if (pathname === '/api/env' && m === 'GET') return json(res, 200, await store.getEnv(ws));
  if (pathname === '/api/env' && m === 'PUT') {
    must(role, 'editor');
    await store.putEnv(ws, await readBody(req));
    return json(res, 200, { ok: true });
  }

  // history: list, one entry, delete one or all
  if (pathname === '/api/history' && m === 'GET') return json(res, 200, await store.histList(ws));
  if (pathname.startsWith('/api/history/') && m === 'GET') {
    const entry = await store.histGet(ws, decodeURIComponent(pathname.slice(13)));
    return entry ? json(res, 200, entry) : json(res, 404, { error: 'not found' });
  }
  if (pathname === '/api/history' && m === 'DELETE') {
    must(role, 'editor');
    await store.histDel(ws, url.searchParams.get('id'));
    return json(res, 200, { ok: true });
  }

  // send a request and record it, a failing history write must not lose the response
  if (pathname === '/api/send' && m === 'POST') {
    must(role, 'editor');
    const r = await readBody(req);
    // local urls are sent by the browser, the server only records the result
    const cr = r.clientResult;
    const out = cr && typeof cr === 'object'
      ? { ...cr, body: String(cr.body ?? '').slice(0, MAX_BODY), headers: Array.isArray(cr.headers) ? cr.headers : [] }
      : await doSend(r);
    try {
      await store.histPush(ws, histEntry(r, out, user.name || user.email));
    } catch (e) {
      console.error('history write failed:', e.message);
    }
    return json(res, 200, out);
  }
  json(res, 404, { error: 'not found' });
}

// ---------- static files ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};
async function serveStatic(req, res, pathname) {
  const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
  const st = file.startsWith(PUBLIC + path.sep) ? await fs.promises.stat(file).catch(() => null) : null;
  // block path traversal, missing files and folders
  if (!st || st.isDirectory()) {
    res.writeHead(404);
    return res.end('not found');
  }
  // etag from size and mtime, the browser revalidates and gets a 304 when nothing changed
  const etag = `"${st.size.toString(36)}-${st.mtimeMs.toString(36)}"`;
  const head = { ETag: etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, head);
    return res.end();
  }
  res.writeHead(200, { ...head, 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size });
  fs.createReadStream(file).pipe(res);
}

// request handler, also used by serverless hosts
async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else await serveStatic(req, res, url.pathname);
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 400, { error: e.code === '23505' ? 'already exists' : e.message });
  }
}

module.exports = { handler };

// start listening when run directly
if (require.main === module) {
  // without accounts the server must stay on this machine
  if (!TEAMS && !['127.0.0.1', 'localhost', '::1'].includes(HOST)) {
    console.error('Refusing to listen on ' + HOST + ' without DATABASE_URL: file mode has no login.');
    process.exit(1);
  }
  http.createServer(handler).listen(PORT, HOST, () => {
    console.log(`Litepost running at http://localhost:${PORT}`);
    console.log(TEAMS ? 'storage: postgres (accounts and teams enabled)' : `storage: files in ${root} (single local user)`);
  });
}
