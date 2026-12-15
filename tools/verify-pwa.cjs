// Real-Chromium check of the PWA against `vite preview`. Usage:
//   npm run build -w @pressloop/web && (cd apps/web && npx vite preview --port 4173 &)
//   PLAYWRIGHT_PATH=/path/to/node_modules/playwright node tools/verify-pwa.cjs [baseUrl]
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const base = process.argv[2] || 'http://localhost:4173';
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };

(async () => {
  // Installability is only evaluated outside incognito, and the old headless mode is not treated as incognito.
  const legacy = await chromium.launch();
  const lp = await (await legacy.newContext()).newPage();
  await lp.goto(base + '/?demo');
  await lp.evaluate(() => navigator.serviceWorker.ready);
  const lc = await lp.context().newCDPSession(lp);
  const { installabilityErrors } = await lc.send('Page.getInstallabilityErrors');
  check('Chromium reports no installability errors', installabilityErrors.length === 0, JSON.stringify(installabilityErrors));
  await legacy.close();

  const browser = await chromium.launch({ channel: 'chromium' }); // new headless mode: the old one cannot grant notification permission
  const ctx = await browser.newContext();
  await ctx.grantPermissions(['notifications'], { origin: base });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base + '/?demo');

  const reg = await page.evaluate(async () => {
    const r = await navigator.serviceWorker.ready;
    for (let i = 0; i < 40 && r.active.state !== 'activated'; i++) await new Promise((res) => setTimeout(res, 100));
    return { scope: r.scope, active: r.active && r.active.state, script: r.active && r.active.scriptURL };
  });
  check('service worker ready and active', reg.active === 'activated', JSON.stringify(reg));
  check('service worker scope is the origin root', reg.scope === base + '/');

  const client = await ctx.newCDPSession(page);
  const { url: manifestUrl, errors: mErrors, data } = await client.send('Page.getAppManifest');
  const m = JSON.parse(data);
  check('manifest loads without errors', mErrors.length === 0, JSON.stringify(mErrors));
  for (const f of ['id', 'name', 'short_name', 'description', 'lang', 'start_url', 'scope', 'display', 'theme_color', 'background_color']) check(`manifest.${f}`, !!m[f], String(m[f]));
  check('manifest standalone display', m.display === 'standalone');
  check('manifest icons include 192, 512 and maskable', ['192x192', '512x512'].every((s) => m.icons.some((i) => i.sizes === s)) && m.icons.some((i) => i.purpose === 'maskable'));
  check('manifest has narrow and wide screenshots', ['narrow', 'wide'].every((f) => (m.screenshots || []).some((s) => s.form_factor === f)));
  for (const s of m.screenshots || []) {
    const r = await page.request.get(new URL(s.src, manifestUrl).href);
    check(`screenshot ${s.src} served`, r.ok() && /image\/png/.test(r.headers()['content-type'] || ''));
  }

  const sw = await page.request.get(base + '/sw.js');
  check('sw.js served as javascript', /javascript/.test(sw.headers()['content-type'] || ''));
  const mf = await page.request.get(base + '/manifest.webmanifest');
  console.log('INFO  manifest content-type:', mf.headers()['content-type'], '| sw cache-control:', sw.headers()['cache-control'], '(_headers applies on Cloudflare only)');

  // Simulated push: deliver a push message to the worker and read back what it showed.
  const payload = { title: 'New PO received', body: 'PO 4500 from Biodeal', url: '/#inbox', tag: 'po:test', type: 'new_po' };
  const registered = new Promise((resolve) => { client.on('ServiceWorker.workerRegistrationUpdated', (e) => resolve(e.registrations)); });
  await client.send('ServiceWorker.enable');
  const versions = await registered;
  const regId = versions.find((r) => r.scopeURL === base + '/').registrationId;
  await client.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId: regId, data: JSON.stringify(payload) });
  const shown = await page.evaluate(async () => {
    const r = await navigator.serviceWorker.ready;
    for (let i = 0; i < 20; i++) {
      const list = await r.getNotifications();
      if (list.length) return list.map((n) => ({ title: n.title, body: n.body, tag: n.tag, url: n.data && n.data.url, icon: n.icon.replace(location.origin, '') }));
      await new Promise((res) => setTimeout(res, 150));
    }
    return [];
  });
  check('push event shows a notification', shown.length === 1 && shown[0].title === payload.title && shown[0].body === payload.body && shown[0].tag === payload.tag, JSON.stringify(shown));
  check('notification carries the deep link', shown[0] && shown[0].url === '/#inbox');

  // A hostile url in the payload must fall back to Today. Backslash and tab variants are what browsers read as "//host".
  const hostile = {
    absolute: 'https://evil.example/', protocolRelative: '//evil.example/', backslash: '/\\evil.example/', slashBackslash: '/\\/evil.example/',
    tab: '/\t/evil.example/', newline: '/\n/evil.example/', leadingTab: '\t//evil.example/', dotdot: '/../..//evil.example/', script: 'javascript:alert(1)',
  };
  for (const [name, url] of Object.entries(hostile)) {
    await client.send('ServiceWorker.deliverPushMessage', { origin: base, registrationId: regId, data: JSON.stringify({ title: 'x', body: 'y', url, tag: 'evil-' + name }) });
    const shownUrl = await page.evaluate(async (tag) => {
      const r = await navigator.serviceWorker.ready;
      for (let i = 0; i < 20; i++) {
        const n = (await r.getNotifications({ tag }))[0];
        if (n) return n.data.url;
        await new Promise((res) => setTimeout(res, 150));
      }
      return null;
    }, 'evil-' + name);
    check(`hostile url "${name}" in a push is replaced by /#today`, shownUrl === '/#today', String(shownUrl));
  }

  // Only the home page may be stored as the shell, whatever else is opened under the worker.
  await page.goto(base + '/v/AAAAAAAAAAAAAAAAAAAAAA');
  await page.goto(base + '/some/other/page');
  await page.goto(base + '/?demo');
  const shellKeys = await page.evaluate(async () => (await (await caches.open('pl-shell-v1')).keys()).map((r) => new URL(r.url).pathname + new URL(r.url).search));
  check('shell cache holds only the home page', shellKeys.length === 1 && shellKeys[0] === '/', JSON.stringify(shellKeys));

  // Offline: the shell still opens. One online visit under the worker's control fills the asset cache first.
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.waitForTimeout(500);
  await ctx.setOffline(true);
  const off = await ctx.newPage();
  const resp = await off.goto(base + '/?demo').catch((e) => ({ error: e.message }));
  const text = resp && resp.error ? resp.error : await off.locator('#root').innerText().catch(() => '');
  check('shell opens offline from the cache', !(resp && resp.error) && text.includes('PressLoop'), text.slice(0, 60).replace(/\n/g, ' '));
  await ctx.setOffline(false);

  check('no page errors', errors.length === 0, errors.join('; '));
  await browser.close();
  const failed = checks.filter((x) => !x).length;
  console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
