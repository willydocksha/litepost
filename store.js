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

module.exports = { store, root };
