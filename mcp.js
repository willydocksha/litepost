#!/usr/bin/env node
// litepost mcp server over stdio, lets an ai assistant read and bulk edit a workspace
// reads the same storage as the app: DATABASE_URL (postgres) or WORKSPACE (files)
// in postgres mode set LITEPOST_USER to your account email, your workspace roles apply
const { store } = require('./store');
const { reqParts, dirParts } = require('./util');

// who is calling (database mode needs an account email)
const USER = process.env.LITEPOST_USER ? { email: process.env.LITEPOST_USER.trim().toLowerCase(), name: 'mcp' } : { email: 'local', name: 'Local' };
if (store.teams && USER.email === 'local') {
  console.error('litepost mcp: set LITEPOST_USER to your account email when DATABASE_URL is used');
  process.exit(1);
}

// find a workspace by name or id that the user can access
async function findWs(name, min = 'viewer') {
  const list = await store.listWorkspaces(USER);
  const w = list.find((x) => x.id === name) || list.find((x) => x.name.toLowerCase() === String(name || '').toLowerCase());
  if (!w) throw new Error(`workspace "${name}" not found. Available: ${list.map((x) => x.name).join(', ') || 'none'}`);
  const rank = { viewer: 0, editor: 1, owner: 2 };
  if (rank[w.role] < rank[min]) throw new Error(`you need the ${min} role in "${w.name}" (you are ${w.role})`);
  return w;
}

// request defaults so partial data is accepted
const blankReq = (name) => ({
  name, method: 'GET', url: '', params: [], headers: [],
  body: { type: 'none', content: '', form: [], contentType: '' },
  auth: { type: 'inherit', token: '', user: '', pass: '', keyName: '', keyValue: '', addTo: 'HEADERS' },
});

// accept {k: v} maps or row arrays for headers and params
const rows = (x) => (Array.isArray(x) ? x : Object.entries(x || {}).map(([key, value]) => ({ on: true, key, value: String(value) })));
const norm = (p, data = {}) => {
  const base = blankReq(reqParts(p).pop());
  const d = { ...base, ...data };
  d.params = rows(d.params);
  d.headers = rows(d.headers);
  d.body = { ...base.body, ...(data.body || {}) };
  d.auth = { ...base.auth, ...(data.auth || {}) };
  d.method = String(d.method).toUpperCase();
  return d;
};

// requests inside a folder (empty folder means everything)
const inFolder = (items, folder) => {
  const f = dirParts(folder).join('/');
  return f ? items.filter((i) => i.path.startsWith(f + '/')) : items;
};

// set or remove headers on a rows array, returns whether anything changed
function editHeaders(list, set = {}, remove = []) {
  const before = JSON.stringify(list);
  const low = (k) => k.toLowerCase();
  let out = list.filter((r) => !remove.some((k) => low(k) === low(r.key)));
  for (const [k, v] of Object.entries(set)) {
    const hit = out.find((r) => low(r.key) === low(k));
    if (hit) Object.assign(hit, { on: true, value: String(v) });
    else out.push({ on: true, key: k, value: String(v) });
  }
  list.splice(0, list.length, ...out);
  return JSON.stringify(list) !== before;
}

const WS = { type: 'string', description: 'workspace name or id' };
const DRY = { type: 'boolean', description: 'preview only, nothing is written. Defaults to true: review the preview, then call again with dry_run false' };

// tool definitions and handlers
const tools = {
  list_workspaces: {
    description: 'List the workspaces you can access with your role.',
    schema: { type: 'object', properties: {} },
    run: async () => store.listWorkspaces(USER),
  },
  list_requests: {
    description: 'List saved requests (path, method, url), optionally inside a folder or matching a text query.',
    schema: { type: 'object', properties: { workspace: WS, folder: { type: 'string' }, query: { type: 'string' } }, required: ['workspace'] },
    run: async (a) => {
      const w = await findWs(a.workspace);
      const q = (a.query || '').toLowerCase();
      return inFolder(await store.tree(w.id), a.folder)
        .filter((i) => !q || (i.path + ' ' + i.data.url).toLowerCase().includes(q))
        .map((i) => ({ path: i.path, method: i.data.method, url: i.data.url }));
    },
  },
  get_request: {
    description: 'Get the full saved request (params, headers, body, auth).',
    schema: { type: 'object', properties: { workspace: WS, path: { type: 'string' } }, required: ['workspace', 'path'] },
    run: async (a) => {
      const w = await findWs(a.workspace);
      const p = reqParts(a.path).join('/');
      const hit = (await store.tree(w.id)).find((i) => i.path === p);
      if (!hit) throw new Error('request not found: ' + p);
      return hit.data;
    },
  },
  save_requests: {
    description: 'Create or overwrite many requests at once (bulk insert). Each item: path like "Folder/Sub/name" and data with any of method, url, params, headers (object map or rows), body {type none|json|text|form|multipart, content, form}, auth {type inherit|none|bearer|basic|apikey, ...}. Use <<VAR>> for environment variables. Existing paths are overwritten.',
    schema: {
      type: 'object',
      properties: { workspace: WS, requests: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, data: { type: 'object' } }, required: ['path'] } }, dry_run: DRY },
      required: ['workspace', 'requests'],
    },
    run: async (a) => {
      const w = await findWs(a.workspace, 'editor');
      const list = a.requests.map((r) => ({ path: reqParts(r.path).join('/'), data: norm(r.path, r.data) }));
      const exist = new Set((await store.tree(w.id)).map((i) => i.path));
      const summary = { total: list.length, willOverwrite: list.filter((r) => exist.has(r.path)).length, paths: list.map((r) => r.path).slice(0, 50) };
      if (a.dry_run === false) {
        await store.putRequests(w.id, list);
        return { saved: list.length, ...summary };
      }
      return { dry_run: true, ...summary };
    },
  },
  delete_requests: {
    description: 'Delete requests by exact paths or every request inside a folder.',
    schema: { type: 'object', properties: { workspace: WS, paths: { type: 'array', items: { type: 'string' } }, folder: { type: 'string' }, dry_run: DRY }, required: ['workspace'] },
    run: async (a) => {
      const w = await findWs(a.workspace, 'editor');
      const all = await store.tree(w.id);
      const paths = a.paths?.length ? a.paths.map((p) => reqParts(p).join('/')) : a.folder ? inFolder(all, a.folder).map((i) => i.path) : [];
      if (!paths.length) throw new Error('give paths or a folder');
      const known = paths.filter((p) => all.some((i) => i.path === p));
      if (a.dry_run === false) for (const p of known) await store.delRequest(w.id, p);
      return { dry_run: a.dry_run !== false, matched: known.length, paths: known.slice(0, 50) };
    },
  },
  get_folder: {
    description: 'Get a folder\'s inherited auth and headers.',
    schema: { type: 'object', properties: { workspace: WS, folder: { type: 'string' } }, required: ['workspace', 'folder'] },
    run: async (a) => {
      const w = await findWs(a.workspace);
      return (await store.folders(w.id))[dirParts(a.folder).join('/')] || { auth: { type: 'inherit' }, headers: [] };
    },
  },
  bulk_edit_headers: {
    description: 'Add, change or remove headers on every request inside a folder (and optionally on folder-level headers that requests inherit). Header names match case-insensitively. Use folder "" for the whole workspace.',
    schema: {
      type: 'object',
      properties: {
        workspace: WS, folder: { type: 'string' },
        set: { type: 'object', description: 'headers to add or overwrite, name -> value' },
        remove: { type: 'array', items: { type: 'string' }, description: 'header names to remove' },
        target: { type: 'string', enum: ['requests', 'folders', 'both'], description: 'defaults to requests' },
        dry_run: DRY,
      },
      required: ['workspace', 'folder'],
    },
    run: async (a) => {
      const w = await findWs(a.workspace, 'editor');
      const target = a.target || 'requests';
      const f = dirParts(a.folder).join('/');
      const changed = { requests: [], folders: [] };
      if (target !== 'folders') {
        for (const it of inFolder(await store.tree(w.id), f)) {
          const d = norm(it.path, it.data);
          if (editHeaders(d.headers, a.set, a.remove)) changed.requests.push({ path: it.path, data: d });
        }
      }
      const metas = [];
      if (target !== 'requests') {
        const all = await store.folders(w.id);
        for (const [p, meta] of Object.entries(all)) {
          if (f && p !== f && !p.startsWith(f + '/')) continue;
          const m = { auth: meta.auth || { type: 'inherit' }, headers: meta.headers || [] };
          if (editHeaders(m.headers, a.set, a.remove)) {
            changed.folders.push(p);
            metas.push({ path: p, meta: m });
          }
        }
        // setting a header on a folder that has no settings yet
        if (f && a.set && Object.keys(a.set).length && !all[f]) {
          const m = { auth: { type: 'inherit' }, headers: [] };
          editHeaders(m.headers, a.set, a.remove);
          changed.folders.push(f);
          metas.push({ path: f, meta: m });
        }
      }
      if (a.dry_run === false) {
        if (changed.requests.length) await store.putRequests(w.id, changed.requests);
        if (metas.length) await store.putFolders(w.id, metas);
      }
      return { dry_run: a.dry_run !== false, requestsChanged: changed.requests.length, foldersChanged: changed.folders, sample: changed.requests.slice(0, 10).map((r) => r.path) };
    },
  },
  find_replace: {
    description: 'Find and replace text across requests (url, headers, params, body, auth token) inside a folder. Plain text, case-sensitive.',
    schema: {
      type: 'object',
      properties: { workspace: WS, folder: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' }, dry_run: DRY },
      required: ['workspace', 'find', 'replace'],
    },
    run: async (a) => {
      const w = await findWs(a.workspace, 'editor');
      if (!a.find) throw new Error('find must not be empty');
      const hits = [];
      let count = 0;
      for (const it of inFolder(await store.tree(w.id), a.folder)) {
        const text = JSON.stringify(it.data);
        const n = text.split(JSON.stringify(a.find).slice(1, -1)).length - 1;
        if (!n) continue;
        count += n;
        // replace inside the json text, escaping the replacement so the data stays valid
        const next = text.split(JSON.stringify(a.find).slice(1, -1)).join(JSON.stringify(a.replace).slice(1, -1));
        hits.push({ path: it.path, data: JSON.parse(next) });
      }
      if (a.dry_run === false && hits.length) await store.putRequests(w.id, hits);
      return { dry_run: a.dry_run !== false, requestsChanged: hits.length, occurrences: count, sample: hits.slice(0, 10).map((h) => h.path) };
    },
  },
  get_environments: {
    description: 'Get all environments and their variables, and the active one.',
    schema: { type: 'object', properties: { workspace: WS }, required: ['workspace'] },
    run: async (a) => store.getEnv((await findWs(a.workspace)).id),
  },
  set_env_vars: {
    description: 'Set or remove variables in one environment (created if missing). Values are shared with everyone in the workspace.',
    schema: {
      type: 'object',
      properties: { workspace: WS, env: { type: 'string' }, vars: { type: 'object' }, remove: { type: 'array', items: { type: 'string' } }, dry_run: DRY },
      required: ['workspace', 'env'],
    },
    run: async (a) => {
      const w = await findWs(a.workspace, 'editor');
      const cur = await store.getEnv(w.id);
      cur.envs ||= {};
      const e = (cur.envs[a.env] ||= {});
      for (const [k, v] of Object.entries(a.vars || {})) e[k] = String(v);
      for (const k of a.remove || []) delete e[k];
      if (a.dry_run === false) await store.putEnv(w.id, cur);
      return { dry_run: a.dry_run !== false, env: a.env, variables: Object.keys(e) };
    },
  },
};

// ---------- json-rpc over stdio ----------

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

async function onMessage(msg) {
  const { id, method, params } = msg;
  // notifications have no id and need no answer
  if (id === undefined) return;
  try {
    if (method === 'initialize') {
      return send({ id, result: { protocolVersion: params?.protocolVersion || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'litepost', version: '0.1.0' } } });
    }
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') {
      return send({ id, result: { tools: Object.entries(tools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.schema })) } });
    }
    if (method === 'tools/call') {
      const t = tools[params?.name];
      if (!t) return send({ id, error: { code: -32602, message: 'unknown tool ' + params?.name } });
      try {
        const out = await t.run(params.arguments || {});
        return send({ id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] } });
      } catch (e) {
        // tool errors are reported to the model, not as protocol errors
        return send({ id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
      }
    }
    send({ id, error: { code: -32601, message: 'method not found' } });
  } catch (e) {
    send({ id, error: { code: -32603, message: e.message } });
  }
}

// newline delimited messages from stdin
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      onMessage(JSON.parse(line));
    } catch {
      send({ id: null, error: { code: -32700, message: 'parse error' } });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
