// storage for tools outside the app (mcp server, route sync)
// LITEPOST_KEY: through a litepost server. otherwise straight to the storage of the app
require('./env');

const { LITEPOST_URL, LITEPOST_KEY, LITEPOST_USER } = process.env;
const key = (LITEPOST_KEY || '').trim();
const store = key ? require('./store-http')((LITEPOST_URL || '').trim(), key) : require('./store').store;

// who is calling, the server works this out itself when a key is used
const email = (LITEPOST_USER || '').trim().toLowerCase();
const user = { email: email || 'local', name: 'Local' };

module.exports = { store, user };
