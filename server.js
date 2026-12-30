// litepost server, zero http framework: api routes, accounts, static files
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { store, root } = require('./store');
const { importData } = require('./importers');
const mcpHandler = require('./mcp-tools');
const { histEntry, httpError } = require('./util');
const { Agent } = require('undici');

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

// ---------- api keys ----------

// keys are long random values, a plain sha256 is enough to store them
const KEY_MAX = 20;
const MCP_BATCH = 20;
const keyHash = (key) => crypto.createHash('sha256').update(key).digest('hex');
const bearer = (req) => (/^Bearer\s+(.*)$/i.exec(req.headers.authorization || '') || [])[1]?.trim();
// all a key can do: read and edit collections and environments, never accounts, members, keys or sending
const KEY_ROUTES = new Set([
  'GET /api/workspaces', 'GET /api/load', 'GET /api/tree', 'GET /api/folders', 'GET /api/env',
  'PUT /api/requests', 'PUT /api/folders', 'PUT /api/env', 'POST /api/mcp',
]);

// current user from an api key or the session cookie (the local user when running without a database)
async function currentUser(req) {
  if (!TEAMS) return LOCAL_USER;
  // a request with a key never falls back to the cookie
  const key = bearer(req);
  if (key !== undefined) return key.startsWith('lp_') ? store.userByKey(keyHash(key)) : null;
  const s = verify(cookie(req, 'lp_session'));
  if (!s) return null;
  // older cookies only hold the id, look the user up once more
  return s.email ? { id: s.uid, email: s.email, name: s.name || '' } : store.userById(s.uid);
}

// ---------- sending requests ----------

// fetch options for an outgoing request, built fresh each time (a form body can only be sent once)
function fetchInit(r, signal) {
  const init = { method: r.method, headers: { ...(r.headers || {}) }, signal, redirect: 'follow' };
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
  return init;
}

// tls errors from a certificate the client does not trust (self-signed, expired, wrong host)
const CERT_ERRORS = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID',
]);
// connection pool that skips certificate checks, like curl -k
const INSECURE = new Agent({ connect: { rejectUnauthorized: false } });

// send, and when the certificate is not trusted retry without verifying it
// safe to repeat: the first try failed in the handshake, before anything was sent
async function doSend(r) {
  const res = await doSendOnce(r);
  if (!res.certError) return res;
  const { certError, ...first } = res;
  const retry = await doSendOnce(r, INSECURE);
  if (retry.error) return first;
  // tell the user the certificate was not checked
  return { ...retry, insecure: true, note: `SSL certificate not verified: ${first.error}` };
}

// perform the outgoing http request once
async function doSendOnce(r, dispatcher) {
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), (r.timeout || 30) * 1000);
  try {
    const res = await fetch(r.url, { ...fetchInit(r, ctl.signal), dispatcher });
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
    // flag certificate errors so doSend can retry
    return { error: msg, time: Date.now() - started, certError: CERT_ERRORS.has(e.cause?.code) || undefined };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- stress test ----------

// limits keep a run inside the host's time budget (vercel stops functions at 60 s)
const STRESS = process.env.VERCEL
  ? { concurrency: 50, total: 2000, duration: 45, timeout: 10, wall: 55e3 }
  : { concurrency: 250, total: 20000, duration: 300, timeout: 60, wall: Infinity };
const clampInt = (v, lo, hi, def) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || def));

// latency histogram: 1 ms buckets below 1 s, 10 ms buckets up to 2 minutes, constant memory for any run length
const LAT_BUCKETS = 1000 + 11900;
const bucketOf = (ms) => (ms < 1000 ? Math.floor(ms) : Math.min(LAT_BUCKETS - 1, 1000 + Math.floor((ms - 1000) / 10)));
const bucketMs = (i) => (i < 1000 ? i : 1000 + (i - 1000) * 10);

// fire the request repeatedly with n parallel workers, stream progress as ndjson lines
async function stressRoute(req, res, r) {
  if (!/^https?:\/\//i.test(String(r.url || ''))) throw httpError(400, 'enter a full http or https url');
  const conc = clampInt(r.concurrency, 1, STRESS.concurrency, 10);
  const byTime = r.mode === 'duration';
  const total = clampInt(r.total, 1, STRESS.total, 100);
  const duration = clampInt(r.duration, 1, STRESS.duration, 10) * 1000;
  const timeout = clampInt(r.timeout, 1, STRESS.timeout, 10) * 1000;

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  const run = new AbortController();
  let reason = '';
  // the browser closed the stream (stop button): stop firing
  res.on('close', () => { reason ||= 'stopped'; run.abort(); });
  // hard stop before the host kills the function
  const wall = Number.isFinite(STRESS.wall) ? setTimeout(() => { reason ||= 'time limit'; run.abort(); }, STRESS.wall) : null;

  // counters for the whole run and for the current progress window
  const hist = new Uint32Array(LAT_BUCKETS);
  const codes = {};
  const errors = {};
  let issued = 0, ok = 0, fail = 0, bytes = 0, sum = 0, min = Infinity, max = 0;
  let winN = 0, winSum = 0, winDone = 0;
  const started = Date.now();
  const end = started + duration;
  const more = () => !run.signal.aborted && (byTime ? Date.now() < end : issued < total);

  // one request, timed until the body is fully read
  async function one() {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    run.signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, timeout);
    const t0 = performance.now();
    try {
      const resp = await fetch(r.url, fetchInit(r, ctl.signal));
      if (resp.body) for await (const c of resp.body) bytes += c.length;
      const ms = performance.now() - t0;
      hist[bucketOf(ms)]++;
      sum += ms; winSum += ms; winN++;
      if (ms < min) min = ms;
      if (ms > max) max = ms;
      codes[resp.status] = (codes[resp.status] || 0) + 1;
      if (resp.status < 400) ok++;
      else fail++;
      winDone++;
    } catch (e) {
      // requests cut by a stop are not counted
      if (run.signal.aborted) return;
      fail++;
      winDone++;
      const msg = ctl.signal.aborted ? 'timeout' : e.cause?.code || e.cause?.message || e.message;
      errors[msg] = (errors[msg] || 0) + 1;
    } finally {
      clearTimeout(timer);
      run.signal.removeEventListener('abort', stop);
    }
  }

  // percentile from the histogram
  const pct = (n, p) => {
    const want = Math.ceil((p / 100) * n);
    let seen = 0;
    for (let i = 0; i < LAT_BUCKETS; i++) if ((seen += hist[i]) >= want) return bucketMs(i);
    return 0;
  };
  // progress line: totals so far plus the rate and latency of the last window
  let winAt = started;
  const snapshot = (final) => {
    const now = Date.now();
    const timed = Object.values(codes).reduce((a, b) => a + b, 0);
    const line = {
      elapsed: now - started, done: ok + fail, ok, fail, bytes, codes, errors,
      rps: (winDone * 1000) / Math.max(1, now - winAt), winAvg: winN ? winSum / winN : null,
      lat: timed ? { min, avg: sum / timed, p50: pct(timed, 50), p90: pct(timed, 90), p95: pct(timed, 95), p99: pct(timed, 99), max } : null,
    };
    if (final) Object.assign(line, { final: true, reason, rps: ((ok + fail) * 1000) / Math.max(1, now - started) });
    winAt = now; winN = 0; winSum = 0; winDone = 0;
    if (!res.destroyed) res.write(JSON.stringify(line) + '\n');
  };
  const tick = setInterval(() => snapshot(false), 500);
  try {
    await Promise.all(Array.from({ length: conc }, async () => {
      while (more()) {
        issued++;
        await one();
      }
    }));
  } finally {
    clearInterval(tick);
    clearTimeout(wall);
  }
  snapshot(true);
  res.end();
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

  const withKey = TEAMS && bearer(req) !== undefined;
  // mcp over http: stateless, only post, only with an api key (never the login cookie)
  if (TEAMS && pathname === '/api/mcp') {
    if (m !== 'POST') {
      res.setHeader('Allow', 'POST');
      throw httpError(405, 'use POST');
    }
    if (!withKey) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return json(res, 401, { error: 'send your api key: Authorization: Bearer lp_...' });
    }
  }
  if (withKey && !KEY_ROUTES.has(m + ' ' + pathname)) throw httpError(403, 'an api key cannot be used for this');

  // session info and account routes
  if (pathname === '/api/session') {
    const user = await currentUser(req);
    const [first, workspaces] = await Promise.all([
      TEAMS && !user ? store.userCount().then((n) => n === 0) : false,
      user ? store.listWorkspaces(user) : null,
    ]);
    // stress test limits of this host, shown in the dialog
    const { concurrency, total, duration, timeout } = STRESS;
    const stress = { concurrency, total, duration, timeout, hosted: !!process.env.VERCEL };
    return json(res, 200, { teams: TEAMS, user, firstUser: first, providers: providers(), workspaces, stress });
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
  if (!user) return json(res, 401, { error: withKey ? 'api key is wrong or was revoked' : 'auth' });
  if (TEAMS && pathname === '/api/password' && m === 'POST') {
    const b = await readBody(req);
    const u = await store.userByEmail(user.email);
    if (u.pass_hash !== '!' && !(await checkPassword(String(b.current || ''), u.pass_hash))) throw httpError(400, 'current password is wrong');
    if (String(b.next || '').length < 8) throw httpError(400, 'password needs at least 8 characters');
    await store.setPassword(user.id, await hashPassword(b.next));
    return json(res, 200, { ok: true });
  }

  // one json-rpc message or a small batch, notifications get an empty 202
  if (TEAMS && pathname === '/api/mcp') {
    const msg = await readBody(req);
    const handle = mcpHandler(store, user);
    if (Array.isArray(msg) && (!msg.length || msg.length > MCP_BATCH)) throw httpError(400, `a batch needs 1 to ${MCP_BATCH} messages`);
    const out = [];
    for (const x of [].concat(msg)) out.push(await handle(x));
    const answers = out.filter(Boolean);
    if (answers.length) return json(res, 200, Array.isArray(msg) ? answers : answers[0]);
    res.writeHead(202);
    return res.end();
  }

  // api keys of the signed in user, the key itself is only returned once
  if (TEAMS && pathname === '/api/keys' && m === 'GET') return json(res, 200, await store.listKeys(user));
  if (TEAMS && pathname === '/api/keys' && m === 'POST') {
    const b = await readBody(req);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) throw httpError(400, 'give the key a name');
    if (b.ws && !(await store.roleOf(b.ws, user))) throw httpError(403, 'you have no access to this workspace');
    if ((await store.listKeys(user)).length >= KEY_MAX) throw httpError(400, `you can have up to ${KEY_MAX} api keys, revoke one first`);
    const key = 'lp_' + crypto.randomBytes(32).toString('base64url');
    return json(res, 200, { ...(await store.createKey(user, { name, hash: keyHash(key), hint: key.slice(-4), ws: b.ws || null })), key });
  }
  if (TEAMS && pathname === '/api/keys' && m === 'DELETE') {
    if (!(await store.deleteKey(user, url.searchParams.get('id')))) throw httpError(404, 'api key not found');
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
  // many requests or folders at once, used by the mcp server and the route sync
  if (pathname === '/api/requests' && m === 'PUT') {
    must(role, 'editor');
    const { put = [], del = [] } = await readBody(req);
    if (!Array.isArray(put) || !Array.isArray(del) || put.some((r) => !r?.path || !r.data || typeof r.data !== 'object')) throw httpError(400, 'put needs a list of { path, data }, del a list of paths');
    if (put.length) await store.putRequests(ws, put);
    if (del.length) await store.delRequests(ws, del);
    return json(res, 200, { ok: true });
  }
  if (pathname === '/api/folders' && m === 'PUT') {
    must(role, 'editor');
    const { put = [] } = await readBody(req);
    if (!Array.isArray(put) || put.some((f) => !f?.path)) throw httpError(400, 'put needs a list of { path, meta }');
    await store.putFolders(ws, put);
    return json(res, 200, { ok: true });
  }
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
  // stress test, streamed, nothing goes to history
  if (pathname === '/api/stress' && m === 'POST') {
    must(role, 'editor');
    return stressRoute(req, res, await readBody(req));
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
