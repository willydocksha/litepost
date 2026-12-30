#!/usr/bin/env node
// litepost mcp server over stdio, lets an ai assistant read and bulk edit a workspace
// LITEPOST_URL and LITEPOST_KEY: works through a litepost server, no database access needed
// otherwise reads the same storage as the app: DATABASE_URL (postgres) or WORKSPACE (files)
// in postgres mode set LITEPOST_USER to your account email, your workspace roles apply
const { store, user: USER } = require('./client');
const mcpHandler = require('./mcp-tools');

// database mode needs an account email
if (store.teams && USER.email === 'local') {
  console.error('litepost mcp: set LITEPOST_USER to your account email when DATABASE_URL is used');
  process.exit(1);
}

const handle = mcpHandler(store, USER);

// ---------- json-rpc over stdio ----------

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

// newline delimited messages from stdin
let buf = '';
let open = 0;
let ended = false;
const quit = () => ended && !open && process.exit(0);
async function onLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
  }
  open++;
  const out = await handle(msg);
  if (out) send(out);
  open--;
  quit();
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) onLine(line);
  }
});
// finish running calls before leaving
process.stdin.on('end', () => {
  ended = true;
  quit();
});
