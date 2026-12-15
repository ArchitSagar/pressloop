/**
 * Vendor tap-to-confirm links: tokens, the rules for accepting a step, the email and WhatsApp text, and the
 * request handler behind the `vendor-step` Edge Function. Dependency free so Deno can load this file directly.
 */

export const TOKEN_TTL_DAYS = 14;
export const TOKEN_LENGTH = 22; // 16 random bytes in base64url
export const STEP_TIME_ZONE = 'Asia/Kolkata';

export type TokenKind = 'step' | 'session';
export type ItemKind = 'box' | 'label';

const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** 128 random bits as 22 URL-safe characters. */
export function generateToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return b64url(bytes);
}

export const isWellFormedToken = (t: unknown): t is string => typeof t === 'string' && TOKEN_RE.test(t);

/** Lower-case hex SHA-256. Only this value is stored. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const expiryFrom = (nowMs: number): string => new Date(nowMs + TOKEN_TTL_DAYS * 86_400_000).toISOString();

/** The calendar date in India for an instant, so a step ticked at 1 a.m. is dated that day. */
export const kolkataDate = (nowMs: number): string => new Date(nowMs).toLocaleDateString('en-CA', { timeZone: STEP_TIME_ZONE });

export function sameDigest(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Labels are only ever ticked at printing. Cartons use the whole configured list. */
export function vendorStepsFor(kind: ItemKind, configured: string[]): string[] {
  return kind === 'label' ? configured.filter((s) => s.trim().toLowerCase() === 'printed') : configured;
}

/** The first step in the list that is not done yet, or null when all are. */
export function nextStep(list: string[], done: string[]): string | null {
  return list.find((s) => !done.includes(s)) ?? null;
}

export type StepState = 'done' | 'next' | 'later';
/** One step of an item as the vendor sees it. `on` is the India date the step was ticked, or null. */
export interface StepperEntry { name: string; state: StepState; on: string | null }

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Every step the vendor may see for an item: done ones with their date, the first open one as next, the rest later. */
export function stepperFor(kind: ItemKind, configured: string[], doneSteps: string[], doneOn: Record<string, string> | undefined): StepperEntry[] {
  const list = vendorStepsFor(kind, configured);
  const next = nextStep(list, doneSteps);
  return list.map((name) => {
    if (doneSteps.includes(name)) {
      const on = doneOn?.[name];
      return { name, state: 'done', on: on && PLAIN_DATE.test(on) ? on : null };
    }
    return { name, state: name === next ? 'next' : 'later', on: null };
  });
}

export interface OpenItem { id: string; code: string; desc: string; qty: number; due: string; kind: ItemKind; doneSteps: string[]; doneOn?: Record<string, string>; steps?: string[] }
export interface TrackerLine { itemId: string; code: string; desc: string; qty: number; due: string; step: string; stepper: StepperEntry[] }

/** One line per open item with the step the vendor should tick next. Items with nothing left to tick are left out. */
export function trackerPlan(items: OpenItem[], configured: (kind: ItemKind) => string[]): TrackerLine[] {
  return items.flatMap((i) => {
    const step = nextStep(vendorStepsFor(i.kind, configured(i.kind)), i.doneSteps);
    return step ? [{ itemId: i.id, code: i.code, desc: i.desc, qty: i.qty, due: i.due, step, stepper: stepperFor(i.kind, configured(i.kind), i.doneSteps, i.doneOn) }] : [];
  }).sort((a, b) => a.due.localeCompare(b.due) || a.code.localeCompare(b.code));
}

export interface TokenFacts {
  tokenHash: string;
  kind: TokenKind;
  vendorId: string;
  itemId: string | null;
  step: string | null;
  expiresAtMs: number;
  usedAtMs: number | null;
}

export interface ItemFacts {
  id: string;
  vendorId: string | null;
  code: string;
  desc: string;
  qty: number;
  due: string;
  kind: ItemKind;
  inProduction: boolean;
  delivered: boolean;
  doneSteps: string[];
  /** India date each done step was ticked, step name to YYYY-MM-DD. Only used to draw the stepper. */
  doneOn?: Record<string, string>;
  /** the tenant's configured steps for this kind of item, in order */
  steps: string[];
}

export type RefusalReason = 'invalid' | 'expired' | 'used' | 'wrong_item' | 'not_available' | 'step_not_allowed' | 'out_of_order' | 'already_done';
export type ConfirmDecision = { ok: true; itemId: string; step: string } | { ok: false; reason: RefusalReason };

/**
 * Decides whether a tap may record a step. Used for the confirmation page (nothing is written) and again, with the same
 * rules, inside the database function that records it.
 */
export function decideConfirm(token: TokenFacts | null, item: ItemFacts | null, ask: { itemId: string | null; step: string | null }, nowMs: number): ConfirmDecision {
  if (!token) return { ok: false, reason: 'invalid' };
  if (nowMs >= token.expiresAtMs) return { ok: false, reason: 'expired' };
  if (token.kind === 'step' && token.usedAtMs !== null) return { ok: false, reason: 'used' };
  const itemId = token.kind === 'step' ? token.itemId : ask.itemId;
  const step = token.kind === 'step' ? token.step : ask.step;
  if (!itemId || !step) return { ok: false, reason: 'invalid' };
  if (token.kind === 'step' && ((ask.itemId && ask.itemId !== itemId) || (ask.step && ask.step !== step))) return { ok: false, reason: 'wrong_item' };
  if (!item || item.id !== itemId || item.vendorId !== token.vendorId) return { ok: false, reason: 'wrong_item' };
  if (!item.inProduction || item.delivered) return { ok: false, reason: 'not_available' };
  const list = vendorStepsFor(item.kind, item.steps);
  if (!list.includes(step)) return { ok: false, reason: 'step_not_allowed' };
  if (item.doneSteps.includes(step)) return { ok: false, reason: 'already_done' };
  const before = item.steps.slice(0, item.steps.indexOf(step));
  if (before.some((s) => !item.doneSteps.includes(s))) return { ok: false, reason: 'out_of_order' };
  return { ok: true, itemId, step };
}

// ---- email and WhatsApp text ----

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export const vendorLink = (origin: string, token: string): string => `${origin.replace(/\/+$/, '')}/v/${token}`;

/** Reads the token out of a `/v/<token>` path, or returns null. */
export function tokenFromPath(pathname: string): string | null {
  const m = /^\/v\/([^/?#]+)\/?$/.exec(pathname);
  return m && isWellFormedToken(m[1]) ? m[1] : null;
}

export interface TrackerEmailItem { code: string; desc: string; qty: number; dueText: string; step: string; url: string; steps?: StepperEntry[] }

const BUTTON = 'display:block;background:#14532d;color:#ffffff;font:bold 18px Arial,Helvetica,sans-serif;line-height:22px;padding:16px 20px;text-align:center;text-decoration:none;border-radius:8px';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const plainDateText = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

const STEP_CELL = 'padding:3px 0;font:14px Arial,Helvetica,sans-serif';

/** The stepper as table rows: done with date, the next step as the big link, later steps in grey text. No script, no form. */
function stepperRows(i: TrackerEmailItem): string {
  if (!i.steps?.length) return `<tr><td style="padding:0 16px 16px"><a href="${esc(i.url)}" style="${BUTTON}">Tap when done: ${esc(i.step)}</a></td></tr>`;
  const rows = i.steps.map((s) => {
    if (s.state === 'done') return `<tr><td style="${STEP_CELL};color:#14532d">&#10003; ${esc(s.name)}${s.on ? ` &middot; ${esc(plainDateText(s.on))}` : ''}</td></tr>`;
    if (s.state === 'next') return `<tr><td style="padding:6px 0"><a href="${esc(i.url)}" style="${BUTTON}">Tap when done: ${esc(s.name)}</a></td></tr>`;
    return `<tr><td style="${STEP_CELL};color:#9a9a9a">&#9675; ${esc(s.name)}</td></tr>`;
  }).join('');
  return `<tr><td style="padding:0 16px 14px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rows}</table></td></tr>`;
}

/** Mail-safe HTML: tables and inline styles only, no forms, scripts or images. Shows no customer name and no rates. */
export function trackerEmailHtml(vendorName: string, company: string, items: TrackerEmailItem[]): string {
  const cards = items.map((i) => `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #bbbbbb;border-radius:8px;margin:0 0 14px"><tr><td style="padding:14px 16px;font:15px Arial,Helvetica,sans-serif;color:#111111">`
    + `<b style="font-size:17px">${esc(i.code)}</b><br>${esc(i.desc)}<br><span style="color:#444444">${esc(i.qty.toLocaleString('en-IN'))} pcs &middot; due ${esc(i.dueText)}</span></td></tr>`
    + `${stepperRows(i)}</table>`).join('');
  return `<div style="font:15px Arial,Helvetica,sans-serif;color:#111111;max-width:560px"><p>Hello ${esc(vendorName)},</p>`
    + `<p>These are your open jobs with ${esc(company)}. When a step is finished, tap its button, then press Confirm. The date is recorded automatically.</p>${cards}`
    + `<p style="color:#444444;font-size:13px">The buttons open your list of jobs. The link works for ${TOKEN_TTL_DAYS} days, so you can come back after each step. If it has stopped working, reply to this email and we will send a new one.</p></div>`;
}

/** Digits with country code, or null when it cannot be a mobile number. A bare 10-digit number is taken as Indian. */
export function normalizePhone(raw: string, defaultCountry = '91'): string | null {
  let d = raw.replace(/[^\d]/g, '');
  if (raw.trim().startsWith('+') === false && d.startsWith('00')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (d.length === 10) d = defaultCountry + d;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

export function whatsappText(vendorName: string, company: string, count: number, url: string): string {
  return `Hello ${vendorName}, these are your ${count} open job${count === 1 ? '' : 's'} with ${company}. Tap the link, press Confirm after each step: ${url}`;
}

/** wa.me link for the normal WhatsApp app. Without a number WhatsApp lets the sender pick the contact. */
export function whatsappUrl(phone: string | null, text: string): string {
  return `https://wa.me/${phone ? normalizePhone(phone) ?? '' : ''}?text=${encodeURIComponent(text)}`;
}

// ---- request handling (the Edge Function passes in a database and the clock) ----

export interface LookupResult { token: TokenFacts; vendorName: string; company: string; items: ItemFacts[] }
export type CommitStatus = 'recorded' | 'already_done' | 'used' | 'expired' | 'invalid' | 'out_of_order' | 'not_available' | 'step_not_allowed';
export interface VendorStepPorts {
  lookup(tokenHash: string): Promise<LookupResult | null>;
  /** atomic: records the step and spends a step token, or refuses */
  commit(tokenHash: string, itemId: string, step: string): Promise<{ status: CommitStatus; date?: string }>;
}
export interface ApiRequest { method: string; body: unknown; ip: string; nowMs: number }
export interface ApiResponse { status: number; body: Record<string, unknown> }

export interface RateLimiter { allow(key: string, nowMs: number): boolean }

export function createRateLimiter(max: number, windowMs: number): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    allow(key, nowMs) {
      const recent = (hits.get(key) ?? []).filter((t) => nowMs - t < windowMs);
      if (recent.length >= max) { hits.set(key, recent); return false; }
      recent.push(nowMs);
      hits.set(key, recent);
      if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => nowMs - t < windowMs)) hits.delete(k);
      return true;
    },
  };
}

const NOT_VALID: ApiResponse = { status: 200, body: { state: 'invalid' } };
const REFUSAL_STATE: Record<RefusalReason, string> = {
  invalid: 'invalid', wrong_item: 'invalid', expired: 'expired', used: 'used', already_done: 'already_done',
  out_of_order: 'out_of_order', not_available: 'not_available', step_not_allowed: 'invalid',
};

const asString = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);

function view(found: LookupResult, nowMs: number): ApiResponse {
  const { token } = found;
  const rows = found.items
    .filter((i) => token.kind === 'session' || i.id === token.itemId)
    .map((i) => {
      const step = token.kind === 'step' ? token.step : nextStep(vendorStepsFor(i.kind, i.steps), i.doneSteps);
      const decision = step ? decideConfirm(token, i, { itemId: i.id, step }, nowMs) : null;
      return {
        itemId: i.id, code: i.code, desc: i.desc, qty: i.qty, due: i.due, step, steps: stepperFor(i.kind, i.steps, i.doneSteps, i.doneOn),
        state: step ? (decision?.ok ? 'ready' : REFUSAL_STATE[decision!.reason]) : 'all_done',
      };
    });
  if (token.kind === 'step') {
    const only = rows[0];
    if (!only) return NOT_VALID;
    return { status: 200, body: { state: only.state, kind: 'step', vendorName: found.vendorName, company: found.company, items: [only] } };
  }
  if (nowMs >= token.expiresAtMs) return { status: 200, body: { state: 'expired' } };
  return { status: 200, body: { state: 'ready', kind: 'session', vendorName: found.vendorName, company: found.company, items: rows } };
}

/**
 * The one entry point. Only POST does anything. A GET, which is what mail scanners and link previews send, is refused
 * before any database call, so it can never record a step.
 */
export async function handleVendorStep(req: ApiRequest, ports: VendorStepPorts, limiter: RateLimiter): Promise<ApiResponse> {
  if (req.method !== 'POST') return { status: 405, body: { error: 'POST only' } };
  if (!limiter.allow(`ip:${req.ip}`, req.nowMs)) return { status: 429, body: { error: 'Too many requests. Wait a minute.' } };
  const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const token = b.token;
  if (!isWellFormedToken(token) || (b.action !== 'view' && b.action !== 'confirm')) return NOT_VALID;
  const hash = await hashToken(token);
  if (!limiter.allow(`tok:${hash.slice(0, 12)}`, req.nowMs)) return { status: 429, body: { error: 'Too many requests. Wait a minute.' } };
  const found = await ports.lookup(hash);
  if (!found || !sameDigest(found.token.tokenHash, hash)) return NOT_VALID;
  if (b.action === 'view') return view(found, req.nowMs);

  const ask = { itemId: asString(b.itemId, 64), step: asString(b.step, 80) };
  const itemId = found.token.kind === 'step' ? found.token.itemId : ask.itemId;
  const decision = decideConfirm(found.token, found.items.find((i) => i.id === itemId) ?? null, ask, req.nowMs);
  if (!decision.ok) return { status: 200, body: { state: REFUSAL_STATE[decision.reason] } };
  const done = await ports.commit(hash, decision.itemId, decision.step);
  const state = done.status === 'recorded' ? 'recorded' : REFUSAL_STATE[done.status];
  return { status: 200, body: { state, step: decision.step, date: done.date ?? kolkataDate(req.nowMs) } };
}
