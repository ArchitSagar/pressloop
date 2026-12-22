/**
 * Outbox rules for emails kept as real Gmail drafts. Dependency free: bridge/Drafts.gs repeats nextOutboxStatus,
 * matchSent and normSubject, and both are checked against test/vectors/outbox.json.
 */

export const OUTBOX_STATUSES = ['draft', 'approved', 'sent', 'failed', 'cancelled', 'draft_requested', 'gmail_draft', 'send_requested', 'draft_missing'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];
export const OUTBOX_EVENTS = ['confirm', 'created', 'send', 'undo', 'sent_bridge', 'sent_detected', 'mark_sent', 'missing', 'recreate', 'cancel', 'fail'] as const;
export type OutboxEvent = (typeof OUTBOX_EVENTS)[number];

const OPEN: readonly OutboxStatus[] = ['draft_requested', 'gmail_draft', 'send_requested', 'draft_missing'];

/** Next status of a Gmail-draft email, or null when the event is not allowed there. `from` is null for a row that does not exist yet. */
export function nextOutboxStatus(from: OutboxStatus | null, ev: OutboxEvent): OutboxStatus | null {
  if (from === null) return ev === 'confirm' ? 'draft_requested' : null;
  if (!OPEN.includes(from)) return null;
  switch (ev) {
    case 'created': return from === 'draft_requested' ? 'gmail_draft' : null;
    case 'send': return from === 'gmail_draft' ? 'send_requested' : null;
    case 'undo': return from === 'send_requested' ? 'gmail_draft' : null;
    case 'sent_bridge': return from === 'send_requested' ? 'sent' : null;
    case 'sent_detected': return from === 'gmail_draft' || from === 'send_requested' ? 'sent' : null;
    case 'missing': return from === 'gmail_draft' || from === 'send_requested' ? 'draft_missing' : null;
    case 'mark_sent': return from === 'gmail_draft' || from === 'send_requested' || from === 'draft_missing' ? 'sent' : null;
    case 'recreate': return from === 'draft_missing' ? 'draft_requested' : null;
    case 'cancel': return from === 'draft_requested' || from === 'gmail_draft' || from === 'draft_missing' ? 'cancelled' : null;
    case 'fail': return 'failed';
    default: return null;
  }
}

/** To and subject may be changed by the owner only before the mail leaves. */
export const canEditOutbox = (s: OutboxStatus): boolean => s === 'draft_requested' || s === 'gmail_draft';

/** Subject as Gmail threads it: no Re:/Fwd: prefixes, single spaces, lower case. */
export function normSubject(s: string): string {
  let out = s.replace(/\s+/g, ' ').trim();
  for (;;) {
    const next = out.replace(/^(re|fwd?|aw)\s*:\s*/i, '');
    if (next === out) break;
    out = next;
  }
  return out.toLowerCase();
}

export interface SentCandidate { threadId: string; to: string; subject: string; dateMs: number }
export interface SentRow { threadId: string | null; to: string; subject: string; createdMs: number }
export type SentMatch = { kind: 'one'; at: number } | { kind: 'none' } | { kind: 'ambiguous'; n: number };

const hasAddress = (field: string, address: string) => field.toLowerCase().includes(address.trim().toLowerCase());

/** Finds the message that was sent from a draft that vanished. Anything but exactly one match is never treated as sent. */
export function matchSent(row: SentRow, candidates: SentCandidate[]): SentMatch {
  const wanted = normSubject(row.subject);
  const hits = candidates.filter((c) =>
    c.dateMs >= row.createdMs && hasAddress(c.to, row.to) && ((row.threadId !== null && c.threadId === row.threadId) || normSubject(c.subject) === wanted));
  if (hits.length === 1) return { kind: 'one', at: hits[0]!.dateMs };
  return hits.length === 0 ? { kind: 'none' } : { kind: 'ambiguous', n: hits.length };
}

export const GUARD_MAX_TRACKED = 5;
export const GUARD_MAX_MISSING_SHARE = 0.5;
export const MAX_CREATES_PER_RUN = 20;
export const MAX_SENDS_PER_RUN = 20;

/** True when so many drafts look missing at once that the cause is probably Gmail or a bulk delete, so nothing should change. */
export function massChangeGuard(tracked: number, missing: number): boolean {
  return tracked > GUARD_MAX_TRACKED && missing / tracked > GUARD_MAX_MISSING_SHARE;
}

// ---- bridge health and the email preview ----

export const DRAFT_STUCK_MINUTES = 10;
export const BRIDGE_STALE_MINUTES = 15;

/** A draft still waiting for the bridge after DRAFT_STUCK_MINUTES means the bridge is not running or cannot reach Gmail. */
export function draftStuck(o: { status: OutboxStatus; createdAt: string }, nowMs: number): boolean {
  const made = Date.parse(o.createdAt);
  return o.status === 'draft_requested' && Number.isFinite(made) && nowMs - made >= DRAFT_STUCK_MINUTES * 60_000;
}

export interface BridgeFacts { lastSeenIso: string | null; error: { at: string; where: string; message: string } | null; /** the bridge in Google can attach files */ attachments?: boolean }

/** Reads the bridge's audit rows (newest first) into what Settings shows. Unknown shapes are ignored, never trusted. */
export function bridgeFacts(rows: { at: string; action: string; detail: unknown }[]): BridgeFacts {
  const beat = rows.find((r) => r.action === 'bridge_heartbeat');
  const err = rows.find((r) => r.action === 'bridge.error');
  const d = (err?.detail ?? {}) as { where?: unknown; message?: unknown };
  const lastErrorAt = err ? Date.parse(err.at) : NaN;
  const lastBeatAt = beat ? Date.parse(beat.at) : NaN;
  const beatOk = (beat?.detail as { ok?: unknown } | undefined)?.ok === true;
  // A failure that a later successful run followed is history, not a current problem.
  const current = err && Number.isFinite(lastErrorAt) && !(beatOk && lastBeatAt > lastErrorAt);
  return {
    lastSeenIso: beat && Number.isFinite(lastBeatAt) ? beat.at : null,
    ...((beat?.detail as { attachments?: unknown } | undefined)?.attachments === true ? { attachments: true } : {}),
    error: current ? { at: err.at, where: typeof d.where === 'string' ? d.where : 'bridge', message: typeof d.message === 'string' ? d.message : 'Unknown error' } : null,
  };
}

export interface BridgeAge { state: 'never' | 'ok' | 'stale'; text: string }

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;

/** What Settings says about the bridge, from the time of its last heartbeat. */
export function bridgeAge(lastSeenIso: string | null, nowMs: number): BridgeAge {
  const seen = lastSeenIso ? Date.parse(lastSeenIso) : NaN;
  if (!Number.isFinite(seen)) return { state: 'never', text: 'Never seen. The bridge is not running.' };
  const minutes = Math.max(0, Math.floor((nowMs - seen) / 60_000));
  if (minutes < 1) return { state: 'ok', text: 'Last seen just now.' };
  if (minutes < 60) {
    return minutes <= BRIDGE_STALE_MINUTES
      ? { state: 'ok', text: `Last seen ${plural(minutes, 'minute')} ago.` }
      : { state: 'stale', text: `Last seen ${plural(minutes, 'minute')} ago. It should run every 5 minutes.` };
  }
  const ago = minutes < 1440 ? plural(Math.floor(minutes / 60), 'hour') : plural(Math.floor(minutes / 1440), 'day');
  return { state: 'stale', text: `Last seen ${ago} ago. It should run every 5 minutes.` };
}

const PREVIEW_CSS = 'html{-webkit-text-size-adjust:100%}body{margin:8px;font:14px/1.45 Arial,Helvetica,sans-serif;color:#111;overflow-wrap:anywhere;word-wrap:break-word}img,table{max-width:100%}img{height:auto}';

/**
 * The page shown in the sandboxed preview frame. Links open in a new tab: without the base target a tap on a link in
 * the mail would load the app's own vendor page inside the frame, and the app refuses to be framed.
 */
export function previewDocument(bodyHtml: string): string {
  const body = bodyHtml.trim() ? bodyHtml : '<p>This email has no text yet.</p>';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>${PREVIEW_CSS}</style></head><body>${body}</body></html>`;
}
