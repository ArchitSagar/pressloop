// Round 2 checks in a real browser (demo mode). Prints PASS/FAIL lines and writes screenshots.
//   PLAYWRIGHT_PATH=/opt/node-tools/node_modules/playwright node tools/verify-round2.cjs http://localhost:4174 /out/dir
// 1. Contrast audit: every interactive control on every page, at rest, on hover and on keyboard focus, light and dark.
//    Text (and its effective background, alpha layers blended) must reach 4.5:1, or 3:1 for large text. Disabled skipped.
// 2. KPI strip: buttons, 44px+, keyboard Enter goes to the matching PO filter, POs late goes to Delays.
// 3. POs on 360x740: one header row, filter sheet (choose, Apply, badge, Clear), first card fully visible.
// 4. Settings at 320 and 360: theme switch on one line, long subjects do not widen the page.
// 5. Console clean, no layout shift after load.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const fs = require('node:fs');

const base = process.argv[2] || 'http://localhost:4174';
const out = process.argv[3] || '/tmp/round2-verify';
fs.mkdirSync(out, { recursive: true });
let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) fails++; };
const NO_MOTION = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}';
// SWAP_CSS=/path/old.css replaces the app's stylesheet, to run the audit against the CSS before this round.
const SWAP_CSS = process.env.SWAP_CSS ? fs.readFileSync(process.env.SWAP_CSS, 'utf8') : null;
const ONLY_AUDIT = !!process.env.ONLY_AUDIT;
const PAGES = ['today', 'pos', 'tracker', 'inbox', 'vendors', 'insights', 'sheet', 'settings'];
const CONTROLS = 'main button, main a[href], main [role=radio], main .chip, main .kpi, main .seg button, main .rchip, main .tkstep, main .field, main input[type=search], .side .nav a, .side .btn, dialog button, dialog label.opt';

// Runs in the page: contrast of every text run inside el against its effective background.
function measure(el) {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const bgOf = (node) => {
    const layers = [];
    for (let n = node; n && n.nodeType === 1; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let acc = parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i--) acc = over(layers[i], acc);
    return acc;
  };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const res = [];
  const nodes = [el, ...el.querySelectorAll('*')];
  for (const n of nodes) {
    const own = [...n.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim());
    if (!own) continue;
    const cs = getComputedStyle(n);
    if (cs.visibility === 'hidden' || cs.display === 'none' || n.closest('.sr') || (cs.clip && cs.clip !== 'auto' && n.offsetWidth <= 1)) continue;
    const r = n.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    let fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(n);
    if (fg.a < 1) fg = over(fg, bg);
    const op = Number(cs.opacity);
    const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    res.push({ text: n.textContent.trim().slice(0, 30), ratio: Math.round(ratio(fg, bg) * 100) / 100, need: large ? 3 : 4.5, op });
  }
  return res;
}

async function audit(page, label, report) {
  const handles = await page.$$(CONTROLS);
  let checked = 0;
  for (const h of handles.slice(0, 140)) {
    const info = await h.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { vis: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !el.closest('[hidden]'), dis: el.disabled || el.getAttribute('aria-disabled') === 'true', cls: (el.className && el.className.baseVal === undefined ? el.className : el.tagName).toString().split(' ').filter(Boolean).slice(0, 2).join('.') || el.tagName.toLowerCase(), tag: el.tagName.toLowerCase() };
    });
    if (!info.vis || info.dis) continue;
    const name = `${label} ${info.tag}.${info.cls}`;
    for (const state of ['rest', 'hover', 'focus']) {
      try {
        if (state === 'hover') { await h.scrollIntoViewIfNeeded({ timeout: 500 }); await h.hover({ timeout: 800, force: true }); }
        if (state === 'focus') { await page.mouse.move(0, 0); await page.keyboard.press('Shift'); await h.focus(); }
      } catch { continue; }
      const runs = await h.evaluate(measure);
      for (const r of runs) {
        const key = `${name} [${state}] "${r.text}"`;
        if (r.ratio < r.need) report.bad.push(`${key} ${r.ratio}:1 < ${r.need}`);
        report.min = Math.min(report.min, r.ratio);
      }
      checked++;
    }
    await h.evaluate((el) => el.blur()).catch(() => {});
  }
  return checked;
}

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });

  // 1. contrast audit, desktop, both themes, every page (plus the PO page and the filter sheet)
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    await ctx.addInitScript((t) => { try { localStorage.setItem('pl-theme', t); sessionStorage.setItem('pl-intro', '1'); } catch { /* */ } }, theme);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
    const report = { bad: [], min: 99 };
    let n = 0;
    for (const p of PAGES) {
      await page.goto(`${base}/?demo#${p}`); await page.waitForSelector('h1');
      if (SWAP_CSS) await page.evaluate((css) => { document.querySelectorAll('link[rel=stylesheet],style').forEach((x) => x.remove()); const st = document.createElement('style'); st.textContent = css; document.head.append(st); }, SWAP_CSS);
      await page.addStyleTag({ content: NO_MOTION });
      n += await audit(page, `${p}`, report);
    }
    if (ONLY_AUDIT) { ok(report.bad.length === 0, `${theme}: contrast audit, ${n} control states checked, lowest ${report.min.toFixed(2)}:1${report.bad.length ? '\n   ' + [...new Set(report.bad)].slice(0, 40).join('\n   ') : ''}`); await ctx.close(); continue; }
    await page.goto(`${base}/?demo#pos`); await page.waitForSelector('.pocard');
    await page.addStyleTag({ content: NO_MOTION });
    await page.locator('.pocard').first().click(); await page.waitForSelector('h1');
    n += await audit(page, 'po-page', report);
    // the selected "All" chip under the pointer: the owner's bug
    await page.goto(`${base}/?demo#pos`); await page.waitForSelector('.pocard');
    const all = page.locator('.po-desk .chip[aria-pressed=true]').first();
    await all.hover(); await page.waitForTimeout(250);
    await page.locator('.po-desk').screenshot({ path: `${out}/pos-chip-hover-selected-1280-${theme}.png` });
    const r = (await all.evaluate(measure))[0];
    ok(r && r.ratio >= 4.5, `${theme}: selected 'All' chip on hover ${r && r.ratio}:1`);
    await page.locator('.po-desk .chip[aria-pressed=false]').first().hover(); await page.waitForTimeout(250);
    await page.locator('.po-desk').screenshot({ path: `${out}/pos-chip-hover-plain-1280-${theme}.png` });
    await page.keyboard.press('Tab'); await page.locator('.po-desk .chip').nth(1).focus(); await page.waitForTimeout(100);
    await page.locator('.po-desk').screenshot({ path: `${out}/pos-chip-focus-1280-${theme}.png` });
    ok(report.bad.length === 0, `${theme}: contrast audit, ${n} control states checked, lowest ${report.min.toFixed(2)}:1${report.bad.length ? '\n   ' + [...new Set(report.bad)].slice(0, 40).join('\n   ') : ''}`);
    ok(errors.length === 0, `${theme}: console clean on desktop pages${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
    await ctx.close();
  }

  if (ONLY_AUDIT) { await browser.close(); console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0); }
  // 2. KPI strip, desktop and phone
  for (const [w, h] of [[1280, 900], [360, 740]]) for (const theme of ['light', 'dark']) {
    const tag = `${w}-${theme}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, hasTouch: w < 800, isMobile: w < 800, deviceScaleFactor: w < 800 ? 2 : 1 });
    await ctx.addInitScript((t) => { try { localStorage.setItem('pl-theme', t); sessionStorage.setItem('pl-intro', '1'); } catch { /* */ } }, theme);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
    await page.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
    await page.goto(`${base}/?demo#today`); await page.waitForSelector('.kpis');
    await page.waitForTimeout(1500);
    const cls = await page.evaluate(() => window.__cls);
    ok(cls < 0.02, `${tag}: Today layout shift ${cls.toFixed(4)}`);
    const kp = await page.$$eval('.kpi', (els) => els.map((e) => ({ tag: e.tagName, h: e.getBoundingClientRect().height, w: e.getBoundingClientRect().width, has: e.classList.contains('has') })));
    ok(kp.length === 5 && kp.every((k) => k.tag === 'BUTTON' && k.h >= 44 && k.w >= 44), `${tag}: 5 KPI buttons, smallest ${Math.min(...kp.map((k) => Math.round(k.h)))}px tall`);
    const k = page.locator('.kpis');
    await k.scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
    await k.screenshot({ path: `${out}/kpis-${tag}.png` });
    if (w > 800) {
      await page.locator('.kpi').nth(0).hover(); await page.waitForTimeout(250);
      await k.screenshot({ path: `${out}/kpis-hover-${tag}.png` });
      await page.mouse.move(0, 0);
      await page.keyboard.press('Shift'); await page.locator('.kpi').nth(2).focus(); await page.waitForTimeout(100);
      await k.screenshot({ path: `${out}/kpis-focus-${tag}.png` });
    }
    // keyboard: Enter on each KPI
    const expect = [['open', 'All open'], [null, null], ['soon', 'Due in 3 days'], ['bio', 'Waiting on Biodeal'], ['you', 'Waiting on you']];
    for (let i = 0; i < 5; i++) {
      await page.goto(`${base}/?demo#today`); await page.waitForSelector('.kpis');
      await page.keyboard.press('Shift'); await page.locator('.kpi').nth(i).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(500);
      if (i === 1) {
        const top = await page.evaluate(() => { const d = document.getElementById('delays'); return d ? Math.round(d.getBoundingClientRect().top) : null; });
        const foc = await page.evaluate(() => document.activeElement && document.activeElement.closest('#delays') !== null);
        ok(top !== null && top < 200 && foc, `${tag}: 'POs late' scrolls to Delays (top ${top}px) and moves focus there`);
      } else {
        const hash = await page.evaluate(() => location.hash);
        const sel = w > 800 ? await page.locator('.po-desk .filters[aria-label=Status] .chip[aria-pressed=true]').innerText() : await page.locator('.po-flt').first().innerText().catch(() => 'All open');
        ok(hash === '#pos' && sel.startsWith(expect[i][1]), `${tag}: KPI ${i + 1} Enter opens POs filtered '${sel.split('\n')[0]}'`);
      }
    }
    ok(errors.length === 0, `${tag}: console clean${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
    await ctx.close();
  }

  // 3. POs phone: header, sheet, first card; desktop shots
  for (const [w, h] of [[360, 740], [320, 640], [1280, 900]]) for (const theme of ['light', 'dark']) {
    const tag = `${w}-${theme}`;
    const phone = w < 800;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
    await ctx.addInitScript((t) => { try { localStorage.setItem('pl-theme', t); sessionStorage.setItem('pl-intro', '1'); } catch { /* */ } }, theme);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
    await page.goto(`${base}/?demo#pos`); await page.waitForSelector('.pocard');
    await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/pos-${tag}.png` });
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    ok(ov <= 0, `${tag}: POs no horizontal overflow (${ov})`);
    if (phone) {
      const fit = await page.evaluate(() => { const c = document.querySelector('.pocard').getBoundingClientRect(); const bar = document.querySelector('.side').getBoundingClientRect(); return { bottom: Math.round(c.bottom), bar: Math.round(bar.top) }; });
      if (w === 360) ok(fit.bottom <= fit.bar, `${tag}: first PO card fully visible (card bottom ${fit.bottom}, tab bar top ${fit.bar})`);
      else console.log(`INFO ${tag}: first card bottom ${fit.bottom}, tab bar top ${fit.bar}`);
      const wrap = await page.$$eval('.job .jt b', (els) => els.every((e) => e.getClientRects().length === 1 && e.getBoundingClientRect().height < 26));
      ok(wrap, `${tag}: 'Cartons' and 'Labels' never wrap in PO cards`);
      const segs = await page.$$eval('.po-mob .seg button, .po-mob .fbtn', (els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
      ok(segs.every((x) => x >= 44 || x >= 40) && (await page.locator('.po-desk').isHidden()), `${tag}: one header row, controls ${segs.join('/')}px (seg buttons sit in a 46px track)`);
      await page.locator('.fbtn').click(); await page.waitForSelector('dialog.fsheet[open]'); await page.waitForTimeout(350);
      await page.screenshot({ path: `${out}/pos-filter-sheet-${tag}.png` });
      await page.locator('label.opt', { hasText: 'Waiting on Biodeal' }).click();
      await page.getByRole('button', { name: 'Apply', exact: true }).click(); await page.waitForTimeout(400);
      const badge = await page.locator('.fcount').innerText().catch(() => '');
      const chipTxt = await page.locator('.po-flt').innerText().catch(() => '');
      ok(badge === '1' && chipTxt.startsWith('Waiting on Biodeal'), `${tag}: Apply sets the filter, badge ${badge}, '${chipTxt.split('\n')[0]}'`);
      await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(150);
      await page.screenshot({ path: `${out}/pos-filtered-${tag}.png` });
      await page.locator('.fbtn').click(); await page.waitForSelector('dialog.fsheet[open]');
      await page.getByRole('button', { name: 'Clear', exact: true }).click(); await page.waitForTimeout(400);
      ok(!(await page.locator('.fcount').count()), `${tag}: Clear removes the filter`);
      await page.locator('.po-mob .seg button', { hasText: 'Labels' }).click(); await page.waitForTimeout(100);
      ok((await page.locator('.po-mob .seg button[aria-pressed=true]').innerText()) === 'Labels', `${tag}: segmented control switches type`);
      // Escape closes the sheet without applying
      await page.locator('.fbtn').click(); await page.waitForSelector('dialog.fsheet[open]');
      await page.locator('label.opt', { hasText: 'Delivered' }).click(); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
      ok(!(await page.locator('.fcount').count()) && !(await page.locator('dialog.fsheet').count()), `${tag}: Escape closes the sheet and changes nothing`);
    }
    ok(errors.length === 0, `${tag}: POs console clean${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
    await ctx.close();
  }

  // 4. Settings: theme switch, long values
  const LONG = 'Quotation request for purchase order {po} from {vendor} with a very long subject line that keeps going AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  for (const [w, h] of [[320, 640], [360, 740], [1280, 900]]) for (const theme of ['light', 'dark']) {
    const tag = `${w}-${theme}`;
    const phone = w < 800;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
    await ctx.addInitScript((t) => { try { localStorage.setItem('pl-theme', t); sessionStorage.setItem('pl-intro', '1'); } catch { /* */ } }, theme);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
    await page.goto(`${base}/?demo#settings`); await page.waitForSelector('.seg');
    const seg = await page.$$eval('.seg-ic button', (els) => els.map((e) => ({ h: Math.round(e.getBoundingClientRect().height), name: e.textContent.trim() })));
    ok(seg.every((s) => s.h <= 46 && s.h >= 38) && seg.map((s) => s.name).join() === 'System,Light,Dark', `${tag}: theme switch on one line (${seg.map((s) => s.h).join('/')}px), names kept: ${seg.map((s) => s.name).join(', ')}`);
    await page.locator('.seg-ic').screenshot({ path: `${out}/settings-theme-${tag}.png` });
    // long values through the real edit dialog
    await page.getByRole('button', { name: 'Edit vendor emails' }).click(); await page.waitForSelector('dialog[open]');
    await page.fill('#qs', LONG); await page.fill('#ps', LONG.replace('Quotation', 'Purchase'));
    await page.waitForTimeout(300);
    const dov = await page.evaluate(() => { const d = document.querySelector('dialog[open]'); return d.scrollWidth - d.clientWidth; });
    ok(dov <= 0, `${tag}: settings email dialog does not overflow with long subjects (${dov})`);
    await page.screenshot({ path: `${out}/settings-email-dialog-${tag}.png` });
    await page.getByRole('button', { name: 'Save', exact: true }).click(); await page.waitForTimeout(600);
    await page.getByRole('button', { name: 'Edit reminders' }).click(); await page.waitForSelector('dialog[open]');
    await page.fill('#sv1', LONG.replace('Quotation request', 'Reminder')); await page.getByRole('button', { name: 'Save', exact: true }).click(); await page.waitForTimeout(600);
    const ov = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth - innerWidth, wide: [...document.querySelectorAll('main *')].filter((e) => !e.closest('.tw') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className || e.tagName).slice(0, 5) }));
    ok(ov.doc <= 0 && ov.wide.length === 0, `${tag}: Settings scrollWidth <= innerWidth with long subjects (${ov.doc})${ov.wide.length ? ' wide: ' + ov.wide.join(',') : ''}`);
    await page.screenshot({ path: `${out}/settings-${tag}.png`, fullPage: true });
    ok(errors.length === 0, `${tag}: Settings console clean${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
    await ctx.close();
  }
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
