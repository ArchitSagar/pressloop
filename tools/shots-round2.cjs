// Screenshots for the round 2 owner-feedback pass, in demo mode, 360 and 1280, light and dark.
//   npm run build -w @pressloop/web && (cd apps/web && npx vite preview --port 4174 &)
//   PLAYWRIGHT_PATH=/opt/node-tools/node_modules/playwright node tools/shots-round2.cjs http://localhost:4174 /out/dir
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const fs = require('node:fs');

const base = process.argv[2] || 'http://localhost:4174';
const out = process.argv[3] || '/tmp/round2';
fs.mkdirSync(out, { recursive: true });
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const log = [];

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  for (const [w, h] of [[360, 740], [1280, 800]]) {
    for (const theme of ['light', 'dark']) {
      const tag = `${w}-${theme}`;
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, hasTouch: w < 800, isMobile: w < 800, deviceScaleFactor: w < 800 ? 2 : 1 });
      await ctx.addInitScript((t) => { try { localStorage.setItem('pl-theme', t); sessionStorage.setItem('pl-intro', '1'); } catch { /* */ } }, theme);
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text()); });
      const shot = async (name, opts = {}) => { await page.waitForTimeout(250); await page.screenshot({ path: `${out}/${name}-${tag}.png`, ...opts }); log.push(`${name}-${tag}.png overflow=${await overflow(page)}`); };

      await page.goto(base + '/?demo#today');
      await page.waitForSelector('h1');
      await shot('today', { fullPage: true });
      const k = page.locator('.kpis');
      await k.scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      await k.screenshot({ path: `${out}/kpis-${tag}.png` });
      if (w > 800) {
        await page.locator('.kpi').nth(1).hover();
        await page.waitForTimeout(250);
        await k.screenshot({ path: `${out}/kpis-hover-${tag}.png` });
        await page.keyboard.press('Tab');
        await page.locator('.kpi').nth(2).focus();
        await page.waitForTimeout(100);
        await k.screenshot({ path: `${out}/kpis-focus-${tag}.png` });
      }

      await page.goto(base + '/?demo#pos');
      await page.waitForSelector('h1');
      await shot('pos');
      if (w > 800) {
        const all = page.locator('main .chip[aria-pressed=true]').first();
        await all.hover();
        await shot('pos-hover-selected');
      }

      await page.goto(base + '/?demo#settings');
      await page.waitForSelector('h1');
      await shot('settings', { fullPage: true });

      // outbox: a tracker email waiting in Gmail drafts
      await page.goto(base + '/?demo#vendors');
      await page.getByRole('button', { name: /Send tracker to ALPHA CARTONS/ }).click();
      await page.waitForSelector('.trk-list');
      await page.getByRole('button', { name: 'Prepare WhatsApp link' }).click();
      await page.waitForSelector('#wam');
      const sessionUrl = (await page.locator('#wam').inputValue()).match(/https?:\/\/\S+/)[0];
      await page.getByRole('button', { name: 'Make Gmail draft' }).click();
      await page.waitForTimeout(400);
      await page.goto(base + '/?demo#today');
      await page.waitForSelector('.obx');
      await page.getByRole('button', { name: /Review email to/ }).first().click();
      await page.waitForSelector('.obx-prev');
      await shot('outbox-dialog');
      await page.keyboard.press('Escape');

      const vp = await ctx.newPage();
      vp.on('pageerror', (e) => errors.push('vendor: ' + e.message));
      await vp.goto(sessionUrl);
      await vp.waitForSelector('.vp-card');
      await vp.waitForTimeout(250);
      await vp.screenshot({ path: `${out}/vendor-${tag}.png`, fullPage: true });
      log.push(`vendor-${tag}.png overflow=${await overflow(vp)}`);
      const btn = vp.locator('.vp-btn').first();
      if (await btn.count()) {
        await btn.click();
        await vp.waitForSelector('.vp-msg.ok, .vp-ok');
        await vp.waitForTimeout(300);
        await vp.screenshot({ path: `${out}/vendor-recorded-${tag}.png`, fullPage: true });
      }
      log.push(`${tag} errors: ${errors.length ? errors.join(' | ') : 'none'}`);
      await ctx.close();
    }
  }
  await browser.close();
  console.log(log.join('\n'));
})();
