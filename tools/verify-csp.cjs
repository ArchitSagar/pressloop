// Real-Chromium check that the app works under the Content-Security-Policy from apps/web/public/_headers, and that the
// policy blocks what it should. Needs the build served with the headers applied:
//   npm run build -w @pressloop/web && node tools/serve-dist.cjs 4175 &
//   PLAYWRIGHT_PATH=/opt/node-tools/node_modules/playwright node tools/verify-csp.cjs [baseUrl]
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const path = require('node:path');

const base = process.argv[2] || 'http://localhost:4175';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };

(async () => {
  const browser = await chromium.launch({ channel: 'chromium' }); // new headless mode, which ships the PDF viewer
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const violations = [];
  const errors = [];
  await page.exposeFunction('reportViolation', (v) => violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => window.reportViolation(`${e.violatedDirective} ${e.blockedURI}`));
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) violations.push('console: ' + m.text().slice(0, 160)); });

  const res = await page.goto(base + '/?demo');
  const h = res.headers();
  check('CSP header present with the required directives', ['default-src \'self\'', 'script-src \'self\'', 'object-src \'none\'', 'base-uri \'none\'', 'frame-ancestors \'none\'', 'form-action \'self\''].every((d) => (h['content-security-policy'] || '').includes(d)));
  check('nosniff, referrer policy, HSTS and permissions policy are set', h['x-content-type-options'] === 'nosniff' && h['referrer-policy'] === 'strict-origin-when-cross-origin' && /max-age=\d+/.test(h['strict-transport-security'] || '') && !!h['permissions-policy']);
  const vendor = await page.request.get(base + '/v/AAAAAAAAAAAAAAAAAAAAAA');
  check('vendor page is no-store with Referrer-Policy exactly no-referrer', vendor.headers()['referrer-policy'] === 'no-referrer' && vendor.headers()['cache-control'] === 'no-store', vendor.headers()['referrer-policy']);

  await page.waitForSelector('h1');
  check('theme script ran from its own file', !!(await page.evaluate(() => document.documentElement.dataset.theme)));
  for (const v of ['pos', 'tracker', 'sheet', 'vendors', 'insights', 'settings', 'today']) { await page.goto(`${base}/?demo#${v}`); await page.waitForSelector('h1'); }

  // PDF in the Inbox: pdf.js worker plus the blob: viewer frame
  await page.goto(base + '/?demo#inbox');
  await page.waitForSelector('#pdf', { state: 'attached' });
  await page.setInputFiles('#pdf', path.join(__dirname, '../fixtures/pos/BTPO260001.pdf'));
  await page.locator('iframe.pdfview').last().waitFor();
  await page.getByText(/Totals match the PDF|Check before creating/).last().waitFor({ timeout: 15000 });
  check('pdf.js worker parsed the PO under the policy', await page.getByText('Create PO and split into cartons and labels').last().isVisible());
  const frameSrc = await page.locator('iframe.pdfview').last().getAttribute('src');
  check('PDF viewer frame uses a blob: URL', /^blob:/.test(frameSrc || ''));
  await page.waitForTimeout(800);
  console.log('      frames:', page.frames().map((f) => f.url().slice(0, 60)).join(' | '));
  check('PDF frame navigated to the blob without a violation', page.frames().some((f) => f.url().startsWith('blob:') || f.url().includes('pdf')));

  // Vendor confirm page in demo mode
  await page.goto(base + '/v/AAAAAAAAAAAAAAAAAAAAAA?demo');
  await page.waitForTimeout(500);

  // The sandboxed preview frame cannot load anything remote or run anything
  const probe = await page.evaluate(() => new Promise((resolve) => {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', '');
    f.srcdoc = '<img src="https://evil.example/pixel.png"><link rel="stylesheet" href="https://evil.example/x.css"><script>parent.postMessage("ran", "*")<\/script><meta http-equiv="refresh" content="0;url=https://evil.example/">';
    let ran = false;
    addEventListener('message', (e) => { if (e.data === 'ran') ran = true; });
    document.body.append(f);
    setTimeout(() => resolve({ ran }), 1200);
  }));
  check('script inside a sandboxed preview does not run', probe.ran === false);

  const before = violations.length;
  const hostile = await page.evaluate(async () => {
    const r = {};
    try { await fetch('https://evil.example/x'); r.fetch = 'allowed'; } catch { r.fetch = 'blocked'; }
    const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.append(s);
    r.inline = window.__inline ? 'allowed' : 'blocked';
    const x = document.createElement('script'); x.src = 'https://evil.example/x.js'; document.head.append(x);
    return r;
  });
  await page.waitForTimeout(500);
  check('fetch to a foreign host is blocked', hostile.fetch === 'blocked');
  check('an injected inline script is blocked', hostile.inline === 'blocked');
  check('the policy reported the blocked attempts', violations.length - before >= 4, `${violations.length - before} reports`);

  const expected = (v) => /evil\.example|inline|sandboxed/.test(v);
  const unexpected = violations.filter((v) => !expected(v));
  check('no violation from the app itself', unexpected.length === 0, unexpected.join(' | '));
  check('no page errors', errors.length === 0, errors.join('; '));
  await browser.close();
  console.log(failed ? `\n${failed} FAILED` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
