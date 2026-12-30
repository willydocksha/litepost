#!/usr/bin/env node
// keeps a litepost workspace in step with the routes of a project
// compares the code of your previous push with the code of this push, so commits from teammates count too
//
//   node sync/sync.js <project> [--branch name] [--from sha] [--to sha] [--dry]   run by hand
//   node sync/sync.js <project> --install                                         add the git pre-push hook
//   node sync/sync.js <project> --hook <remote> <git pid>                         used by the hook, refs on stdin
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync, spawnSync } = require('child_process');

const STATE = path.join(__dirname, 'state');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toLocaleString('sv'), ...a);

// a git hook exports GIT_* variables that would point every git call at the wrong repo
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];

// ---------- git ----------

const git = (p, ...args) => execFileSync('git', ['-C', p.path, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
const gitTry = (p, ...args) => {
  try {
    return execFileSync('git', ['-C', p.path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const commit = (p, ref) => gitTry(p, 'rev-parse', '--verify', '--quiet', ref + '^{commit}');

// your earlier push of a branch, git keeps this list per machine
function previousPush(p, branch, now) {
  return gitTry(p, 'reflog', 'show', '--format=%H %gs', `refs/remotes/${p.remote}/${branch}`)
    .split('\n')
    .filter((l) => l.endsWith('update by push'))
    .map((l) => l.split(' ')[0])
    .find((sha) => sha !== now) || '';
}

// ---------- route scan ----------

// folders and files the scanner needs, one or a list
const sources = (p) => [].concat(p.source);

// scan the source of one commit in a temporary folder, the working tree is never touched
const scans = new Map();
function scan(p, sha) {
  if (!scans.has(sha)) scans.set(sha, scanCommit(p, sha));
  return scans.get(sha);
}
async function scanCommit(p, sha) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'litepost-sync-'));
  try {
    const tar = execFileSync('git', ['-C', p.path, 'archive', sha, ...sources(p)], { maxBuffer: 1 << 30 });
    execFileSync('tar', ['-x', '-C', dir], { input: tar });
    // the source folder goes right after the scanner script
    const [cmd, ...args] = p.scanner.flatMap((x) => (/^scan_\w+\.\w+$/.test(x) ? [path.join(__dirname, x), dir] : [x]));
    // async, so several commits are scanned at the same time
    const out = JSON.parse(await new Promise((ok, no) => {
      execFile(cmd, args, { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 28 }, (e, stdout, stderr) => (e ? no(new Error('route scan failed: ' + (stderr || e.message).trim().split('\n').filter((l) => !l.startsWith('exit status')).pop())) : ok(stdout)));
    }));
    // an empty scan means the scanner no longer understands the project, not that every route is gone
    if (!Object.keys(out).length) throw new Error('route scan found no routes');
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// { "GET route": { route, method, view, params, body, ... } }
const flat = (s) => Object.fromEntries(Object.entries(s).flatMap(([route, x]) => Object.entries(x.methods).map(([method, m]) => [method + ' ' + route, { route, method, view: x.view, ...m }])));

// body field names as dotted paths
const fields = (t, pre = '') => Object.entries(t).flatMap(([k, v]) => [...(k === '[]' ? [] : [pre + k]), ...fields(v, pre + (k === '[]' ? '' : k + '.'))]);

// what changed between two scans
function diff(a, b) {
  const minus = (x, y) => x.filter((k) => !y.includes(k));
  const out = { added: [], removed: [], params: [], body: [] };
  for (const k of Object.keys(b)) {
    if (!a[k]) {
      out.added.push(b[k]);
      continue;
    }
    const np = minus(b[k].params, a[k].params);
    if (np.length) out.params.push({ ...b[k], fresh: np });
    const [fa, fb] = [[...fields(a[k].body), ...a[k].excel], [...fields(b[k].body), ...b[k].excel]];
    const [plus, gone] = [minus(fb, fa), minus(fa, fb)];
    if (plus.length || gone.length) out.body.push({ ...b[k], plus, gone });
  }
  for (const k of Object.keys(a)) if (!b[k]) out.removed.push(a[k]);
  return out;
}

// ---------- litepost requests ----------

const isVar = (seg) => /^<.+>$/.test(seg);
const varName = (seg) => seg.slice(1, -1).split(':').pop();
// saved url without host, query and variables of the base url
const bare = (u) => String(u || '').replace(/^(\{\{\w+\}\}|<<\w+>>)\/?|^https?:\/\/[^/]+\//, '').split('?')[0];
const rx = (route) => new RegExp('^' + route.split(/(<[^>]+>)/).map((s) => (isVar(s) ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('') + '$');

// the most specific route that serves a saved request
function routeOf(all, item) {
  const u = bare(item.data.url);
  const find = (url) => all
    .filter((r) => r.method === item.data.method && rx(r.route).test(url))
    .sort((a, b) => a.route.split('<').length - b.route.split('<').length)[0];
  // a chi route has no last slash, the saved url may have one
  return find(u) || (u.endsWith('/') ? find(u.slice(0, -1)) : undefined);
}

const TITLE = { api: 'API', bc: 'BC', coa: 'CoA', ipr: 'IPR', pdf: 'PDF', qc: 'QC', tpb: 'TPB', uom: 'UoM' };
const title = (s) => s.split(/[-_]/).filter(Boolean).map((w) => TITLE[w] || w[0].toUpperCase() + w.slice(1)).join(' ');
const most = (list) => {
  const n = new Map();
  for (const x of list) n.set(x, (n.get(x) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
};

// route parts without the shared start, such as api/v1
const prefixOf = (p, r) => [].concat(p.prefix || []).find((x) => r.route.startsWith(x)) || '';
function partsOf(p, r) {
  return r.route.slice(prefixOf(p, r).length).split('/').filter(Boolean);
}

// split into resource and the rest: orders | <id>/file, social-hub/event | <id>
// two words are one resource when both the list and the item route exist
function resourceOf(p, all, r) {
  const parts = partsOf(p, r);
  const pre = prefixOf(p, r);
  const two = parts.slice(0, 2).join('/');
  const has = (test) => all.some((x) => prefixOf(p, x) === pre && partsOf(p, x).slice(0, 2).join('/') === two && test(partsOf(p, x)));
  const n = parts.length > 1 && !isVar(parts[1]) && has((x) => x.length === 2) && has((x) => x.length === 3 && isVar(x[2])) ? 2 : 1;
  return { key: pre + parts.slice(0, n).join('/'), words: parts.slice(0, n), rest: parts.slice(n) };
}

// folder of a new request: next to the closest saved route, else a new folder in the same module
function folderFor(p, all, saved, r, label) {
  const segs = r.route.split('/').filter(Boolean);
  const mine = saved.filter((s) => s.route);
  const dirOf = (s) => s.item.path.split('/').slice(0, -1).join('/');
  for (let n = segs.length; n > 1; n--) {
    // a prefix that is only a variable away from its parent says nothing new
    const pre = segs.slice(0, n).join('/') + '/';
    const near = mine.filter((s) => s.route.route.replace(/\/?$/, '/') === pre);
    if (near.length) return most(near.map(dirOf));
  }
  if (p.prefix) {
    // same resource first, then a new folder beside the closest relatives
    const { key, words } = resourceOf(p, all, r);
    const own = mine.filter((s) => resourceOf(p, all, s.route).key === key);
    if (own.length) return most(own.map(dirOf));
    // routes behind a named prefix keep their own folder, api/v1/external -> External
    const area = prefixOf(p, r).split('/').filter(Boolean).pop() || '';
    const top = area && [].concat(p.prefix).some((x) => x !== prefixOf(p, r) && prefixOf(p, r).startsWith(x)) ? `${p.root}/${title(area)}` : p.root;
    const near = mine.filter((s) => prefixOf(p, s.route) === prefixOf(p, r));
    const first = (s) => partsOf(p, s.route)[0] || '';
    const above = (s) => dirOf(s).split('/').slice(0, -1).join('/');
    const under = (x) => x === top || x.startsWith(top + '/');
    let parent = most(near.filter((s) => first(s) === words[0]).map(above).filter(under));
    let name = title(words[words.length - 1]);
    // a group needs two resources with the same first words, mitra-orders and mitra-tiers -> Mitra
    const bits = words[0].split('-');
    for (let n = bits.length - 1; !parent && n > 0; n--) {
      const kin = new Map(near.filter((s) => first(s).startsWith(bits.slice(0, n).join('-') + '-')).map((s) => [first(s), above(s)]));
      const group = most([...kin.values()].filter((x) => x !== top && under(x)));
      if (!group || [...kin.values()].filter((x) => x === group).length < 2) continue;
      parent = group;
      // words already said by the group are left out of the name
      if (words.length === 1 && group.toLowerCase().endsWith('/' + bits.slice(0, n).join('/'))) name = title(bits.slice(n).join('-'));
    }
    parent ||= words.length > 1 ? `${top}/${title(words[0])}` : top;
    // the parent folder is already named after this resource
    if (parent !== top && parent.split('/').pop() === name) return parent;
    return `${parent}/${name}${label ? ` [${label}]` : ''}`;
  }
  const mod = most(mine.filter((s) => s.route.route.split('/')[0] === segs[0]).map((s) => s.item.path.split('/').slice(0, 2).join('/'))) || `${p.root}/${title(segs[0])}`;
  const name = segs.slice(1).find((s) => !isVar(s));
  if (!name) return mod;
  return `${mod}/${title(name)}${label && !mod.includes(`[${label}]`) ? ` [${label}]` : ''}`;
}

function nameFor(p, all, r, folder) {
  // rest style names: List, Detail, Detail - File, Add, Update, Delete
  if (p.prefix) {
    const { rest } = resourceOf(p, all, r);
    const words = rest.filter((s) => !isVar(s));
    const verb = { POST: 'Add', PUT: 'Update', PATCH: 'Update', DELETE: 'Delete' }[r.method] || r.method;
    if (!words.length) return r.method === 'GET' ? (rest.length ? 'Detail' : 'List') : verb;
    const t = words.map(title).join(' - ');
    if (r.method === 'GET') return isVar(rest[0]) ? `Detail - ${t}` : t;
    // the plain name belongs to the get request of the same url
    return r.method === 'DELETE' || all.some((x) => x.route === r.route && x.method === 'GET') ? `${verb} ${t}` : t;
  }
  const base = { GET: 'Retrieve', PUT: 'Create', PATCH: 'Update', DELETE: 'Delete', POST: r.excel.length ? 'Upload Excel' : 'Create' }[r.method] || r.method;
  const last = r.route.split('/').filter((s) => s && !isVar(s)).pop() || '';
  const t = title(last);
  // the last word of the route is already the folder name
  if (!last || folder.split('/').pop().toLowerCase().replace(/ \[.*\]$/, '') === t.toLowerCase()) return base;
  return r.method === 'GET' || r.method === 'POST' || r.method === 'PATCH' ? t : `${base} ${t}`;
}

// sample value for a field, guessed from its name
function leaf(k) {
  if (/date|^period|_at$/.test(k)) return '01-01-2026';
  if (k === 'id' || k.endsWith('_id')) return 1;
  if (/^(is|has|skip)_/.test(k)) return false;
  if (/(^|_)(qty|price|rate|amount|percentage|total|cost)(_|$)/.test(k)) return 0;
  return '';
}
function shape(t, k = '') {
  const keys = Object.keys(t);
  if (!keys.length) return leaf(k);
  if (keys.length === 1 && keys[0] === '[]') return [shape(t['[]'], k)];
  return Object.fromEntries(keys.filter((x) => x !== '[]').map((x) => [x, shape(t[x], x)]));
}

const row = (key) => ({ on: false, key, value: '' });
function buildRequest(p, r, name) {
  const body = { type: 'none', content: '', form: [], contentType: '' };
  if (r.files.length || r.excel.length || r.json) {
    body.type = 'multipart';
    // json: the body travels as text in one form field
    if (r.json) body.form.push({ on: true, key: r.json, value: JSON.stringify(shape(r.body), null, 4) });
    body.form = [...body.form, ...(r.files.length || r.json ? r.files : ['file']).map((key) => ({ on: true, key, kind: 'file', value: '', fileName: '' })), ...r.form.filter((key) => key !== r.json).map((key) => ({ on: true, key, value: '' }))];
  } else if (Object.keys(r.body).length) {
    body.type = 'json';
    body.content = JSON.stringify(shape(r.body), null, 4);
  }
  return {
    name, method: r.method, headers: [], body, description: '',
    url: p.baseUrl + r.route.split('/').map((s) => (isVar(s) ? (/^<int:/.test(s) || /(^|[^u])id$|^pk$/i.test(varName(s)) ? '1' : `(${varName(s)})`) : s)).join('/'),
    params: r.method === 'GET' ? r.params.map(row) : [],
    auth: { type: 'inherit', token: '', user: '', pass: '', keyName: '', keyValue: '', addTo: 'HEADERS' },
  };
}

// decide what to write, existing requests only ever gain switched off filters
function plan(p, items, d, now, everywhere, label) {
  const all = Object.values(everywhere);
  const saved = items.filter((i) => i.path.startsWith(p.root + '/') && !i.path.startsWith(p.root + '/Archive/')).map((item) => ({ item, route: routeOf(all, item) }));
  const taken = new Set(items.map((i) => i.path.toLowerCase()));
  const out = { put: new Map(), del: [], notes: [], added: 0, filters: 0, archived: 0 };
  const hits = (r) => saved.filter((s) => s.route && s.route.route === r.route && s.route.method === r.method);
  const free = (want) => {
    let x = want;
    for (let n = 2; taken.has(x.toLowerCase()); n++) x = `${want} (${n})`;
    taken.add(x.toLowerCase());
    return x;
  };

  for (const r of d.added) {
    if (hits(r).length) {
      d.params.push({ ...r, fresh: r.params });
      continue;
    }
    // one view behind several urls: the method is already saved under its main url
    const twin = saved.find((s) => s.route && s.route.view === r.view && s.route.method === r.method);
    if (twin) {
      out.notes.push(`= ${r.method} ${r.route} same view as "${twin.item.path}", not added`);
      continue;
    }
    const folder = folderFor(p, all, saved, r, label);
    const tag = label && !folder.includes(`[${label}]`) ? ` [${label}]` : '';
    const to = free(`${folder}/${nameFor(p, all, r, folder)}${tag}`);
    const item = { path: to, data: buildRequest(p, r, to.split('/').pop()) };
    saved.push({ item, route: r });
    out.put.set(to, item.data);
    out.added++;
    out.notes.push(`+ ${r.method} ${r.route} -> ${to}`);
  }

  for (const r of d.params) {
    if (r.method !== 'GET') continue;
    for (const { item } of hits(r)) {
      const have = new Set([...(item.data.params || []).map((x) => x.key), ...[...String(item.data.url).matchAll(/[?&]([^=&]+)/g)].map((m) => m[1])]);
      const fresh = r.fresh.filter((k) => !have.has(k));
      if (!fresh.length) continue;
      const data = { ...item.data, params: [...(item.data.params || []), ...fresh.map(row)] };
      item.data = data;
      out.put.set(item.path, data);
      out.filters += fresh.length;
      out.notes.push(`~ ${item.path}: new filters ${fresh.join(', ')}`);
    }
  }

  // saved bodies are yours, a changed field is only reported
  for (const r of d.body) {
    const where = hits(r)[0]?.item.path;
    if (!where) continue;
    out.notes.push(`! ${r.method} ${where}: check the body${r.plus.length ? ', new ' + r.plus.join(', ') : ''}${r.gone.length ? ', gone ' + r.gone.join(', ') : ''}`);
  }

  for (const r of d.removed) {
    if (everywhere[r.method + ' ' + r.route]?.live) {
      out.notes.push(`- ${r.method} ${r.route} removed here, still used in another branch`);
      continue;
    }
    for (const { item } of hits(r)) {
      const to = free(item.path.replace(p.root + '/', p.root + '/Archive/'));
      out.put.delete(item.path);
      out.put.set(to, { ...item.data, name: to.split('/').pop() });
      if (items.some((i) => i.path === item.path)) out.del.push(item.path);
      out.archived++;
      out.notes.push(`- ${r.method} ${r.route} is gone, moved to ${to}`);
    }
  }
  return out;
}

// ---------- run ----------

const readState = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {});

async function syncBranch(name, p, { branch, from, to, fallback, dry }) {
  const file = path.join(STATE, name + '.json');
  const now = commit(p, to || `refs/remotes/${p.remote}/${branch}`);
  if (!now) throw new Error('unknown commit or branch ' + (to || branch));
  // start from the last synced push, then your previous push, then what the server had
  // a branch pushed for the first time is compared with the first tracked branch
  const first = `refs/remotes/${p.remote}/${Object.keys(p.branches)[0]}`;
  const last = commit(p, from || readState(file)[branch]?.sha || previousPush(p, branch, now) || fallback || first);
  const label = p.branches[branch];
  if (!last) {
    log(`${name} ${branch}: no earlier push found, remembered ${now.slice(0, 8)} as the start`);
  } else if (last === now) {
    log(`${name} ${branch}: nothing new since ${now.slice(0, 8)}`);
  }
  let res = null;
  if (last && last !== now) {
    const [a, b] = (await Promise.all([scan(p, last), scan(p, now)])).map(flat);
    const d = diff(a, b);
    const who = [...new Set(git(p, 'log', '--no-merges', '--format=%an', `${last}..${now}`, '--', ...sources(p)).split('\n').filter(Boolean))];
    log(`${name} ${branch}: ${last.slice(0, 8)}..${now.slice(0, 8)} commits by ${who.join(', ') || 'nobody'}`);
    if (d.added.length || d.removed.length || d.params.length || d.body.length) {
      // routes of every tracked branch, live means the route still exists somewhere
      const everywhere = { ...a };
      const others = Object.keys(p.branches).filter((x) => x !== branch).map((x) => [x, commit(p, `refs/remotes/${p.remote}/${x}`)]).filter(([, sha]) => sha);
      const plain = new Set();
      const found = await Promise.all(others.map(([, sha]) => scan(p, sha)));
      for (const [i, [x]] of others.entries()) {
        for (const [k, r] of Object.entries(flat(found[i]))) {
          everywhere[k] = { ...r, live: true };
          if (!p.branches[x]) plain.add(k);
        }
      }
      for (const [k, r] of Object.entries(b)) everywhere[k] = { ...r, live: true };

      const { store, user } = require('../client');
      const list = await store.listWorkspaces(user);
      const ws = list.find((w) => w.name.toLowerCase() === p.workspace.toLowerCase());
      if (!ws || ws.role === 'viewer') throw new Error(`no write access to workspace "${p.workspace}", check LITEPOST_KEY or LITEPOST_USER`);
      const items = await store.tree(ws.id);
      // a route that also lives in an unlabelled branch needs no label
      const [own, shared] = [d.added.filter((r) => !plain.has(r.method + ' ' + r.route)), d.added.filter((r) => plain.has(r.method + ' ' + r.route))];
      res = plan(p, items, { ...d, added: own }, b, everywhere, label);
      if (shared.length) {
        const next = [...items.filter((i) => !res.del.includes(i.path) && !res.put.has(i.path)), ...[...res.put].map(([path, data]) => ({ path, data }))];
        const more = plan(p, next, { added: shared, params: [], body: [], removed: [] }, b, everywhere, '');
        for (const [k, v] of more.put) res.put.set(k, v);
        res.notes.push(...more.notes);
        res.added += more.added;
        res.filters += more.filters;
      }
      for (const n of res.notes) console.log('  ' + n);
      if (!dry && res.put.size) await store.putRequests(ws.id, [...res.put].map(([path, data]) => ({ path, data })));
      if (!dry && res.del.length) await store.delRequests(ws.id, res.del);
    }
    log(`${name} ${branch}: ${dry ? 'preview, ' : ''}${res?.added || 0} added, ${res?.filters || 0} filters, ${res?.archived || 0} archived`);
  }
  // remember this push only after everything was saved, a failed sync is picked up by the next push
  if (!dry) {
    const st = readState(file);
    st[branch] = { sha: now, at: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(st, null, 2));
  }
  return res;
}

// one sync at a time, a release pushes several branches in a row
async function lock(fn) {
  const f = path.join(STATE, 'lock');
  for (let n = 0; ; n++) {
    try {
      fs.writeFileSync(f, String(process.pid), { flag: 'wx' });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // the owner is gone, drop its lock
      const pid = Number(fs.readFileSync(f, 'utf8').trim() || 0);
      if (pid && !alive(pid)) fs.rmSync(f, { force: true });
      else if (n > 600) throw new Error('another sync is still running');
      else await sleep(1000);
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(f, { force: true });
  }
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// macos notification, the sync has no terminal of its own
function notify(text) {
  if (process.platform !== 'darwin') return;
  spawnSync('osascript', ['-e', 'on run a', '-e', 'display notification (item 1 of a) with title "Litepost sync"', '-e', 'end run', text], { stdio: 'ignore' });
}

async function fromHook(name, p, remote, pid) {
  const refs = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.split(' ')).filter((l) => l.length === 4);
  if (remote !== p.remote) return;
  const jobs = refs
    .map(([, sha, ref, old]) => ({ branch: ref.replace('refs/heads/', ''), sha, old }))
    .filter((j) => j.branch in p.branches && !/^0+$/.test(j.sha));
  if (!jobs.length) return;
  // pre-push runs before the upload: wait for git to finish, then check the push went through
  for (let n = 0; alive(pid) && n < 900; n++) await sleep(1000);
  await lock(async () => {
    for (const j of jobs) {
      if (commit(p, `refs/remotes/${p.remote}/${j.branch}`) !== j.sha) {
        log(`${name} ${j.branch}: push of ${j.sha.slice(0, 8)} did not go through, skipped`);
        continue;
      }
      try {
        const r = await syncBranch(name, p, { branch: j.branch, to: j.sha, fallback: /^0+$/.test(j.old) ? '' : j.old });
        const check = r ? r.notes.filter((x) => x.startsWith('!')).length : 0;
        const parts = r ? [r.added && `${r.added} endpoint baru`, r.filters && `${r.filters} filter baru`, r.archived && `${r.archived} diarsipkan`, check && `${check} body perlu dicek`].filter(Boolean) : [];
        if (parts.length) notify(`${name} (${j.branch}): ${parts.join(', ')}`);
      } catch (e) {
        log(`${name} ${j.branch}: failed, ${e.message}`);
        notify(`${name} (${j.branch}): sync gagal, lihat sync/state/sync.log`);
      }
    }
  });
}

// the hook hands the refs to a background process and always lets the push continue
function install(name, p) {
  const dir = path.resolve(p.path, git(p, 'rev-parse', '--git-path', 'hooks'));
  const file = path.join(dir, 'pre-push');
  const mark = '# litepost sync';
  if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(mark)) throw new Error('a pre-push hook already exists: ' + file);
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh
${mark}: runs in the background, never blocks or fails a push
refs=$(cat)
[ -n "$refs" ] || exit 0
[ -x ${q(process.execPath)} ] && [ -f ${q(__filename)} ] || exit 0
printf '%s\\n' "$refs" | nohup ${q(process.execPath)} ${q(__filename)} ${q(name)} --hook "$1" "$PPID" >> ${q(path.join(STATE, 'sync.log'))} 2>&1 &
exit 0
`, { mode: 0o755 });
  console.log('installed ' + file);
}

(async () => {
  const [name, ...args] = process.argv.slice(2);
  const projects = JSON.parse(fs.readFileSync(path.join(__dirname, 'projects.json'), 'utf8'));
  const p = projects[name];
  if (!p) throw new Error(`unknown project "${name || ''}", use one of: ${Object.keys(projects).join(', ')}`);
  fs.mkdirSync(STATE, { recursive: true });
  const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  if (args.includes('--install')) return install(name, p);
  if (args.includes('--hook')) return fromHook(name, p, opt('--hook'), Number(args[args.indexOf('--hook') + 2]));
  const branches = opt('--branch') ? [opt('--branch')] : Object.keys(p.branches);
  for (const b of branches) if (!(b in p.branches)) throw new Error(`branch "${b}" is not tracked in projects.json`);
  const dry = args.includes('--dry');
  const run = async () => {
    for (const b of branches) await syncBranch(name, p, { branch: b, from: opt('--from'), to: opt('--to'), dry });
  };
  // a preview writes nothing and needs no lock
  await (dry ? run() : lock(run));
})().then(() => process.exit(0), (e) => {
  log('error: ' + e.message);
  process.exit(1);
});
