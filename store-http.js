// storage behind a litepost server, used by the mcp server and the route sync with an api key
// no database access needed, the server checks the key and the role of its owner
const { httpError } = require('./util');

const PART_MAX = 2 * 1024 * 1024;
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

module.exports = function httpStore(base, key) {
  let root;
  try {
    root = new URL(base);
  } catch {
    throw new Error('set LITEPOST_URL to the address of your litepost server, for example https://litepost.example.com');
  }
  // the key would travel in plain text
  if (root.protocol !== 'https:' && !LOCAL.includes(root.hostname)) throw new Error('LITEPOST_URL must start with https://');

  async function call(method, path, ws, body) {
    const r = await fetch(new URL(path, root), {
      method,
      // never follow a redirect, the key must not reach another host
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: 'Bearer ' + key, ...(ws ? { 'X-Workspace': ws } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    }).catch((e) => {
      throw new Error(`litepost server not reachable: ${e.cause?.message || e.message}`);
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) throw httpError(r.status, data?.error || 'litepost server answered ' + r.status);
    if (data === null) throw new Error('LITEPOST_URL does not answer like a litepost server');
    return data;
  }

  // serverless hosts limit the body size, send big lists in parts
  function parts(list) {
    const out = [];
    let size = Infinity;
    for (const x of list) {
      const n = Buffer.byteLength(JSON.stringify(x));
      if (size + n > PART_MAX) {
        out.push([]);
        size = 0;
      }
      out[out.length - 1].push(x);
      size += n;
    }
    return out;
  }

  return {
    // accounts live on the server, the key says who is calling
    teams: false,

    async listWorkspaces() {
      return call('GET', '/api/workspaces');
    },
    async tree(ws) {
      return call('GET', '/api/tree', ws);
    },
    async folders(ws) {
      return call('GET', '/api/folders', ws);
    },
    async putRequests(ws, list) {
      for (const put of parts(list)) await call('PUT', '/api/requests', ws, { put });
    },
    async delRequests(ws, paths) {
      for (const del of parts(paths)) await call('PUT', '/api/requests', ws, { del });
    },
    async delRequest(ws, rel) {
      await call('PUT', '/api/requests', ws, { del: [rel] });
    },
    // meta null removes the folder settings
    async putFolders(ws, list) {
      for (const put of parts(list)) await call('PUT', '/api/folders', ws, { put });
    },
    async getEnv(ws) {
      return call('GET', '/api/env', ws);
    },
    async putEnv(ws, env) {
      await call('PUT', '/api/env', ws, env);
    },
  };
};
