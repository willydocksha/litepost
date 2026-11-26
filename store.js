// picks the storage backend: postgres when DATABASE_URL is set, otherwise local files
const fs = require('fs');
const path = require('path');

// tiny .env loader (real environment variables win), no dependency needed
for (const f of ['.env', '.env.local']) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(__dirname, f), 'utf8');
  } catch {
    continue;
  }
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const url = process.env.DATABASE_URL;
const root = path.resolve(process.env.WORKSPACE || path.join(__dirname, 'workspace'));
const store = url ? require('./store-pg')(url) : require('./store-file')(root);

// store the result of an import (see importers.js)
store.applyImport = async (ws, r) => {
  if (r.requests?.length) await store.putRequests(ws, r.requests);
  if (r.folders?.length) await store.putFolders(ws, r.folders);
  if (r.envs) {
    const cur = await store.getEnv(ws);
    cur.envs = { ...(cur.envs || {}), ...r.envs };
    await store.putEnv(ws, cur);
  }
};

// folder operations built on the storage primitives
const { reqParts, dirParts, httpError } = require('./util');
const under = (p, dir) => p === dir || p.startsWith(dir + '/');
store.folderOp = async (ws, { action, path: p, to }) => {
  const dir = dirParts(p).join('/');
  if (!dir) throw httpError(400, 'invalid folder name');
  const items = await store.tree(ws);
  const folders = await store.folders(ws);
  if (action === 'create') {
    if (folders[dir] || items.some((i) => i.path.startsWith(dir + '/'))) throw httpError(409, 'folder already exists');
    return store.putFolders(ws, [{ path: dir, meta: {} }]);
  }
  if (action === 'delete') {
    for (const i of items.filter((i) => i.path.startsWith(dir + '/'))) await store.delRequest(ws, i.path);
    return store.putFolders(ws, Object.keys(folders).filter((f) => under(f, dir)).map((f) => ({ path: f, meta: null })));
  }
  if (action === 'rename') {
    const dest = dirParts(to).join('/');
    if (!dest) throw httpError(400, 'invalid folder name');
    if (dest === dir) return;
    if (under(dest, dir)) throw httpError(400, 'cannot move a folder into itself');
    const swap = (x) => dest + x.slice(dir.length);
    const moving = items.filter((i) => i.path.startsWith(dir + '/'));
    // refuse to overwrite requests that already live in the destination
    const taken = new Set(items.map((i) => i.path));
    if (moving.some((i) => taken.has(swap(i.path)))) throw httpError(409, 'a request with the same name already exists there');
    await store.putRequests(ws, moving.map((i) => ({ path: swap(i.path), data: i.data })));
    for (const i of moving) await store.delRequest(ws, i.path);
    const fm = Object.keys(folders).filter((f) => under(f, dir));
    await store.putFolders(ws, [...fm.map((f) => ({ path: swap(f), meta: folders[f] })), ...fm.map((f) => ({ path: f, meta: null }))]);
    return;
  }
  throw httpError(400, 'unknown action');
};

module.exports = { store, root };
