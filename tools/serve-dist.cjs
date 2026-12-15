// Static server for apps/web/dist that applies dist/_headers the way Cloudflare does: every matching rule applies,
// a repeated header is joined with ", ", and "! Name" removes a header set by an earlier rule. Unknown paths get
// index.html (single-page app). Usage: node tools/serve-dist.cjs [port] [dir]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const port = Number(process.argv[2] || 4175);
const dir = path.resolve(process.argv[3] || path.join(__dirname, '../apps/web/dist'));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

function parseHeaders(text) {
  const rules = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { rules.push({ re: new RegExp('^' + line.trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'), set: [] }); continue; }
    const t = line.trim();
    if (t.startsWith('!')) rules.at(-1).set.push({ remove: t.slice(1).trim().toLowerCase() });
    else { const i = t.indexOf(':'); rules.at(-1).set.push({ name: t.slice(0, i).trim(), value: t.slice(i + 1).trim() }); }
  }
  return rules;
}

const rules = parseHeaders(fs.readFileSync(path.join(dir, '_headers'), 'utf8'));
function headersFor(p) {
  const out = new Map();
  for (const r of rules) {
    if (!r.re.test(p)) continue;
    for (const h of r.set) {
      if (h.remove) { out.delete(h.remove); continue; }
      const k = h.name.toLowerCase();
      out.set(k, out.has(k) ? `${out.get(k)}, ${h.value}` : h.value);
    }
  }
  return out;
}

http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(dir, p === '/' ? 'index.html' : p);
  if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dir, 'index.html');
  const headers = headersFor(p);
  if (!headers.has('content-type')) headers.set('content-type', types[path.extname(file)] || 'application/octet-stream');
  res.writeHead(200, Object.fromEntries(headers));
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`serving ${dir} on http://localhost:${port}`));
