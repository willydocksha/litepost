// tiny .env loader (real environment variables win), no dependency needed
const fs = require('fs');
const path = require('path');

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
