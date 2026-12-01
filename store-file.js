// file storage: one folder per workspace, plain json files, single local user (no accounts)
const fs = require('fs');
const path = require('path');
const { HIST_MAX, histSummary, reqParts, dirParts, wsName, httpError, EMPTY_ENV } = require('./util');

module.exports = function fileStore(root) {
  fs.mkdirSync(root, { recursive: true });
  const wdir = (ws) => path.join(root, wsName(ws));
  const colDir = (ws) => path.join(wdir(ws), 'collections');
  const envFile = (ws) => path.join(wdir(ws), 'environments.json');
  const histFile = (ws) => path.join(wdir(ws), '.history.json');

  // read json helper with fallback
  const readJson = (file, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  };

  // move the old single workspace layout into a "default" workspace
  if (fs.existsSync(path.join(root, 'collections'))) {
    const d = path.join(root, 'default');
    fs.mkdirSync(d, { recursive: true });
    for (const n of ['collections', 'environments.json', '.history.json']) {
      if (fs.existsSync(path.join(root, n)) && !fs.existsSync(path.join(d, n))) fs.renameSync(path.join(root, n), path.join(d, n));
    }
  }

  // list workspace folders, make sure at least one exists
  const names = () => {
    const out = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
    if (!out.length) {
      fs.mkdirSync(path.join(root, 'default', 'collections'), { recursive: true });
      out.push('default');
    }
    return out.sort((a, b) => a.localeCompare(b));
  };

  // a workspace must exist before it is used
  const need = (ws) => {
    if (!fs.existsSync(wdir(ws))) throw httpError(404, 'workspace not found');
    fs.mkdirSync(colDir(ws), { recursive: true });
  };

  // list every saved request recursively
  function walk(dir, base = '') {
    let out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = base ? base + '/' + e.name : e.name;
      if (e.isDirectory()) out = out.concat(walk(path.join(dir, e.name), rel));
      else if (e.name.endsWith('.json') && e.name !== '_folder.json') {
        const data = readJson(path.join(dir, e.name), null);
        if (data) out.push({ path: rel.replace(/\.json$/, ''), data });
      }
    }
    return out;
  }

  // collect folder level settings keyed by folder path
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

  // remove empty folders left behind, walking up to the collections root
  const prune = (ws, dir) => {
    const root = colDir(ws);
    while (dir.startsWith(root + path.sep)) {
      try {
        if (fs.readdirSync(dir).length) return;
        fs.rmdirSync(dir);
      } catch {
        return;
      }
      dir = path.dirname(dir);
    }
  };

  const reqFile = (ws, rel) => path.join(colDir(ws), ...reqParts(rel)) + '.json';

  return {
    teams: false,

    // workspaces (every workspace belongs to the local user)
    async listWorkspaces() {
      return names().map((n) => ({ id: n, name: n, role: 'owner' }));
    },
    async createWorkspace(_user, name) {
      const n = wsName(name);
      if (names().some((x) => x.toLowerCase() === n.toLowerCase())) throw httpError(409, 'workspace already exists');
      fs.mkdirSync(path.join(root, n, 'collections'), { recursive: true });
      return { id: n, name: n, role: 'owner' };
    },
    async renameWorkspace(ws, name) {
      const n = wsName(name);
      if (n !== ws && names().some((x) => x.toLowerCase() === n.toLowerCase())) throw httpError(409, 'workspace already exists');
      need(ws);
      fs.renameSync(wdir(ws), path.join(root, n));
      return { id: n, name: n };
    },
    async deleteWorkspace(ws) {
      if (names().length < 2) throw httpError(400, 'cannot delete the last workspace');
      need(ws);
      fs.rmSync(wdir(ws), { recursive: true, force: true });
    },

    // requests and folders
    async tree(ws) {
      need(ws);
      return walk(colDir(ws));
    },
    async folders(ws) {
      need(ws);
      return walkFolders(colDir(ws));
    },
    async putRequest(ws, rel, data) {
      need(ws);
      const file = reqFile(ws, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
      return path.relative(colDir(ws), file).split(path.sep).join('/').replace(/\.json$/, '');
    },
    async putRequests(ws, list) {
      for (const r of list) await this.putRequest(ws, r.path, r.data);
    },
    async delRequest(ws, rel) {
      need(ws);
      const file = reqFile(ws, rel);
      const had = fs.existsSync(file);
      fs.rmSync(file, { force: true });
      prune(ws, path.dirname(file));
      return had ? 1 : 0;
    },
    async delRequests(ws, paths) {
      for (const x of paths) await this.delRequest(ws, x);
    },
    // meta null removes the folder settings
    async putFolders(ws, list) {
      need(ws);
      for (const f of list) {
        const dir = path.join(colDir(ws), ...dirParts(f.path));
        if (f.meta) {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, '_folder.json'), JSON.stringify(f.meta, null, 2));
        } else {
          fs.rmSync(path.join(dir, '_folder.json'), { force: true });
          prune(ws, dir);
        }
      }
    },

    // environments
    async getEnv(ws) {
      need(ws);
      return readJson(envFile(ws), EMPTY_ENV());
    },
    async putEnv(ws, env) {
      need(ws);
      fs.writeFileSync(envFile(ws), JSON.stringify(env, null, 2));
    },

    // history
    async histList(ws) {
      need(ws);
      return readJson(histFile(ws), []).filter((e) => e.id && e.req && e.res).map(histSummary);
    },
    async histGet(ws, id) {
      need(ws);
      return readJson(histFile(ws), []).find((e) => e.id === id) || null;
    },
    async histPush(ws, entry) {
      need(ws);
      const hist = readJson(histFile(ws), []);
      hist.unshift(entry);
      fs.writeFileSync(histFile(ws), JSON.stringify(hist.slice(0, HIST_MAX)));
    },
    async histDel(ws, id) {
      need(ws);
      fs.writeFileSync(histFile(ws), JSON.stringify(id ? readJson(histFile(ws), []).filter((e) => e.id !== id) : []));
    },
  };
};
