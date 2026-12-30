// postgres storage: accounts, workspaces with members, collections, envs and history
const { HIST_MAX, histSummary, reqParts, dirParts, wsName, httpError, EMPTY_ENV } = require('./util');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ['owner', 'editor', 'viewer'];

module.exports = function pgStore(url) {
  // postgres.js is only loaded in database mode, file mode stays dependency free
  const m = require('postgres');
  const postgres = m.default || m;
  // prepare false is required by the supabase transaction pooler
  const sql = postgres(url, { max: 3, prepare: false, ssl: 'require', idle_timeout: 20, connect_timeout: 15, onnotice: () => {} });

  // create tables once per process
  let ready = null;
  const init = () =>
    // all tables in one round trip (simple protocol allows several statements)
    (ready ||= (async () => {
      await sql.unsafe(`
        create table if not exists users (
          id uuid primary key default gen_random_uuid(), email text unique not null, name text not null default '',
          pass_hash text not null, failed int not null default 0, locked_until timestamptz, created_at timestamptz not null default now());
        create table if not exists workspaces (
          id uuid primary key default gen_random_uuid(), name text not null, created_at timestamptz not null default now());
        create table if not exists members (
          ws uuid not null references workspaces(id) on delete cascade, email text not null,
          role text not null check (role in ('owner','editor','viewer')), primary key (ws, email));
        create index if not exists members_email on members (email);
        create table if not exists requests (
          ws uuid not null references workspaces(id) on delete cascade, path text not null, data jsonb not null, primary key (ws, path));
        create table if not exists folders (
          ws uuid not null references workspaces(id) on delete cascade, path text not null, meta jsonb not null, primary key (ws, path));
        create table if not exists envs (
          ws uuid primary key references workspaces(id) on delete cascade, data jsonb not null);
        create table if not exists history (
          id text primary key, ws uuid not null references workspaces(id) on delete cascade, at bigint not null, sum jsonb not null, entry jsonb not null);
        create index if not exists history_ws_at on history (ws, at desc);
        create table if not exists api_keys (
          id uuid primary key default gen_random_uuid(), user_id uuid not null references users(id) on delete cascade,
          name text not null, hash text unique not null, hint text not null,
          ws uuid references workspaces(id) on delete cascade, created_at timestamptz not null default now(), last_used_at timestamptz);
        create index if not exists api_keys_user on api_keys (user_id);
        -- hides the tables from the public data api of supabase, the app connects as their owner and is not affected
        do $$ declare t regclass; begin
          for t in select oid from pg_class where not relrowsecurity
            and oid = any (array['users','workspaces','members','requests','folders','envs','history','api_keys']::regclass[]) loop
            execute format('alter table %s enable row level security', t);
          end loop;
        end $$;
      `).simple();
    })().catch((e) => {
      ready = null;
      throw e;
    }));

  // workspace ids come from the client, reject anything that is not a uuid
  const id = (ws) => {
    if (!UUID.test(String(ws))) throw httpError(404, 'workspace not found');
    return ws;
  };
  const chunks = (arr, n = 200) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

  return {
    teams: true,
    sql,

    // ---------- users ----------
    async userCount() {
      await init();
      return (await sql`select count(*)::int as n from users`)[0].n;
    },
    async userByEmail(email) {
      await init();
      return (await sql`select * from users where email = ${email}`)[0] || null;
    },
    async userById(uid) {
      await init();
      if (!UUID.test(String(uid))) return null;
      return (await sql`select id, email, name from users where id = ${uid}`)[0] || null;
    },
    async createUser({ email, name, passHash }) {
      await init();
      return (await sql`insert into users (email, name, pass_hash) values (${email}, ${name}, ${passHash}) returning id, email, name`)[0];
    },
    // is this email invited to any workspace
    async hasInvite(email) {
      await init();
      return (await sql`select 1 from members where email = ${email} limit 1`).length > 0;
    },
    // failed login counter, locks the account for 5 minutes after 5 failures
    async loginFailed(uid) {
      await sql`update users set
        failed = case when failed + 1 >= 5 then 0 else failed + 1 end,
        locked_until = case when failed + 1 >= 5 then now() + interval '5 minutes' else locked_until end
        where id = ${uid}`;
    },
    async loginOk(uid) {
      await sql`update users set failed = 0, locked_until = null where id = ${uid}`;
    },
    async setPassword(uid, passHash) {
      await sql`update users set pass_hash = ${passHash} where id = ${uid}`;
    },

    // ---------- api keys ----------
    // only the hash is stored, ws null means every workspace of the user
    async createKey(user, { name, hash, hint, ws }) {
      await init();
      return (await sql`insert into api_keys (user_id, name, hash, hint, ws) values (${user.id}, ${name}, ${hash}, ${hint}, ${ws ? id(ws) : null})
        returning id, name, hint, ws, created_at`)[0];
    },
    async listKeys(user) {
      await init();
      return sql`select k.id, k.name, k.hint, k.ws, w.name as ws_name, k.created_at, k.last_used_at
        from api_keys k left join workspaces w on w.id = k.ws where k.user_id = ${user.id} order by k.created_at desc`;
    },
    async deleteKey(user, kid) {
      await init();
      if (!UUID.test(String(kid))) return 0;
      return (await sql`delete from api_keys where id = ${kid} and user_id = ${user.id} returning id`).length;
    },
    // owner of a key, also remembers when it was last used
    async userByKey(hash) {
      await init();
      const r = (await sql`update api_keys k set last_used_at = now() from users u where k.hash = ${hash} and u.id = k.user_id
        returning u.id, u.email, u.name, k.ws`)[0];
      return r ? { id: r.id, email: r.email, name: r.name, keyWs: r.ws } : null;
    },

    // ---------- workspaces ----------
    async listWorkspaces(user) {
      await init();
      // a key may be limited to one workspace
      return sql`select w.id, w.name, m.role from members m join workspaces w on w.id = m.ws
        where m.email = ${user.email} ${user.keyWs ? sql`and w.id = ${user.keyWs}` : sql``} order by lower(w.name)`;
    },
    // role of a user in a workspace, null when not a member
    async roleOf(ws, user) {
      await init();
      if (!UUID.test(String(ws)) || (user.keyWs && user.keyWs !== String(ws).toLowerCase())) return null;
      return (await sql`select role from members where ws = ${ws} and email = ${user.email}`)[0]?.role || null;
    },
    async createWorkspace(user, name) {
      await init();
      const n = wsName(name);
      return sql.begin(async (tx) => {
        const w = (await tx`insert into workspaces (name) values (${n}) returning id, name`)[0];
        await tx`insert into members (ws, email, role) values (${w.id}, ${user.email}, 'owner')`;
        return { ...w, role: 'owner' };
      });
    },
    async renameWorkspace(ws, name) {
      await init();
      const n = wsName(name);
      await sql`update workspaces set name = ${n} where id = ${id(ws)}`;
      return { id: ws, name: n };
    },
    async deleteWorkspace(ws) {
      await init();
      await sql`delete from workspaces where id = ${id(ws)}`;
    },

    // ---------- members ----------
    async listMembers(ws) {
      await init();
      return sql`select m.email, m.role, coalesce(u.name, '') as name, (u.id is not null) as joined
        from members m left join users u on u.email = m.email where m.ws = ${id(ws)}
        order by case m.role when 'owner' then 0 when 'editor' then 1 else 2 end, m.email`;
    },
    // add or change a member by email, they may not have an account yet
    async setMember(ws, email, role) {
      await init();
      if (!ROLES.includes(role)) throw httpError(400, 'invalid role');
      const cur = (await sql`select role from members where ws = ${id(ws)} and email = ${email}`)[0];
      if (cur?.role === 'owner' && role !== 'owner') await this.assertOtherOwner(ws, email);
      await sql`insert into members (ws, email, role) values (${ws}, ${email}, ${role})
        on conflict (ws, email) do update set role = excluded.role`;
    },
    async removeMember(ws, email) {
      await init();
      const cur = (await sql`select role from members where ws = ${id(ws)} and email = ${email}`)[0];
      if (cur?.role === 'owner') await this.assertOtherOwner(ws, email);
      await sql`delete from members where ws = ${ws} and email = ${email}`;
    },
    // a workspace must always keep at least one owner
    async assertOtherOwner(ws, email) {
      const n = (await sql`select count(*)::int as n from members where ws = ${ws} and role = 'owner' and email <> ${email}`)[0].n;
      if (!n) throw httpError(400, 'a workspace needs at least one owner');
    },

    // ---------- requests and folders ----------
    async tree(ws) {
      await init();
      return sql`select path, data from requests where ws = ${id(ws)} order by path`;
    },
    async folders(ws) {
      await init();
      const out = {};
      for (const r of await sql`select path, meta from folders where ws = ${id(ws)}`) out[r.path] = r.meta;
      return out;
    },
    async putRequest(ws, rel, data) {
      const p = reqParts(rel).join('/');
      await this.putRequests(ws, [{ path: p, data }]);
      return p;
    },
    async putRequests(ws, list) {
      await init();
      id(ws);
      // last write wins when a path repeats inside one batch
      const rows = [...new Map(list.map((r) => [reqParts(r.path).join('/'), r.data])).entries()];
      for (const part of chunks(rows)) {
        await sql`insert into requests ${sql(part.map(([path, data]) => ({ ws, path, data: sql.json(data) })), 'ws', 'path', 'data')}
          on conflict (ws, path) do update set data = excluded.data`;
      }
    },
    async delRequest(ws, rel) {
      await init();
      // match the path exactly as listed too, in case it was stored before cleaning rules
      const raw = String(rel || '');
      const rows = await sql`delete from requests where ws = ${id(ws)} and path in ${sql([...new Set([raw, reqParts(rel).join('/')])])} returning path`;
      return rows.length;
    },
    async delRequests(ws, paths) {
      await init();
      id(ws);
      for (const part of chunks(paths.map((x) => reqParts(x).join('/')), 500)) await sql`delete from requests where ws = ${ws} and path in ${sql(part)}`;
    },
    // meta null removes the folder settings
    async putFolders(ws, list) {
      await init();
      id(ws);
      const set = list.filter((f) => f.meta).map((f) => ({ ws, path: dirParts(f.path).join('/'), meta: sql.json(f.meta) }));
      const del = list.filter((f) => !f.meta).map((f) => dirParts(f.path).join('/'));
      for (const part of chunks(set)) {
        await sql`insert into folders ${sql(part, 'ws', 'path', 'meta')} on conflict (ws, path) do update set meta = excluded.meta`;
      }
      for (const part of chunks(del, 500)) await sql`delete from folders where ws = ${ws} and path in ${sql(part)}`;
    },

    // ---------- environments ----------
    async getEnv(ws) {
      await init();
      return (await sql`select data from envs where ws = ${id(ws)}`)[0]?.data || EMPTY_ENV();
    },
    async putEnv(ws, env) {
      await init();
      await sql`insert into envs (ws, data) values (${id(ws)}, ${sql.json(env)}) on conflict (ws) do update set data = excluded.data`;
    },

    // ---------- history ----------
    async histList(ws) {
      await init();
      return (await sql`select sum from history where ws = ${id(ws)} order by at desc limit ${HIST_MAX}`).map((r) => r.sum);
    },
    async histGet(ws, hid) {
      await init();
      return (await sql`select entry from history where ws = ${id(ws)} and id = ${hid}`)[0]?.entry || null;
    },
    async histPush(ws, entry) {
      await init();
      // insert and trim in one round trip: the delete does not see the new row, so it keeps the newest HIST_MAX - 1 old ones
      await sql`with ins as (
          insert into history (id, ws, at, sum, entry) values (${entry.id}, ${id(ws)}, ${entry.at}, ${sql.json(histSummary(entry))}, ${sql.json(entry)})
        )
        delete from history where ws = ${ws} and id not in (select id from history where ws = ${ws} order by at desc limit ${HIST_MAX - 1})`;
    },
    async histDel(ws, hid) {
      await init();
      if (hid) await sql`delete from history where ws = ${id(ws)} and id = ${hid}`;
      else await sql`delete from history where ws = ${id(ws)}`;
    },

    async close() {
      await sql.end({ timeout: 2 });
    },
  };
};
