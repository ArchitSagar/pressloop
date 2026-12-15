// Real-Chromium walk-through of the Gmail draft flow, the vendor tracker and the vendor confirm page, in demo mode.
//   npm run build -w @pressloop/web && (cd apps/web && npx vite preview --port 4174 &)
//   PLAYWRIGHT_PATH=/opt/node-tools/node_modules/playwright node tools/verify-drafts.cjs http://localhost:4174 /path/for/screenshots
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const fs = require('node:fs');

const base = process.argv[2] || 'http://localhost:4174';
const out = process.argv[3] || '/tmp/drafts-shots';
fs.mkdirSync(out, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  for (const [label, width, height, scheme] of [['360', 360, 740, 'light'], ['1280', 1280, 800, 'light']]) {
    const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: 'reduce', permissions: ['clipboard-read'] });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(base + '/?demo');
    await page.waitForSelector('h1');

    // quote emails become Gmail drafts
    await page.goto(base + '/?demo#po/BTPO260005');
    await page.getByRole('button', { name: 'Send quote requests' }).click();
    check(`${label}: quote dialog offers Create Gmail drafts`, await page.getByRole('button', { name: /Create \d+ Gmail drafts?/ }).isVisible());
    await page.screenshot({ path: `${out}/quote-dialog-${label}.png` });
    await page.getByRole('button', { name: /Create \d+ Gmail drafts?/ }).click();
    await page.goto(base + '/?demo#today');
    await page.waitForTimeout(300);

    // tracker from the Vendors page
    await page.goto(base + '/?demo#vendors');
    await page.getByRole('button', { name: /Send tracker to ALPHA CARTONS/ }).click();
    await page.waitForSelector('.trk-list');
    check(`${label}: tracker dialog lists next steps`, (await page.locator('.trk-list li').count()) === 2);
    check(`${label}: tracker dialog no horizontal overflow`, (await overflow(page)) <= 0);
    await page.screenshot({ path: `${out}/tracker-dialog-${label}.png` });
    await page.getByRole('button', { name: 'Prepare WhatsApp link' }).click();
    await page.waitForSelector('#wam');
    const text = await page.locator('#wam').inputValue();
    check(`${label}: WhatsApp text has exactly one link`, (text.match(/https?:\/\//g) || []).length === 1, text);
    check(`${label}: WhatsApp text shows no customer name or rates`, !/biodeal|rate/i.test(text));
    await page.screenshot({ path: `${out}/whatsapp-ready-${label}.png` });
    const wa = await page.getByRole('link', { name: /Open WhatsApp chat/ }).getAttribute('href');
    check(`${label}: wa.me link carries the text`, wa.startsWith('https://wa.me/') && decodeURIComponent(wa.split('text=')[1]) === text, wa.slice(0, 60));
    const sessionUrl = text.match(/https?:\/\/\S+/)[0];
    await page.getByRole('button', { name: 'Make Gmail draft' }).click();
    await page.waitForTimeout(400);
    await page.goto(base + '/?demo#today');
    await page.waitForSelector('.obx');
    check(`${label}: Today lists the emails in Gmail drafts`, (await page.locator('.obx-list li').count()) >= 2);
    check(`${label}: Today no horizontal overflow`, (await overflow(page)) <= 0);
    await page.screenshot({ path: `${out}/today-outbox-${label}.png` });
    await page.waitForTimeout(4600); // the demo bridge settles a pending change after 4 seconds
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // what happens when the owner comes back to the app
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /Review email to alpha@example.test/ }).first().click();
    await page.waitForSelector('.obx-prev');
    check(`${label}: draft is now in Gmail`, await page.getByText('Draft in Gmail').first().isVisible());
    check(`${label}: preview is a sandboxed iframe`, (await page.locator('iframe.obx-prev').getAttribute('sandbox')) === '');
    check(`${label}: Open in Gmail link is shown`, await page.getByRole('link', { name: /Open in Gmail/ }).isVisible());
    check(`${label}: outbox dialog no horizontal overflow`, (await overflow(page)) <= 0);
    await page.screenshot({ path: `${out}/outbox-dialog-${label}.png` });
    await page.getByRole('button', { name: 'Send from Gmail' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('button', { name: /Review email to alpha@example.test/ }).first().click();
    check(`${label}: after Send the email says Sending and offers Undo`, (await page.getByText('Sending', { exact: true }).first().isVisible()) && (await page.getByRole('button', { name: 'Undo send' }).isVisible()));
    await page.screenshot({ path: `${out}/outbox-sending-${label}.png` });
    await page.getByRole('button', { name: 'Undo send' }).click();
    await page.waitForTimeout(300);
    await page.keyboard.press('Escape');

    // the vendor opens the session link: GET only loads the page and records nothing
    const vp = await ctx.newPage();
    await vp.goto(sessionUrl);
    await vp.waitForSelector('.vp-btn');
    const before = await vp.evaluate(() => localStorage.getItem('pl-demo-vendor-steps'));
    check(`${label}: opening the vendor link records nothing`, before === null);
    check(`${label}: vendor page shows no customer name or rates`, !/biodeal|rate|₹/i.test(await vp.locator('main').innerText()));
    check(`${label}: vendor page no horizontal overflow`, (await overflow(vp)) <= 0);
    await vp.screenshot({ path: `${out}/vendor-session-${label}.png` });
    await vp.locator('.vp-btn').first().click();
    await vp.waitForSelector('.vp-msg.ok');
    check(`${label}: confirm records the step with a date`, /recorded on/.test(await vp.locator('.vp-msg.ok').innerText()));
    await vp.screenshot({ path: `${out}/vendor-recorded-${label}.png` });
    await vp.reload();
    await vp.waitForSelector('.vp-btn');
    const steps = JSON.parse(await vp.evaluate(() => localStorage.getItem('pl-demo-vendor-steps')));
    check(`${label}: a reload does not record a second step`, Object.values(steps).flatMap((s) => Object.keys(s)).length === 1);

    // a one-step email link: one confirm, then spent
    await vp.goto(base + '/v/AAAAAAAAAAAAAAAAAAAAAA');
    await vp.waitForSelector('.vp-msg.bad');
    check(`${label}: an unknown link is refused politely`, /not valid/.test(await vp.locator('.vp-msg.bad').innerText()));
    await vp.screenshot({ path: `${out}/vendor-invalid-${label}.png` });
    check(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  await browser.close();
  console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})();
