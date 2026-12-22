// Label order checks in a real browser (demo mode, invented data). Prints PASS/FAIL lines and writes screenshots.
//   Build apps/web, run node tools/serve-dist.cjs 4175, then: node tools/verify-labels.cjs http://localhost:4175 /out/dir
// 1. Rate card: shown in Settings, a broken CSV is refused with reasons.
// 2. A new PO: paper picked once, rates filled in. 3. An order: an agreed rate is kept, a missing address is refused, the PDF is right.
// 4. Privacy: the vendor order never shows the customer's rate. 5. Cartons on hold: nothing is asked about cartons.
// 6. Phone width does not scroll sideways, console is clean.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const fs = require('node:fs');

const base = process.argv[2] || 'http://localhost:4175';
const out = process.argv[3] || '/tmp/labels-verify';
fs.mkdirSync(out, { recursive: true });
let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) fails++; };
const PO = 'BTPO260005';

async function pdfText(page, n = 0) {
  const href = await page.locator('dialog a.plink').nth(n).getAttribute('href');
  const bytes = await page.evaluate(async (u) => [...new Uint8Array(await (await fetch(u)).arrayBuffer())], href);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  let text = '';
  for (let n = 1; n <= doc.numPages; n++) text += (await (await doc.getPage(n)).getTextContent()).items.map((i) => i.str).join(' ') + '\n';
  return text;
}

(async () => {
  const browser = await chromium.launch();
  const run = async (name, viewport) => {
    // The page's own CSP blocks fetch of blob links, which only this check needs.
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce', bypassCSP: true, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    const shot = (n) => page.screenshot({ path: `${out}/${name}-${n}.png` });
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(200); };
    const mainText = () => page.evaluate(() => document.querySelector('main').innerText);
    const dlg = page.locator('dialog[open]');

    await page.goto(`${base}/?demo`);
    await page.waitForSelector('main h1');

    // 1. settings
    await go('settings');
    await page.getByRole('heading', { name: 'Label rates' }).scrollIntoViewIfNeeded();
    await shot('settings');
    ok(await page.getByText('5 sizes on CHROMO, PP WHITE').count() === 1, `${name}: Settings shows the card`);
    ok(await wide() <= 0, `${name}: Settings does not scroll sideways`);
    await page.getByRole('button', { name: 'Change the card' }).click();
    await dlg.locator('#rcf').setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('Paper,Size,Side,5000,10000\nCHROMO,30x37,vendor,0.20,0.25\nCHROMO,30x37,customer,0.19,0.18\n') });
    await dlg.getByText('This card cannot be used yet.').waitFor();
    ok(await dlg.getByRole('button', { name: 'Save rate card' }).isDisabled(), `${name}: a broken card is refused with reasons`);
    await shot('card-bad');
    await dlg.getByRole('button', { name: 'Cancel' }).click();

    // 2. a new PO: paper is asked once for all labels, the rates fill in, the PO is created with them
    await go('inbox');
    await page.getByRole('heading', { name: 'Label rates' }).waitFor({ timeout: 20000 });
    await page.getByRole('heading', { name: 'Label rates' }).scrollIntoViewIfNeeded();
    await shot('review');
    const all = page.getByRole('button', { name: 'All repeat' });
    await all.click();
    ok(await page.getByText('All labels are repeat jobs.').count() === 1 && await all.isDisabled(), `${name}: one tap marks every label as repeat`);
    await page.getByRole('button', { name: 'All new' }).click();
    ok(await page.getByText(/not say which paper to use/).count() === 1, `${name}: the review asks for the paper`);
    await page.getByRole('button', { name: 'All CHROMO' }).click();
    ok(await page.getByText(/not say which paper to use/).count() === 0, `${name}: one tap sets the paper of every label`);
    await shot('review-set');
    ok(await wide() <= 0, `${name}: the review does not scroll sideways`);
    await page.getByRole('button', { name: /^Create PO/ }).click();
    await page.waitForTimeout(400);
    ok(/CHROMO · PO rate ₹[\d.]+ · vendor ₹[\d.]+/.test(await mainText()), `${name}: the new PO carries paper and both rates`);
    await shot('created');

    // 3. an order
    await go(`po/${PO}`);
    await shot('po');
    ok(await wide() <= 0, `${name}: PO page does not scroll sideways`);
    await page.getByRole('button', { name: 'Change label details' }).first().click();
    const manual = dlg.locator('input[aria-label^="Vendor rate for"]');
    const count = await manual.count();
    for (let n = 0; n < count; n++) await manual.nth(n).fill((0.21 + n / 100).toFixed(2));
    await shot('rates');
    await dlg.getByRole('button', { name: /Save \d+ label/ }).click();
    await page.waitForTimeout(200);

    await page.getByRole('button', { name: 'Change label details' }).first().click();
    ok(await manual.first().inputValue() === '0.21', `${name}: an agreed rate is still there when the dialog opens again`);
    ok(await dlg.getByRole('button', { name: 'Save 0 labels' }).isDisabled(), `${name}: opening the rates changes nothing`);
    await dlg.getByRole('button', { name: 'Cancel' }).click();

    await page.getByRole('button', { name: /^Send PO to/ }).first().click();
    await dlg.getByRole('button', { name: /Make the PDF/ }).click();
    await dlg.locator('a.plink').waitFor();
    await shot('send');
    const order = await pdfText(page);
    ok(/PURCHASE ORDER/.test(order) && /LAB6201/.test(order) && /0\.21/.test(order) && /0\.22/.test(order), `${name}: vendor order PDF holds the vendor's rates`);
    ok(!/0\.16\b/.test(order + (await dlg.innerText())), `${name}: vendor order never shows the customer's rate`);
    // new or repeat, and the HSN code of one label
    ok(/HSN/.test(order) && !/ALL REPEAT JOBS/.test(order), `${name}: an order with a new label does not say "all repeat"`);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Change label details' }).first().click();
    let mixedDone = false;
    for (const b of await dlg.getByRole('button', { name: /^New or repeat for/ }).all()) {
      // The list closes when the page scrolls, so let the scroll finish first.
      await b.scrollIntoViewIfNeeded(); await page.waitForTimeout(150);
      await b.click(); await page.getByRole('option', { name: 'Repeat' }).click();
      if (!mixedDone) {
        mixedDone = true;
        await dlg.getByRole('button', { name: /Save \d+ label/ }).click();
        await page.waitForTimeout(250);
        await page.getByRole('button', { name: /^Send PO to/ }).first().click();
        for (const b of await dlg.getByRole('button', { name: /^Make the .*PDF/ }).all()) await b.click();
        await dlg.locator('a.plink').nth(1).waitFor();
        const [fresh, again] = [await pdfText(page, 0), await pdfText(page, 1)];
        const codes = (t) => [...new Set(t.match(/LAB\d{4}/g))];
        ok(await dlg.locator('a.plink').count() === 2 && codes(fresh).length === 1 && codes(again).length === 1 && codes(fresh)[0] !== codes(again)[0], `${name}: a mixed order makes two PDFs and each label is in exactly one`);
        ok(/ALL REPEAT JOBS/.test(again) && !/ALL REPEAT JOBS/.test(fresh), `${name}: only the repeat PDF carries the repeat line`);
        ok([fresh, again].every((t) => /BTPO260005/.test(t) && /Grand Total/.test(t)), `${name}: both PDFs keep the PO number and have their own total`);
        ok(/only the new items/.test(await dlg.locator('textarea').first().inputValue()), `${name}: the mixed email asks approval only for the new items`);
        await shot('send-mixed');
        await dlg.getByRole('button', { name: 'Cancel' }).click();
        await page.getByRole('button', { name: 'Change label details' }).first().click();
      }
    }
    await dlg.getByLabel(/^HSN code for/).first().fill('48');
    ok(await dlg.getByRole('button', { name: /Save \d+ label/ }).isDisabled(), `${name}: a wrong HSN code is refused`);
    await dlg.getByLabel(/^HSN code for/).first().fill('48190000');
    await shot('details');
    ok(await page.evaluate(() => { const d = document.querySelector('dialog[open]'); return d.scrollWidth <= d.clientWidth; }), `${name}: the label details fit the screen`);
    await dlg.getByRole('button', { name: /Save \d+ label/ }).click();
    await page.waitForTimeout(250);
    await page.getByRole('button', { name: /^Send PO to/ }).first().click();
    await dlg.getByRole('button', { name: /Make the PDF/ }).click();
    await dlg.locator('a.plink').waitFor();
    const rep = await pdfText(page);
    ok(/ALL REPEAT JOBS\/\/MAKE SURE TO MATCH PREVIOUS SUPPLY/.test(rep) && /48190000/.test(rep) && /48211020/.test(rep), `${name}: an all-repeat order says so, and one label has its own HSN code`);
    ok(/You already have the artwork/.test(await dlg.locator('textarea').first().inputValue()), `${name}: the email tells the vendor they have the artwork`);
    await shot('send-repeat');
    await dlg.locator('input[type=email]').first().fill('');
    await dlg.locator('.btn.pri').last().click();
    ok(await dlg.count() === 1 && await page.getByText('Enter one full email address').count() === 1, `${name}: an order without an address is refused`);
    await dlg.locator('input[type=email]').first().fill('labelworks@example.test');
    await dlg.locator('.btn.pri').last().click();
    await page.waitForTimeout(500);
    ok(/vendor ₹0\.21/.test(await mainText()), `${name}: the PO page shows both rates after sending`);

    // 5. cartons on hold
    await go('settings');
    await page.getByRole('button', { name: /^Edit\s*label orders/ }).click();
    await shot('label-settings');
    const before = await (async () => { await dlg.getByRole('button', { name: 'Cancel' }).click(); await go('today'); return mainText(); })();
    const cartons = async (label) => { await go('settings'); await page.getByRole('button', { name: /^Edit\s*label orders/ }).click(); await dlg.getByRole('radio', { name: label }).click(); await dlg.getByRole('button', { name: 'Save settings' }).click(); await page.waitForTimeout(250); await go('today'); };
    await cartons('On hold, labels only');
    ok(!/Cartons: (Send|Choose)|Choose vendors/.test(await mainText()), `${name}: with cartons on hold Today asks nothing about cartons`);
    await shot('today-hold');
    await cartons('Work on cartons too');
    ok(await mainText() === before, `${name}: switching cartons on again brings the whole carton flow back`);
    ok(await wide() <= 0, `${name}: Today does not scroll sideways`);
    ok(errors.length === 0, `${name}: console is clean ${errors.slice(0, 3).join(' | ')}`);
    await ctx.close();
  };
  // One email with two PDFs and a subject that names a PO nobody attached: it must stay in the Inbox and say so.
  /** Opens the demo with its one waiting mail changed. patch is a list of [from, to] pairs applied to the app's code. */
  const demo = async (name, hash, patch, size = { width: 360, height: 740 }) => {
    const ctx = await browser.newContext({ viewport: size, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const hit = new Set();
    await page.route('**/assets/index-*.js', async (r) => {
      let body = await (await r.fetch()).text();
      patch.forEach(([x, y], n) => { if (body.includes(x)) { hit.add(n); body = body.replace(x, () => y); } });
      await r.fulfill({ body, contentType: 'text/javascript' });
    });
    await page.goto(`${base}/?demo#${hash}`);
    await page.waitForSelector('main h1');
    if (hit.size !== patch.length) ok(false, `${name}: the demo mail could not be prepared (${hit.size} of ${patch.length})`);
    return { page, ctx, go: (h) => page.evaluate((x) => { location.hash = x; }, h), narrow: () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth) };
  };
  const SUBJ = 'subject:"PO BTPO260006"', PATHS = 'paths:["sample"]', KIND = 'fake:!1,kind:"po",from:"purchase@biotest.example.test"';
  const mails = async () => {
    const { page, ctx, go } = await demo('mail', 'inbox', [[SUBJ, 'subject:"Fwd: BTPO260006 , BTPO269999 TEST PRINT"'], [PATHS, 'paths:["sample","nothing"]']]);
    await page.getByText('BTPO269999 is in the subject, but no attached PDF could be read as that PO.').waitFor();
    ok(await page.getByRole('button', { name: 'Try again' }).count() === 1, 'mail: a PDF that did not open can be tried again');
    ok(await page.getByRole('button', { name: /^Create PO/ }).count() === 1, 'mail: the readable PO can be created');
    await page.screenshot({ path: `${out}/mail-two.png` });
    await page.getByRole('button', { name: /^Create PO/ }).first().click();
    await page.waitForFunction(() => location.hash.startsWith('#po/'));
    await go('inbox');
    await page.getByText('is in the app, with the same items.').first().waitFor();
    ok(await page.getByText('BTPO269999 is in the subject').count() === 1, 'mail: it stays in the Inbox while a PO is missing');
    await page.getByRole('button', { name: 'Done with this mail' }).click();
    await page.waitForTimeout(300);
    ok(await page.getByText('BTPO269999').count() === 0, 'mail: the owner can put it aside');
    await ctx.close();
  };
  const unread = async () => {
    const { page, ctx, go } = await demo('unread', 'inbox', [[SUBJ, 'subject:"Order attached"'], [PATHS, 'paths:["nothing"]']]);
    await page.getByText('1 attached PDF could not be read.').waitFor();
    ok(await page.getByText('There is no PO in it').count() === 0, 'unread: a PDF that did not open is never called "no PO"');
    await go('today');
    ok(await page.getByText('A PDF from Biodeal could not be read').count() === 1, 'unread: Today names it');
    await ctx.close();
  };
  const stranger = async () => {
    const { page, ctx, narrow } = await demo('stranger', 'inbox', [[KIND, 'fake:!1,kind:"unknown",from:"new@other.example.test"']]);
    await page.getByText('Is this mail from Biodeal?').waitFor();
    ok(await page.getByRole('button', { name: /^Create PO/ }).count() === 0, 'stranger: no PO can be created before the answer');
    await page.getByRole('button', { name: 'Yes, remember this address' }).click();
    await page.getByRole('button', { name: /^Create PO/ }).waitFor();
    ok(await narrow(), 'stranger: no sideways scroll');
    await page.evaluate(() => { location.hash = 'settings'; });
    await page.getByRole('button', { name: 'Edit client' }).waitFor();
    ok(await page.locator('main').getByText('new@other.example.test').count() === 1, 'stranger: the address is now in Settings');
    await ctx.close();
    const f = await demo('fake', 'inbox', [[KIND, 'fake:!0,kind:"unknown",from:"new@other.example.test"']]);
    await f.page.getByText('Gmail could not confirm that').waitFor();
    ok(await f.page.getByRole('button', { name: 'Yes, remember this address' }).count() === 0, 'fake: a sender Gmail rejected cannot be remembered');
    await f.ctx.close();
  };
  const contacts = async () => {
    const { page, ctx, go, narrow } = await demo('contacts', 'settings', []);
    const dlg = page.locator('dialog[open]'), save = () => dlg.getByRole('button', { name: 'Save', exact: true }).click();
    const open = async () => { await page.getByRole('button', { name: 'Edit client' }).click(); await dlg.waitFor(); };
    await open();
    await dlg.getByRole('button', { name: 'Add an address' }).click();
    await dlg.getByRole('textbox', { name: 'Address 2' }).fill('not an address');
    await save();
    ok(await dlg.getByText('"not an address" is not an email address.').count() === 1, 'contacts: a wrong address is refused');
    await dlg.getByRole('textbox', { name: 'Address 2' }).fill('Second@Company.example.test');
    await dlg.getByRole('button', { name: '@company.example.test' }).click();
    await dlg.getByRole('button', { name: 'Add an address' }).click();
    await dlg.getByRole('textbox', { name: 'Address 3' }).fill('someone@gmail.com');
    ok(await dlg.getByRole('button', { name: '@gmail.com' }).count() === 0, 'contacts: a public mail service cannot be trusted as a company');
    ok(await page.evaluate(() => { const d = document.querySelector('dialog[open]'); return d.scrollWidth <= d.clientWidth; }), 'contacts: the dialog fits a phone');
    await page.screenshot({ path: `${out}/contacts-dialog.png` });
    await dlg.getByRole('button', { name: 'Remove address 3' }).click();
    await save();
    await page.waitForTimeout(300);
    const text = await page.locator('main').innerText();
    ok(text.includes('second@company.example.test') && text.includes('Everyone at @company.example.test') && !text.includes('someone@gmail.com'), 'contacts: added and removed addresses are saved');
    ok(await narrow(), 'contacts: no sideways scroll');
    // the PO is created from its mail, then a mail about it answers that sender
    await go('inbox');
    await page.getByRole('button', { name: 'All CHROMO' }).click();
    await page.getByRole('button', { name: /^Create PO/ }).click();
    await page.waitForFunction(() => location.hash.startsWith('#po/'));
    const rates = page.getByRole('button', { name: 'Write to Biodeal about rates' });
    if (await rates.count()) {
      await rates.first().click(); await dlg.waitFor();
      ok(await dlg.getByLabel('To', { exact: true }).inputValue() === 'purchase@biotest.example.test' && await dlg.getByLabel('Copy to').inputValue() === 'stores@biotest.example.test', 'contacts: a mail about a PO goes to its sender, with the others in copy');
      const t = await dlg.innerText();
      ok(/Subject: Re: PO BTPO260006/.test(t) && !/vendor/i.test(t), 'contacts: it answers that mail and shows no vendor rate');
      await page.screenshot({ path: `${out}/rate-mail.png` });
      await dlg.getByLabel('Copy to').fill('wrong');
      await dlg.getByRole('button', { name: 'Send from Gmail' }).click();
      ok(await dlg.getByText('"wrong" is not an email address.').count() === 1, 'contacts: a wrong copy address is refused');
    } else ok(false, 'contacts: the demo PO has no rate that differs, so the mail was not checked');
    await ctx.close();
  };
  const one = async (n, v) => { try { await run(n, v); } catch (e) { ok(false, `${n}: stopped, ${String(e).split('\n').slice(0, 4).join(' ')}`); } };
  await Promise.all([one('desktop', { width: 1280, height: 900 }), one('phone', { width: 360, height: 740 }), ...[mails, unread, stranger, contacts].map((f) => f().catch((e) => ok(false, `${f.name}: stopped, ${String(e).split('\n').slice(0, 3).join(' ')}`)))]);
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
