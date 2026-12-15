import { describe, expect, it } from 'vitest';
import {
  MIN_SECRET_BYTES, NOTIFY_TYPES, buildPayload, classifyPushSupport, installCardDismissed, isAllowedPushEndpoint, isStrongSecret, normalizePrefs,
  planDeliveries, runDispatch, runTest, safeUrl, secretMatches,
  type DispatchDb, type PendingNotification, type PushSender, type PushSub,
} from '../src/push';
import { corsHeaders } from '../src/cors';

const T1 = 'tenant-1';
const note = (over: Partial<PendingNotification> = {}): PendingNotification => ({
  id: 'n1', tenant_id: T1, kind: 'new_po', dedupe_key: 'po:1', title: 'New PO received', body: 'PO 4500 from Biodeal', url: '/#inbox', ...over,
});
const sub = (over: Partial<PushSub> = {}): PushSub => ({
  id: 's1', tenant_id: T1, user_id: 'u1', endpoint: 'https://fcm.googleapis.com/fcm/send/1', p256dh: 'k', auth: 'a', prefs: {}, revoked_at: null, ...over,
});

describe('prefs', () => {
  it('defaults every type to on', () => {
    expect(Object.values(normalizePrefs(undefined)).every(Boolean)).toBe(true);
    expect(Object.keys(normalizePrefs(null))).toEqual([...NOTIFY_TYPES]);
  });
  it('only an explicit false turns a type off, junk is ignored', () => {
    const p = normalizePrefs({ delay: false, new_po: 'no', bogus: false, vendor_step: 0 });
    expect(p.delay).toBe(false);
    expect(p.new_po).toBe(true);
    expect(p.vendor_step).toBe(true);
    expect('bogus' in p).toBe(false);
  });
});

describe('safeUrl', () => {
  it.each([
    ['/#inbox', '/#inbox'],
    ['/#po/4500', '/#po/4500'],
    ['https://evil.example/', '/#today'],
    ['//evil.example', '/#today'],
    ['/\\evil.example', '/#today'],
    ['/\\/evil.example', '/#today'],
    ['/\tevil.example', '/#today'],
    ['/\t/evil.example', '/#today'],
    ['/\n/evil.example', '/#today'],
    ['/\r/evil.example', '/#today'],
    ['\t//evil.example', '/#today'],
    [' //evil.example', '/#today'],
    ['/%2F/evil.example', '/%2F/evil.example'],
    ['/../..//evil.example', '/#today'],
    ['///evil.example', '/#today'],
    ['\\\\evil.example', '/#today'],
    ['/#a\tb', '/#today'],
    ['javascript:alert(1)', '/#today'],
    [undefined, '/#today'],
    [42, '/#today'],
  ])('%s', (input, out) => expect(safeUrl(input)).toBe(out));
});

describe('buildPayload', () => {
  it('carries type, tag and a safe url', () => {
    expect(buildPayload(note({ url: 'https://evil.example' }))).toEqual({
      title: 'New PO received', body: 'PO 4500 from Biodeal', url: '/#today', tag: 'po:1', type: 'new_po',
    });
  });
  it('stays well under the 3 KB limit even for huge text', () => {
    const p = buildPayload(note({ title: 'x'.repeat(5000), body: 'y'.repeat(5000) }));
    expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThan(1000);
  });
});

describe('planDeliveries', () => {
  it('routes one push per notification to each subscription', () => {
    const plan = planDeliveries([note(), note({ id: 'n2', dedupe_key: 'po:2' })], [sub(), sub({ id: 's2', endpoint: 'https://web.push.apple.com/e2' })]);
    expect(plan.deliveries).toHaveLength(4);
    expect(plan.unrouted).toEqual([]);
  });
  it('respects each subscription toggles', () => {
    const plan = planDeliveries(
      [note({ kind: 'delay', id: 'd', dedupe_key: 'd1' })],
      [sub({ prefs: { delay: false } }), sub({ id: 's2', endpoint: 'https://web.push.apple.com/e2' })],
    );
    expect(plan.deliveries.map((d) => d.sub.id)).toEqual(['s2']);
  });
  it('reports notifications nobody wants as unrouted so they are not retried', () => {
    const plan = planDeliveries([note({ kind: 'vendor_step' })], [sub({ prefs: { vendor_step: false } })]);
    expect(plan.deliveries).toEqual([]);
    expect(plan.unrouted).toEqual(['n1']);
  });
  it('never sends to revoked subscriptions or other tenants', () => {
    const plan = planDeliveries([note()], [sub({ revoked_at: '2026-12-01T00:00:00Z' }), sub({ id: 's9', tenant_id: 'other' })]);
    expect(plan.deliveries).toEqual([]);
    expect(plan.unrouted).toEqual(['n1']);
  });
  it('sends exactly 5 individually', () => {
    const five = Array.from({ length: 5 }, (_, i) => note({ id: `n${i}`, dedupe_key: `po:${i}` }));
    expect(planDeliveries(five, [sub()]).deliveries).toHaveLength(5);
  });
  it('folds more than 5 into one summary push per subscription', () => {
    const six = Array.from({ length: 6 }, (_, i) => note({ id: `n${i}`, dedupe_key: `po:${i}`, kind: i < 4 ? 'new_po' : 'delay' }));
    const plan = planDeliveries(six, [sub()]);
    expect(plan.deliveries).toHaveLength(1);
    const d = plan.deliveries[0]!;
    expect(d.summary).toBe(true);
    expect(d.notificationIds).toHaveLength(6);
    expect(d.payload.title).toBe('6 new updates');
    expect(d.payload.body).toBe('4 new POs, 2 delays');
    expect(d.payload.url).toBe('/#today');
  });
  it('toggled-off types do not count toward the summary threshold', () => {
    const six = Array.from({ length: 6 }, (_, i) => note({ id: `n${i}`, dedupe_key: `k${i}`, kind: i < 3 ? 'delay' : 'new_po' }));
    const plan = planDeliveries(six, [sub({ prefs: { delay: false } })]);
    expect(plan.deliveries).toHaveLength(3);
    expect(plan.deliveries.every((d) => !d.summary)).toBe(true);
  });
  it('drops a repeated dedupe_key inside one batch', () => {
    const plan = planDeliveries([note(), note({ id: 'n2' })], [sub()]);
    expect(plan.deliveries).toHaveLength(1);
    expect(plan.duplicates).toEqual(['n2']);
  });
  it('test notifications ignore toggles', () => {
    const prefs = Object.fromEntries(NOTIFY_TYPES.map((t) => [t, false]));
    const plan = planDeliveries([note({ kind: 'test', dedupe_key: 'test:u1:1' })], [sub({ prefs })]);
    expect(plan.deliveries).toHaveLength(1);
  });
});

describe('isAllowedPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc:APA91b-_x',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
    'https://web.push.apple.com/QGx',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYA',
  ])('accepts %s', (u) => expect(isAllowedPushEndpoint(u)).toBe(true));
  it.each([
    ['http, not https', 'http://fcm.googleapis.com/fcm/send/1'],
    ['an unknown host', 'https://push.example/1'],
    ['a look-alike suffix', 'https://evilpush.apple.com.attacker.example/x'],
    ['a prefix that is not a subdomain', 'https://notfcm.googleapis.com/x'],
    ['another googleapis host', 'https://storage.googleapis.com/bucket/x'],
    ['user info', 'https://fcm.googleapis.com@evil.example/x'],
    ['user info before the real host', 'https://evil.example@fcm.googleapis.com/x'],
    ['a port', 'https://fcm.googleapis.com:8443/x'],
    ['an ip address', 'https://169.254.169.254/latest'],
    ['localhost', 'https://localhost/x'],
    ['a backslash host trick', 'https://evil.example\\@fcm.googleapis.com/x'],
    ['whitespace', 'https://fcm.googleapis.com/x y'],
    ['too long', 'https://fcm.googleapis.com/' + 'a'.repeat(2100)],
    ['not a url', 'not a url'],
    ['empty', ''],
  ])('refuses %s', (_why, u) => expect(isAllowedPushEndpoint(u)).toBe(false));
  it('refuses non-strings', () => {
    expect(isAllowedPushEndpoint(undefined)).toBe(false);
    expect(isAllowedPushEndpoint(7)).toBe(false);
  });
});

describe('push hook secret', () => {
  const strong = 'a'.repeat(MIN_SECRET_BYTES);
  it('needs at least 32 bytes', () => {
    expect(isStrongSecret(strong)).toBe(true);
    expect(isStrongSecret('a'.repeat(MIN_SECRET_BYTES - 1))).toBe(false);
    expect(isStrongSecret('')).toBe(false);
    expect(isStrongSecret(undefined)).toBe(false);
  });
  it('counts bytes, not characters', () => expect(isStrongSecret('é'.repeat(16))).toBe(true));
  it('matches only the same secret', async () => {
    expect(await secretMatches(strong, strong)).toBe(true);
    expect(await secretMatches('b'.repeat(MIN_SECRET_BYTES), strong)).toBe(false);
    expect(await secretMatches(strong + 'x', strong)).toBe(false);
  });
  it('never matches an empty or missing value, even when the expected secret is empty', async () => {
    expect(await secretMatches('', strong)).toBe(false);
    expect(await secretMatches(null, strong)).toBe(false);
    expect(await secretMatches('', '')).toBe(false);
  });
});

describe('corsHeaders', () => {
  const app = 'https://pressloop.example.workers.dev';
  it('answers only the configured origin', () => {
    expect(corsHeaders(app, app)?.['access-control-allow-origin']).toBe(app);
    expect(corsHeaders(app, app + '/')?.['access-control-allow-origin']).toBe(app);
  });
  it('gives nothing to other origins, to no origin, or when none is configured', () => {
    expect(corsHeaders('https://evil.example', app)).toBeNull();
    expect(corsHeaders(null, app)).toBeNull();
    expect(corsHeaders(app, '')).toBeNull();
    expect(corsHeaders('null', app)).toBeNull();
  });
  it('varies on origin and allows only POST', () => {
    const h = corsHeaders(app, app)!;
    expect(h.vary).toBe('origin');
    expect(h['access-control-allow-methods']).toBe('POST, OPTIONS');
    expect(h['access-control-allow-origin']).not.toBe('*');
  });
});

describe('classifyPushSupport', () => {
  const iphone = (v: string) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${v} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v.split('_')[0]}.${v.split('_')[1]} Mobile/15E148 Safari/604.1`;
  const base = { standalone: false, hasPushApi: true, ua: 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36' };
  it('android chrome is fine in a tab', () => expect(classifyPushSupport(base)).toBe('ok'));
  it('ios safari tab needs install first', () => expect(classifyPushSupport({ ...base, ua: iphone('17_2'), hasPushApi: false })).toBe('needs-install-ios'));
  it('ios older than 16.4 cannot push', () => expect(classifyPushSupport({ ...base, ua: iphone('16_3'), hasPushApi: false })).toBe('ios-too-old'));
  it('ios 16.4 installed app can push', () => expect(classifyPushSupport({ ...base, ua: iphone('16_4'), standalone: true })).toBe('ok'));
  it('ipad desktop-class ua counts as ios', () => {
    expect(classifyPushSupport({ ...base, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.2 Safari/605.1.15', maxTouchPoints: 5, hasPushApi: false })).toBe('needs-install-ios');
  });
  it('ios browser other than safari asks to open in safari', () => {
    expect(classifyPushSupport({ ...base, ua: iphone('17_2').replace('Version/17.2 Mobile', 'CriOS/130 Mobile'), hasPushApi: false })).toBe('ios-use-safari');
  });
  it('no push api elsewhere is unsupported', () => expect(classifyPushSupport({ ...base, hasPushApi: false })).toBe('unsupported'));
});

// ---- dispatch orchestration with fakes ----
function fakeDb(pending: PendingNotification[], subs: PushSub[]) {
  const log = { sent: [] as string[], sentErr: new Map<string, string | null>(), released: [] as string[], subs: [] as string[], tests: new Set<string>() };
  const db: DispatchDb = {
    claim: async (limit) => pending.slice(0, limit),
    subscriptionsForTenants: async (ids) => subs.filter((s) => ids.includes(s.tenant_id)),
    subscriptionsForUser: async (uid) => subs.filter((s) => s.user_id === uid && !s.revoked_at),
    markSent: async (ids, err) => { ids.forEach((i) => { log.sent.push(i); log.sentErr.set(i, err ?? null); }); },
    release: async (ids) => { log.released.push(...ids); },
    recordSub: async (id, r) => { log.subs.push(`${id}:${r}`); },
    insertTest: async (tenant, key) => { if (log.tests.has(key)) return null; log.tests.add(key); return note({ id: 'test1', tenant_id: tenant, kind: 'test', dedupe_key: key, title: 'Test', body: 'ok' }); },
  };
  return { db, log };
}
const senderWith = (status: (endpoint: string) => number): { sender: PushSender; calls: string[] } => {
  const calls: string[] = [];
  return { calls, sender: { send: async (s, body) => { calls.push(`${s.id}|${body}`); return status(s.endpoint); } } };
};

describe('runDispatch', () => {
  it('sends, marks sent and records subscription success', async () => {
    const { db, log } = fakeDb([note()], [sub()]);
    const { sender, calls } = senderWith(() => 201);
    const r = await runDispatch(db, sender, 20);
    expect(r).toEqual({ sent: 1, failed: 0, revoked: 0, summarized: 0 });
    expect(calls).toHaveLength(1);
    expect(log.sent).toEqual(['n1']);
    expect(log.subs).toEqual(['s1:ok']);
  });
  it('revokes a subscription on 410 and leaves the notification retryable', async () => {
    const { db, log } = fakeDb([note()], [sub()]);
    const r = await runDispatch(db, senderWith(() => 410).sender, 20);
    expect(r).toMatchObject({ sent: 0, failed: 1, revoked: 1 });
    expect(log.subs).toEqual(['s1:gone']);
    expect(log.released).toEqual(['n1']);
    expect(log.sent).toEqual([]);
  });
  it('keeps a notification sent when one of two devices succeeds', async () => {
    const { db, log } = fakeDb([note()], [sub(), sub({ id: 's2', endpoint: 'https://updates.push.services.mozilla.com/bad' })]);
    await runDispatch(db, senderWith((e) => (e.endsWith('/bad') ? 500 : 201)).sender, 20);
    expect(log.sent).toEqual(['n1']);
    expect(log.released).toEqual([]);
    expect(log.subs.sort()).toEqual(['s1:ok', 's2:fail']);
  });
  it('a 5xx releases for retry', async () => {
    const { db, log } = fakeDb([note()], [sub()]);
    await runDispatch(db, senderWith(() => 503).sender, 20);
    expect(log.released).toEqual(['n1']);
  });
  it('marks notifications with no wanting device as sent with a reason', async () => {
    const { db, log } = fakeDb([note({ kind: 'delay' })], [sub({ prefs: { delay: false } })]);
    const { sender, calls } = senderWith(() => 201);
    await runDispatch(db, sender, 20);
    expect(calls).toEqual([]);
    expect(log.sent).toEqual(['n1']);
    expect(log.sentErr.get('n1')).toBe('no_recipient');
  });
  it('sends one summary for a burst and counts it', async () => {
    const burst = Array.from({ length: 8 }, (_, i) => note({ id: `n${i}`, dedupe_key: `po:${i}` }));
    const { db, log } = fakeDb(burst, [sub()]);
    const { sender, calls } = senderWith(() => 201);
    const r = await runDispatch(db, sender, 20);
    expect(calls).toHaveLength(1);
    expect(r.summarized).toBe(1);
    expect(log.sent).toHaveLength(8);
  });
  it('does nothing when the queue is empty', async () => {
    const { db } = fakeDb([], [sub()]);
    expect(await runDispatch(db, senderWith(() => 201).sender, 20)).toEqual({ sent: 0, failed: 0, revoked: 0, summarized: 0 });
  });
});

describe('endpoint re-check before sending', () => {
  it('never calls out to a host that is not a push service and revokes the row', async () => {
    const bad = sub({ endpoint: 'https://169.254.169.254/latest/meta-data' });
    const { db, log } = fakeDb([note()], [bad]);
    const { sender, calls } = senderWith(() => 201);
    const r = await runDispatch(db, sender, 20);
    expect(calls).toEqual([]);
    expect(r).toMatchObject({ sent: 0, failed: 1, revoked: 1 });
    expect(log.subs).toEqual(['s1:gone']);
    expect(log.released).toEqual(['n1']);
  });
  it('still sends to the good device next to a bad one', async () => {
    const { db, log } = fakeDb([note()], [sub({ id: 'bad', endpoint: 'http://localhost/x' }), sub()]);
    const { sender, calls } = senderWith(() => 201);
    await runDispatch(db, sender, 20);
    expect(calls).toHaveLength(1);
    expect(log.sent).toEqual(['n1']);
  });
  it('the test button also refuses a bad endpoint', async () => {
    const { db } = fakeDb([], [sub({ endpoint: 'https://evil.example/x' })]);
    const { sender, calls } = senderWith(() => 201);
    expect((await runTest(db, sender, 'u1', '2026-12-15T10:00:00.000Z')).status).toBe('failed');
    expect(calls).toEqual([]);
  });
});

describe('runTest', () => {
  it('sends only to the caller and ignores toggles', async () => {
    const prefs = Object.fromEntries(NOTIFY_TYPES.map((t) => [t, false]));
    const { db } = fakeDb([], [sub({ prefs }), sub({ id: 's2', user_id: 'other', endpoint: 'https://web.push.apple.com/e2' })]);
    const { sender, calls } = senderWith(() => 201);
    const r = await runTest(db, sender, 'u1', '2026-12-15T10:00:30.000Z');
    expect(r).toEqual({ status: 'sent', sent: 1 });
    expect(calls[0]).toMatch(/^s1\|/);
  });
  it('is limited to one per minute', async () => {
    const { db } = fakeDb([], [sub()]);
    const { sender } = senderWith(() => 201);
    expect((await runTest(db, sender, 'u1', '2026-12-15T10:00:05.000Z')).status).toBe('sent');
    expect((await runTest(db, sender, 'u1', '2026-12-15T10:00:50.000Z')).status).toBe('rate_limited');
    expect((await runTest(db, sender, 'u1', '2026-12-15T10:01:05.000Z')).status).toBe('sent');
  });
  it('says so when the caller has no subscription', async () => {
    const { db } = fakeDb([], []);
    expect(await runTest(db, senderWith(() => 201).sender, 'u1', '2026-12-15T10:00:00.000Z')).toEqual({ status: 'no_subscription', sent: 0 });
  });
});

describe('installCardDismissed', () => {
  const now = Date.UTC(2026, 11, 15, 10);
  const day = 86_400_000;
  it('is visible when never dismissed or the value is junk', () => {
    expect(installCardDismissed(null, now)).toBe(false);
    expect(installCardDismissed('abc', now)).toBe(false);
    expect(installCardDismissed('0', now)).toBe(false);
  });
  it('is hidden for 14 days, then shows again', () => {
    expect(installCardDismissed(String(now - 13 * day), now)).toBe(true);
    expect(installCardDismissed(String(now - 14 * day), now)).toBe(false);
  });
  it('ignores a stamp from the future', () => expect(installCardDismissed(String(now + day), now)).toBe(false));
});
