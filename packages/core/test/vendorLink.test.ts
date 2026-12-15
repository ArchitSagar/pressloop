import { describe, expect, it, vi } from 'vitest';
import {
  createRateLimiter, decideConfirm, expiryFrom, generateToken, handleVendorStep, hashToken, isWellFormedToken, kolkataDate, nextStep, normalizePhone,
  sameDigest, stepperFor, tokenFromPath, trackerPlan, trackerEmailHtml, vendorLink, vendorStepsFor, whatsappText, whatsappUrl,
  type ItemFacts, type LookupResult, type TokenFacts, type VendorStepPorts,
} from '../src/vendorLink';

const CARTON = ['Paper OK', 'Printed', 'Drip off/UV', 'Cutting', 'Pasting', 'Dispatch'];
const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);
const item = (over: Partial<ItemFacts> = {}): ItemFacts => ({ id: 'i1', vendorId: 'v1', code: 'PIC001', desc: 'Carton 100ml', qty: 5000, due: '2026-12-20', kind: 'box', inProduction: true, delivered: false, doneSteps: [], steps: CARTON, ...over });
const stepToken = (over: Partial<TokenFacts> = {}): TokenFacts => ({ tokenHash: 'h', kind: 'step', vendorId: 'v1', itemId: 'i1', step: 'Paper OK', expiresAtMs: NOW + 86_400_000, usedAtMs: null, ...over });
const sessionToken = (over: Partial<TokenFacts> = {}): TokenFacts => stepToken({ kind: 'session', itemId: null, step: null, ...over });
const none = { itemId: null, step: null };

describe('token generation and hashing', () => {
  it('makes 22 url-safe characters from 128 random bits and never repeats', () => {
    const seen = new Set<string>();
    for (let n = 0; n < 500; n++) { const t = generateToken(); expect(isWellFormedToken(t)).toBe(true); seen.add(t); }
    expect(seen.size).toBe(500);
  });
  it('hashes to the known SHA-256 hex and never returns the token', async () => {
    expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const t = generateToken();
    expect(await hashToken(t)).not.toContain(t);
    expect(await hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('rejects malformed tokens', () => {
    for (const bad of ['', 'short', 'x'.repeat(23), 'a'.repeat(21) + '!', null, 5]) expect(isWellFormedToken(bad)).toBe(false);
  });
  it('reads a token from /v/<token> and nothing else', () => {
    const t = generateToken();
    expect(tokenFromPath(`/v/${t}`)).toBe(t);
    expect(tokenFromPath(`/v/${t}/`)).toBe(t);
    expect(tokenFromPath('/v/short')).toBeNull();
    expect(tokenFromPath(`/x/v/${t}`)).toBeNull();
    expect(vendorLink('https://app.example/', t)).toBe(`https://app.example/v/${t}`);
  });
  it('compares digests without a short circuit on equal length', () => {
    expect(sameDigest('abcd', 'abcd')).toBe(true);
    expect(sameDigest('abcd', 'abce')).toBe(false);
    expect(sameDigest('abc', 'abcd')).toBe(false);
    expect(sameDigest('', '')).toBe(false);
  });
});

describe('expiry and dates', () => {
  it('expires 14 days after creation', () => expect(expiryFrom(NOW)).toBe('2026-12-29T10:00:00.000Z'));
  it('dates a step in India, not UTC, around midnight', () => {
    expect(kolkataDate(Date.UTC(2026, 11, 14, 18, 29, 59))).toBe('2026-12-14');
    expect(kolkataDate(Date.UTC(2026, 11, 14, 18, 30, 0))).toBe('2026-12-15');
    expect(kolkataDate(Date.UTC(2026, 11, 31, 20, 0, 0))).toBe('2027-01-01');
  });
});

describe('stepperFor', () => {
  it('marks done steps with their date, the first open step next, the rest later', () => {
    expect(stepperFor('box', CARTON, ['Paper OK', 'Printed'], { 'Paper OK': '2026-12-12', Printed: '2026-12-14' })).toEqual([
      { name: 'Paper OK', state: 'done', on: '2026-12-12' },
      { name: 'Printed', state: 'done', on: '2026-12-14' },
      { name: 'Drip off/UV', state: 'next', on: null },
      { name: 'Cutting', state: 'later', on: null },
      { name: 'Pasting', state: 'later', on: null },
      { name: 'Dispatch', state: 'later', on: null },
    ]);
  });
  it('lists only Printed for a label', () => {
    expect(stepperFor('label', ['Printed', 'Dispatch'], [], {})).toEqual([{ name: 'Printed', state: 'next', on: null }]);
    expect(stepperFor('label', ['Printed', 'Dispatch'], ['Printed'], { Printed: '2026-12-15' })).toEqual([{ name: 'Printed', state: 'done', on: '2026-12-15' }]);
  });
  it('has no next step when everything is done, and a done step without a date has no date', () => {
    const all = stepperFor('box', CARTON, CARTON, undefined);
    expect(all.map((e) => e.state)).toEqual(Array(6).fill('done'));
    expect(all.every((e) => e.on === null)).toBe(true);
  });
  it('ignores a malformed date', () => expect(stepperFor('box', ['A'], ['A'], { A: 'yesterday' })[0]).toEqual({ name: 'A', state: 'done', on: null }));
  it('keeps the next step as the first open one even when a later step was ticked out of order', () => {
    expect(stepperFor('box', ['A', 'B', 'C'], ['B'], {}).map((e) => e.state)).toEqual(['next', 'done', 'later']);
  });
});

describe('steps', () => {
  it('lets labels tick printing only', () => {
    expect(vendorStepsFor('label', ['Printed', 'Dispatch'])).toEqual(['Printed']);
    expect(vendorStepsFor('box', CARTON)).toEqual(CARTON);
  });
  it('finds the next undone step', () => {
    expect(nextStep(CARTON, [])).toBe('Paper OK');
    expect(nextStep(CARTON, ['Paper OK', 'Printed'])).toBe('Drip off/UV');
    expect(nextStep(CARTON, CARTON)).toBeNull();
  });
});

describe('trackerPlan', () => {
  const open = (id: string, code: string, kind: 'box' | 'label', due: string, done: string[]) => ({ id, code, desc: 'x', qty: 1, due, kind, doneSteps: done });
  const cfg = (k: 'box' | 'label') => (k === 'box' ? CARTON : ['Printed', 'Dispatch']);
  it('lists the next step per item, earliest due first, and skips finished items', () => {
    const plan = trackerPlan([open('a', 'B', 'box', '2026-12-20', ['Paper OK']), open('b', 'A', 'box', '2026-12-18', []), open('c', 'C', 'box', '2026-12-19', CARTON), open('d', 'L', 'label', '2026-12-17', [])], cfg);
    expect(plan.map((l) => [l.code, l.step])).toEqual([['L', 'Printed'], ['A', 'Paper OK'], ['B', 'Printed']]);
  });
  it('lists nothing for a label that is already printed', () => expect(trackerPlan([open('d', 'L', 'label', '2026-12-17', ['Printed'])], cfg)).toEqual([]));
});

describe('decideConfirm', () => {
  it('accepts the first step of a fresh item', () => expect(decideConfirm(stepToken(), item(), none, NOW)).toEqual({ ok: true, itemId: 'i1', step: 'Paper OK' }));
  it('refuses an unknown token', () => expect(decideConfirm(null, item(), none, NOW)).toEqual({ ok: false, reason: 'invalid' }));
  it('refuses an expired token, on the exact expiry instant too', () => {
    expect(decideConfirm(stepToken({ expiresAtMs: NOW }), item(), none, NOW)).toEqual({ ok: false, reason: 'expired' });
    expect(decideConfirm(stepToken({ expiresAtMs: NOW - 1 }), item(), none, NOW)).toEqual({ ok: false, reason: 'expired' });
  });
  it('refuses a used step token (single use)', () => expect(decideConfirm(stepToken({ usedAtMs: NOW - 5 }), item(), none, NOW)).toEqual({ ok: false, reason: 'used' }));
  it('keeps a step token to its own item and step', () => {
    expect(decideConfirm(stepToken(), item({ id: 'i2' }), { itemId: 'i2', step: 'Paper OK' }, NOW)).toEqual({ ok: false, reason: 'wrong_item' });
    expect(decideConfirm(stepToken(), item(), { itemId: 'i1', step: 'Printed' }, NOW)).toEqual({ ok: false, reason: 'wrong_item' });
  });
  it('refuses another vendor\'s item', () => expect(decideConfirm(stepToken(), item({ vendorId: 'v2' }), none, NOW)).toEqual({ ok: false, reason: 'wrong_item' }));
  it('refuses items not in production or already delivered', () => {
    expect(decideConfirm(stepToken(), item({ inProduction: false }), none, NOW)).toEqual({ ok: false, reason: 'not_available' });
    expect(decideConfirm(stepToken(), item({ delivered: true }), none, NOW)).toEqual({ ok: false, reason: 'not_available' });
  });
  it('keeps steps in order', () => {
    const t = stepToken({ step: 'Cutting' });
    expect(decideConfirm(t, item({ doneSteps: ['Paper OK'] }), none, NOW)).toEqual({ ok: false, reason: 'out_of_order' });
    expect(decideConfirm(t, item({ doneSteps: ['Paper OK', 'Printed', 'Drip off/UV'] }), none, NOW)).toEqual({ ok: true, itemId: 'i1', step: 'Cutting' });
  });
  it('treats a repeat tap as already done and changes nothing', () => expect(decideConfirm(stepToken(), item({ doneSteps: ['Paper OK'] }), none, NOW)).toEqual({ ok: false, reason: 'already_done' }));
  it('only lets a label vendor tick printing', () => {
    const label = item({ kind: 'label', steps: ['Printed', 'Dispatch'] });
    expect(decideConfirm(stepToken({ step: 'Printed' }), label, none, NOW)).toEqual({ ok: true, itemId: 'i1', step: 'Printed' });
    expect(decideConfirm(stepToken({ step: 'Dispatch' }), label, none, NOW)).toEqual({ ok: false, reason: 'step_not_allowed' });
  });
  it('lets a session token confirm only the chosen item\'s next step in order', () => {
    expect(decideConfirm(sessionToken(), item(), { itemId: 'i1', step: 'Paper OK' }, NOW)).toEqual({ ok: true, itemId: 'i1', step: 'Paper OK' });
    expect(decideConfirm(sessionToken(), item(), { itemId: 'i1', step: 'Dispatch' }, NOW)).toEqual({ ok: false, reason: 'out_of_order' });
    expect(decideConfirm(sessionToken(), item(), none, NOW)).toEqual({ ok: false, reason: 'invalid' });
    expect(decideConfirm(sessionToken({ usedAtMs: NOW - 1 }), item(), { itemId: 'i1', step: 'Paper OK' }, NOW).ok).toBe(true);
  });
});

/** A small in-memory database that spends tokens and records steps the way vendor_step_commit does. */
function fakeDb(token: TokenFacts, items: ItemFacts[]) {
  const state = { token: { ...token }, items: items.map((i) => ({ ...i, doneSteps: [...i.doneSteps] })) };
  const lookup = vi.fn(async (hash: string): Promise<LookupResult | null> => (hash === state.token.tokenHash ? { token: { ...state.token }, vendorName: 'ALPHA', company: 'Arjun Print and Pack', items: state.items.map((i) => ({ ...i })) } : null));
  const commit = vi.fn(async (hash: string, itemId: string, step: string) => {
    if (hash !== state.token.tokenHash) return { status: 'invalid' as const };
    if (state.token.kind === 'step' && state.token.usedAtMs !== null) return { status: 'used' as const };
    const it = state.items.find((i) => i.id === itemId)!;
    if (it.doneSteps.includes(step)) { if (state.token.kind === 'step') state.token.usedAtMs = NOW; return { status: 'already_done' as const }; }
    it.doneSteps.push(step);
    if (state.token.kind === 'step') state.token.usedAtMs = NOW;
    return { status: 'recorded' as const, date: '2026-12-15' };
  });
  return { state, ports: { lookup, commit } satisfies VendorStepPorts };
}
const post = (body: unknown, ip = '1.1.1.1') => ({ method: 'POST', body, ip, nowMs: NOW });

describe('handleVendorStep', () => {
  it('records nothing and touches no database on GET, HEAD or OPTIONS', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw) }), [item()]);
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']) {
      const r = await handleVendorStep({ method, body: { action: 'confirm', token: raw }, ip: 'a', nowMs: NOW }, db.ports, createRateLimiter(30, 60_000));
      expect(r.status).toBe(405);
    }
    expect(db.ports.lookup).not.toHaveBeenCalled();
    expect(db.ports.commit).not.toHaveBeenCalled();
    expect(db.state.items[0]!.doneSteps).toEqual([]);
  });
  it('view shows the item and step and records nothing', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw) }), [item()]);
    const r = await handleVendorStep(post({ action: 'view', token: raw }), db.ports, createRateLimiter(30, 60_000));
    expect(r.body).toMatchObject({ state: 'ready', kind: 'step', items: [{ code: 'PIC001', step: 'Paper OK' }] });
    expect(db.ports.commit).not.toHaveBeenCalled();
  });
  it('confirm records once with the server date, then a replay records nothing', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw) }), [item()]);
    const lim = createRateLimiter(30, 60_000);
    const first = await handleVendorStep(post({ action: 'confirm', token: raw, date: '1999-01-01' }), db.ports, lim);
    expect(first.body).toMatchObject({ state: 'recorded', step: 'Paper OK', date: '2026-12-15' });
    const again = await handleVendorStep(post({ action: 'confirm', token: raw }), db.ports, lim);
    expect(again.body.state).toBe('used');
    expect(db.ports.commit).toHaveBeenCalledTimes(1);
    expect(db.state.items[0]!.doneSteps).toEqual(['Paper OK']);
  });
  it('does not let a vendor choose the date', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw) }), [item()]);
    await handleVendorStep(post({ action: 'confirm', token: raw, date: '1999-01-01', done_at: '1999-01-01' }), db.ports, createRateLimiter(30, 60_000));
    expect(db.ports.commit).toHaveBeenCalledWith(expect.any(String), 'i1', 'Paper OK');
  });
  it('answers an unknown or malformed token with the same "invalid" and no detail', async () => {
    const db = fakeDb(stepToken({ tokenHash: 'x'.repeat(64) }), [item()]);
    const lim = createRateLimiter(30, 60_000);
    expect((await handleVendorStep(post({ action: 'view', token: generateToken() }), db.ports, lim)).body).toEqual({ state: 'invalid' });
    expect((await handleVendorStep(post({ action: 'view', token: 'nope' }), db.ports, lim)).body).toEqual({ state: 'invalid' });
    expect((await handleVendorStep(post({ action: 'view' }), db.ports, lim)).body).toEqual({ state: 'invalid' });
    expect((await handleVendorStep(post(null), db.ports, lim)).body).toEqual({ state: 'invalid' });
  });
  it('refuses an expired link on view and confirm', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw), expiresAtMs: NOW - 1 }), [item()]);
    const lim = createRateLimiter(30, 60_000);
    expect((await handleVendorStep(post({ action: 'view', token: raw }), db.ports, lim)).body.state).toBe('expired');
    expect((await handleVendorStep(post({ action: 'confirm', token: raw }), db.ports, lim)).body.state).toBe('expired');
    expect(db.ports.commit).not.toHaveBeenCalled();
  });
  it('refuses an out-of-order step', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw), step: 'Cutting' }), [item()]);
    const r = await handleVendorStep(post({ action: 'confirm', token: raw }), db.ports, createRateLimiter(30, 60_000));
    expect(r.body.state).toBe('out_of_order');
    expect(db.ports.commit).not.toHaveBeenCalled();
  });
  it('returns the full stepper for each item and records only the next step', async () => {
    const raw = generateToken();
    const db = fakeDb(sessionToken({ tokenHash: await hashToken(raw) }), [item({ doneSteps: ['Paper OK'], doneOn: { 'Paper OK': '2026-12-12' } }), item({ id: 'l1', code: 'LAB1', kind: 'label', steps: ['Printed', 'Dispatch'] })]);
    const lim = createRateLimiter(30, 60_000);
    const v = await handleVendorStep(post({ action: 'view', token: raw }), db.ports, lim);
    const rows = v.body.items as { itemId: string; step: string; steps: { name: string; state: string; on: string | null }[] }[];
    expect(rows[0]!.steps.map((e) => `${e.name}:${e.state}`)).toEqual(['Paper OK:done', 'Printed:next', 'Drip off/UV:later', 'Cutting:later', 'Pasting:later', 'Dispatch:later']);
    expect(rows[0]!.steps[0]!.on).toBe('2026-12-12');
    expect(rows[1]!.steps).toEqual([{ name: 'Printed', state: 'next', on: null }]);
    expect(JSON.stringify(v.body)).not.toMatch(/doneOn|biodeal|rate/i);
    const skip = await handleVendorStep(post({ action: 'confirm', token: raw, itemId: 'i1', step: 'Cutting' }), db.ports, lim);
    expect(skip.body.state).toBe('out_of_order');
    expect(db.state.items[0]!.doneSteps).toEqual(['Paper OK']);
  });
  it('a single-step link also carries the stepper of its item', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw), step: 'Printed' }), [item({ doneSteps: ['Paper OK'], doneOn: { 'Paper OK': '2026-12-12' } })]);
    const v = await handleVendorStep(post({ action: 'view', token: raw }), db.ports, createRateLimiter(30, 60_000));
    expect((v.body.items as { steps: unknown[] }[])[0]!.steps).toHaveLength(6);
  });
  it('session link lists next steps, confirms one item at a time and never leaks customer or rates', async () => {
    const raw = generateToken();
    const db = fakeDb(sessionToken({ tokenHash: await hashToken(raw) }), [item(), item({ id: 'i2', code: 'PIC002', doneSteps: ['Paper OK'] })]);
    const lim = createRateLimiter(30, 60_000);
    const v = await handleVendorStep(post({ action: 'view', token: raw }), db.ports, lim);
    expect(v.body).toMatchObject({ state: 'ready', kind: 'session' });
    expect((v.body.items as { step: string }[]).map((x) => x.step)).toEqual(['Paper OK', 'Printed']);
    expect(JSON.stringify(v.body)).not.toMatch(/biodeal|rate|price/i);
    const c = await handleVendorStep(post({ action: 'confirm', token: raw, itemId: 'i2', step: 'Printed' }), db.ports, lim);
    expect(c.body.state).toBe('recorded');
    const replay = await handleVendorStep(post({ action: 'confirm', token: raw, itemId: 'i2', step: 'Printed' }), db.ports, lim);
    expect(replay.body.state).toBe('already_done');
    expect(db.state.items[1]!.doneSteps).toEqual(['Paper OK', 'Printed']);
  });
  it('rate limits a client and a single token', async () => {
    const raw = generateToken();
    const db = fakeDb(stepToken({ tokenHash: await hashToken(raw) }), [item()]);
    const lim = createRateLimiter(3, 60_000);
    const codes: number[] = [];
    for (let n = 0; n < 5; n++) codes.push((await handleVendorStep(post({ action: 'view', token: raw }), db.ports, lim)).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    const later = await handleVendorStep({ ...post({ action: 'view', token: raw }), nowMs: NOW + 61_000 }, db.ports, lim);
    expect(later.status).toBe(200);
  });
});

describe('messages', () => {
  const items = [{ code: 'PIC001', desc: 'Carton <b>100</b>ml', qty: 5000, dueText: '20 Dec 2026', step: 'Printed', url: 'https://app.example/v/AAAAAAAAAAAAAAAAAAAAAA' }];
  it('builds a mail-safe tracker email without forms, scripts, customer name or rates', () => {
    const html = trackerEmailHtml('ALPHA', 'Arjun Print and Pack', items);
    expect(html).toContain('href="https://app.example/v/AAAAAAAAAAAAAAAAAAAAAA"');
    expect(html).toContain('Tap when done: Printed');
    expect(html).toContain('Carton &lt;b&gt;100&lt;/b&gt;ml');
    expect(html).not.toMatch(/<form|<script|<input|<img|biodeal|rate/i);
  });
  it('shows the stepper in the email: done with date, next as the link, later greyed, no script or form', () => {
    const html = trackerEmailHtml('ALPHA', 'Arjun Print and Pack', [{ ...items[0]!, steps: [
      { name: 'Paper OK', state: 'done', on: '2026-12-12' }, { name: 'Printed', state: 'next', on: null }, { name: 'Cutting', state: 'later', on: null }] }]);
    expect(html).toContain('Paper OK');
    expect(html).toContain('12 Dec 2026');
    expect(html.match(/href="/g)).toHaveLength(1);
    expect(html).toContain('Tap when done: Printed');
    expect(html).toMatch(/color:#9a9a9a[^>]*>[^<]*Cutting/);
    expect(html).not.toMatch(/<form|<script|<input|<img|biodeal|rate/i);
  });
  it('still builds without a stepper', () => expect(trackerEmailHtml('A', 'B', items)).toContain('Tap when done: Printed'));
  it('normalises Indian numbers and refuses junk', () => {
    expect(normalizePhone('98765 43210')).toBe('919876543210');
    expect(normalizePhone('+91 98765-43210')).toBe('919876543210');
    expect(normalizePhone('09876543210')).toBe('919876543210');
    expect(normalizePhone('0091 9876543210')).toBe('919876543210');
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('')).toBeNull();
  });
  it('builds a wa.me link with one link in the text', () => {
    const text = whatsappText('ALPHA', 'Arjun Print and Pack', 2, 'https://app.example/v/AAAAAAAAAAAAAAAAAAAAAA');
    const u = whatsappUrl('98765 43210', text);
    expect(u.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(decodeURIComponent(u.split('text=')[1]!)).toBe(text);
    expect(text.match(/https?:\/\//g)).toHaveLength(1);
    expect(whatsappUrl(null, 'hi')).toBe('https://wa.me/?text=hi');
  });
});
