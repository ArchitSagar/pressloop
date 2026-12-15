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
