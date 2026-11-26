// vercel entry: every /api/* request goes through the same handler as the local server
module.exports = require('../server').handler;
