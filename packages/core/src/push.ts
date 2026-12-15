/**
 * Push notification rules, shared by the web app, the Apps Script bridge docs and the push-dispatch Edge Function.
 * This file must stay dependency free and import nothing: Deno loads it directly from supabase/functions/push-dispatch.
 */

export const NOTIFY_TYPES = ['new_po', 'vendor_reply', 'vendor_step', 'delay', 'reminder_ready', 'draft_attention'] as const;
export type NotifyType = (typeof NOTIFY_TYPES)[number];
export type NotificationKind = NotifyType | 'test';
export type NotifyPrefs = Record<NotifyType, boolean>;

export const NOTIFY_INFO: Record<NotifyType, { label: string; hint: string; one: string; many: string }> = {
  new_po: { label: 'New PO received', hint: 'A customer PO arrived in Gmail.', one: 'new PO', many: 'new POs' },
  vendor_reply: { label: 'Vendor sent quote rates', hint: 'A vendor replied to a quote request with rates.', one: 'quote reply', many: 'quote replies' },
  vendor_step: { label: 'Vendor ticked a production step', hint: 'A vendor marked a step done on the tracker.', one: 'production update', many: 'production updates' },
  delay: { label: 'An item became late', hint: 'A delivery date moved later, or an item went past its date.', one: 'delay', many: 'delays' },
  reminder_ready: { label: 'Reminder ready to approve', hint: 'An automatic vendor reminder is waiting for your tap.', one: 'reminder to approve', many: 'reminders to approve' },
  draft_attention: { label: 'Gmail draft needs a look', hint: 'A draft went missing or was edited in two places.', one: 'draft to check', many: 'drafts to check' },
};

export const SUMMARY_THRESHOLD = 5;
const MAX_TITLE = 80;
const MAX_BODY = 240;
const FALLBACK_URL = '/#today';

const isType = (v: unknown): v is NotifyType => typeof v === 'string' && (NOTIFY_TYPES as readonly string[]).includes(v);

/** Missing or malformed values mean "on", so a new type reaches people until they switch it off. */
export function normalizePrefs(raw: unknown): NotifyPrefs {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = {} as NotifyPrefs;
  for (const t of NOTIFY_TYPES) out[t] = src[t] !== false;
  return out;
}

/** Only same-origin hash routes may be opened from a notification. */
export function safeUrl(url: unknown): string {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : FALLBACK_URL;
}

export interface PendingNotification {
  id: string;
  tenant_id: string;
  kind: NotificationKind;
  dedupe_key: string;
  title: string;
  body: string;
  url: string;
}

export interface PushSub {
  id: string;
  tenant_id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  prefs: unknown;
  revoked_at: string | null;
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  type: NotificationKind | 'summary';
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function buildPayload(n: PendingNotification): PushPayload {
  return { title: clip(n.title, MAX_TITLE), body: clip(n.body, MAX_BODY), url: safeUrl(n.url), tag: n.dedupe_key, type: n.kind };
}

export interface Delivery {
  sub: PushSub;
  payload: PushPayload;
  notificationIds: string[];
  summary: boolean;
}

export interface DeliveryPlan {
  deliveries: Delivery[];
  /** notifications no device wants, so they must not be retried */
  unrouted: string[];
  /** repeats of a dedupe_key already in this batch */
  duplicates: string[];
}

function summaryPayload(tenantId: string, items: PendingNotification[]): PushPayload {
  const parts = NOTIFY_TYPES.flatMap((t) => {
    const n = items.filter((i) => i.kind === t).length;
    return n ? [`${n} ${n === 1 ? NOTIFY_INFO[t].one : NOTIFY_INFO[t].many}`] : [];
  });
  return { title: `${items.length} new updates`, body: parts.join(', '), url: FALLBACK_URL, tag: `summary:${tenantId}`, type: 'summary' };
}

/** Decides who gets what: respects each device's toggles and folds a burst into one summary per device. */
export function planDeliveries(pending: PendingNotification[], subs: PushSub[]): DeliveryPlan {
  const seen = new Set<string>();
  const unique: PendingNotification[] = [];
  const duplicates: string[] = [];
  for (const n of pending) {
    const key = `${n.tenant_id}|${n.dedupe_key}`;
    if (seen.has(key)) duplicates.push(n.id);
    else { seen.add(key); unique.push(n); }
  }
  const deliveries: Delivery[] = [];
  const routed = new Set<string>();
  for (const sub of subs) {
    if (sub.revoked_at) continue;
    const prefs = normalizePrefs(sub.prefs);
    const wanted = unique.filter((n) => n.tenant_id === sub.tenant_id && (n.kind === 'test' || prefs[n.kind]));
    if (!wanted.length) continue;
    wanted.forEach((n) => routed.add(n.id));
    if (wanted.length > SUMMARY_THRESHOLD) {
      deliveries.push({ sub, payload: summaryPayload(sub.tenant_id, wanted), notificationIds: wanted.map((n) => n.id), summary: true });
    } else {
      wanted.forEach((n) => deliveries.push({ sub, payload: buildPayload(n), notificationIds: [n.id], summary: false }));
    }
  }
  return { deliveries, unrouted: unique.filter((n) => !routed.has(n.id)).map((n) => n.id), duplicates };
}

/** Compares secrets without stopping at the first different character. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type PushSupport = 'ok' | 'needs-install-ios' | 'ios-too-old' | 'ios-use-safari' | 'unsupported';

export interface SupportInput {
  ua: string;
  standalone: boolean;
  hasPushApi: boolean;
  maxTouchPoints?: number;
}

/** Tells the settings screen what to explain. iOS only offers push to an app opened from the Home Screen, from 16.4. */
export function classifyPushSupport(i: SupportInput): PushSupport {
  const iosDevice = /iPhone|iPad|iPod/.test(i.ua) || (/Macintosh/.test(i.ua) && (i.maxTouchPoints ?? 0) > 1);
  if (!iosDevice) return i.hasPushApi ? 'ok' : 'unsupported';
  const m = /OS (\d+)[_.](\d+)/.exec(i.ua) ?? /Version\/(\d+)\.(\d+)/.exec(i.ua);
  const major = m ? Number(m[1]) : 0;
  const minor = m ? Number(m[2]) : 0;
  if (major < 16 || (major === 16 && minor < 4)) return 'ios-too-old';
  if (i.standalone) return i.hasPushApi ? 'ok' : 'unsupported';
  if (/CriOS|FxiOS|EdgiOS|GSA\/|FBAN|FBAV|Instagram|Line\//.test(i.ua)) return 'ios-use-safari';
  return 'needs-install-ios';
}

export const INSTALL_DISMISS_DAYS = 14;

/** The install card stays hidden for two weeks after it is dismissed. `raw` is the stored UTC millisecond instant. */
export function installCardDismissed(raw: string | null, nowMs: number): boolean {
  if (raw === null) return false;
  const at = Number(raw);
  return Number.isFinite(at) && at > 0 && at <= nowMs && nowMs - at < INSTALL_DISMISS_DAYS * 86_400_000;
}

// ---- dispatch orchestration: the Edge Function plugs real Postgres and web-push into these ports ----

export interface DispatchDb {
  /** claim_notifications(): marks rows claimed and counts the attempt */
  claim(limit: number): Promise<PendingNotification[]>;
  subscriptionsForTenants(tenantIds: string[]): Promise<PushSub[]>;
  /** live (not revoked) subscriptions of one user */
  subscriptionsForUser(userId: string): Promise<PushSub[]>;
  markSent(ids: string[], error: string | null): Promise<void>;
  /** puts rows back in the queue for the next sweep */
  release(ids: string[], error: string): Promise<void>;
  recordSub(subId: string, result: 'ok' | 'fail' | 'gone'): Promise<void>;
  /** inserts an already-claimed test notification, or null when that dedupe key exists */
  insertTest(tenantId: string, dedupeKey: string): Promise<PendingNotification | null>;
}

export interface PushSender {
  /** resolves with the push service's HTTP status; may reject on network errors */
  send(sub: PushSub, body: string, opts: { ttl: number; urgency: 'high' | 'normal' }): Promise<number>;
}

export interface DispatchResult { sent: number; failed: number; revoked: number; summarized: number }

async function statusOf(sender: PushSender, d: Delivery): Promise<number> {
  const urgent = !d.summary && d.payload.type === 'new_po';
  try {
    return await sender.send(d.sub, JSON.stringify(d.payload), { ttl: 86_400, urgency: urgent ? 'high' : 'normal' });
  } catch {
    return 0;
  }
}

/** Sends every delivery, records each device's outcome and returns which notifications reached at least one device. */
async function deliver(db: DispatchDb, sender: PushSender, deliveries: Delivery[]): Promise<DispatchResult & { delivered: Set<string>; attempted: Set<string> }> {
  const r = { sent: 0, failed: 0, revoked: 0, summarized: 0 };
  const delivered = new Set<string>();
  const attempted = new Set<string>();
  const outcome = new Map<string, 'ok' | 'fail' | 'gone'>();
  for (const d of deliveries) {
    d.notificationIds.forEach((id) => attempted.add(id));
    if (outcome.get(d.sub.id) === 'gone') { r.failed++; continue; }
    const status = await statusOf(sender, d);
    if (status >= 200 && status < 300) {
      r.sent++;
      if (d.summary) r.summarized++;
      d.notificationIds.forEach((id) => delivered.add(id));
      if (outcome.get(d.sub.id) !== 'gone') outcome.set(d.sub.id, 'ok');
    } else {
      r.failed++;
      if (status === 404 || status === 410) { r.revoked++; outcome.set(d.sub.id, 'gone'); }
      else if (!outcome.has(d.sub.id)) outcome.set(d.sub.id, 'fail');
    }
  }
  for (const [id, o] of outcome) await db.recordSub(id, o);
  return { ...r, delivered, attempted };
}

export async function runDispatch(db: DispatchDb, sender: PushSender, limit: number): Promise<DispatchResult> {
  const pending = await db.claim(limit);
  if (!pending.length) return { sent: 0, failed: 0, revoked: 0, summarized: 0 };
  const subs = await db.subscriptionsForTenants([...new Set(pending.map((n) => n.tenant_id))]);
  const plan = planDeliveries(pending, subs);
  if (plan.unrouted.length) await db.markSent(plan.unrouted, 'no_recipient');
  if (plan.duplicates.length) await db.markSent(plan.duplicates, 'duplicate');
  const { delivered, attempted, ...counts } = await deliver(db, sender, plan.deliveries);
  if (delivered.size) await db.markSent([...delivered], null);
  const retry = [...attempted].filter((id) => !delivered.has(id));
  if (retry.length) await db.release(retry, 'push_failed');
  return counts;
}

export interface TestResult { status: 'sent' | 'failed' | 'rate_limited' | 'no_subscription'; sent: number }

/** The Settings "Send test notification" button: the caller's own devices only, one per minute. */
export async function runTest(db: DispatchDb, sender: PushSender, userId: string, nowIso: string): Promise<TestResult> {
  const subs = await db.subscriptionsForUser(userId);
  const first = subs[0];
  if (!first) return { status: 'no_subscription', sent: 0 };
  const minute = Math.floor(Date.parse(nowIso) / 60_000);
  const note = await db.insertTest(first.tenant_id, `test:${userId}:${minute}`);
  if (!note) return { status: 'rate_limited', sent: 0 };
  const { sent, delivered } = await deliver(db, sender, planDeliveries([note], subs.filter((s) => s.tenant_id === first.tenant_id)).deliveries);
  await db.markSent([note.id], delivered.size ? null : 'push_failed');
  return { status: sent > 0 ? 'sent' : 'failed', sent };
}
